import { claimListFields, claimStatusLabelSql, daysLeftSql, ruleLabelSql, statusAt, windowFor } from '../../claims/claimRules.js';
import { valuationLabelSql } from '../../claims/valuation.js';
import { and, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { dayWindow } from '../../grids/dateWindow.js';
import { claimInWindow, shipmentDay } from '../../repositories/claimDates.js';
import { roundAwayFromZero } from '../../common/dotnetMath.js';
import { guidEq } from '../../common/guid.js';
import { newNotifications, type BackendShipments } from '../../db/schema/entities.js';
import { backendShipments, shipmentUploads } from '../../db/schema/tables.js';
import type { Repositories } from '../../repositories/index.js';
import type { RepoDeps } from '../../repositories/support.js';
import { newAdminShipmentGridFileViewModel, newAdminShipmentGridViewModel, type AdminShipmentGridViewModel } from '../models/viewModels.js';
import type { AdminCoreRepos } from './index.js';
import { SCOPE_ALL, inScope, inScopeSql, notDataOnlySql, scopeSql, type AdminScope } from '../scope.js';
import { r2Sql, sqlDate, sqlNullableText, sqlNumber, sqlPage, sqlText, type SqlColumn } from '../../grids/sqlPaged.js';
import type { PagedResult } from '../../grids/paged.js';
import type { GridQuery } from '../../grids/query.js';
import { byClientMerchantSql, reconciliationSpecs } from '../../grids/specs/admin.js';
import type { Row } from '../../grids/specs/customer.js';
import { caseMessage } from '../caseNotification.js';

const INVOICE = 'Invoices / Proof of Ownership';
const BOL = 'Proof of Delivery / Bill of Lading';

/**
 * The file names of one document type of a shipment row joined by ',' (the grid's sort / filter text of the file columns), as the list matches them: active uploads with
 * exactly this ShipmentId and DocumentType (case-sensitive, like the Map / === lookups below) and this client, in Id order. (A list longer than group_concat_max_len is cut.)
 */
const fileNamesSql = (type: string): SqlColumn => sqlText(sql`(SELECT GROUP_CONCAT(COALESCE(${shipmentUploads.originalFileName}, '') ORDER BY ${shipmentUploads.id} SEPARATOR ',')
  FROM ${shipmentUploads} WHERE ${shipmentUploads.isActive} = 1 AND ${shipmentUploads.shipmentId} = ${backendShipments.shipmentId} COLLATE utf8mb4_bin
  AND ${shipmentUploads.personId} = ${backendShipments.personId} AND ${shipmentUploads.documentType} = ${type} COLLATE utf8mb4_bin)`);

/** How the Shipments grid's columns (grids/specs/admin.ts `shipment`) sort and match in SQL: the twin of the view model built in toGridRows(). */
const shipmentColumns = (today: Date): Record<string, SqlColumn> => ({
  shipmentId: sqlText(backendShipments.shipmentId), shippedQuantity: sqlNumber(sql`${backendShipments.shippedQuantity}`), locatedQuantity: sqlNumber(sql`${backendShipments.locatedQuantity}`),
  discrepancyQuantity: sqlNumber(sql`${backendShipments.discrepancyQuantity}`), expectedAmount: sqlNumber(r2Sql(sql`COALESCE(${backendShipments.expectedAmount}, 0)`)),
  currency: sqlNullableText(backendShipments.currency), eligibleCheckedOn: sqlDate(backendShipments.eligibleCheckedOn), reimbursedAmount: sqlNumber(r2Sql(backendShipments.reimbursedAmount)), // NULL stays NULL here (no `?? 0`)
  claimStatus: sqlText(claimStatusLabelSql(backendShipments.claimStatus)), claimableUntil: sqlDate(backendShipments.claimableUntil),
  daysLeft: sqlNumber(daysLeftSql(today)), rule: sqlText(ruleLabelSql('shipments')), valuation: sqlText(valuationLabelSql(backendShipments.valuationBasis)),
  caseId: sqlText(backendShipments.caseId), caseStatus: sqlText(backendShipments.caseStatus), highlightColor: sqlNumber(sql`${backendShipments.highlightColor}`),
  invoiceFiles: fileNamesSql(INVOICE), bolFiles: fileNamesSql(BOL),
});

/** BackendShipmentsDatabase + ShipmentUploadsDatabase of the admin tool. */
export class AdminShipmentsRepository {
  constructor(protected readonly deps: RepoDeps, protected readonly repos: Repositories, protected readonly core: AdminCoreRepos) {}
  private now(): Date { return (this.deps.now ?? (() => new Date()))(); }

  /**
   * Every active shipment row the user may see (fix ADMIN_QUIRKS 19) with its seller-central URL and its uploaded files.
   * Fix (ADMIN-QUIRK): the .NET matched files by ShipmentId alone, so two clients with the same ShipmentId saw each other's invoices / BOLs; files are now matched
   * by ShipmentId AND PersonId. The file bytes are not loaded (the .NET pulled every document blob into memory for this list).
   */
  async getGridViewModel(scope: AdminScope = SCOPE_ALL): Promise<AdminShipmentGridViewModel[]> {
    const rows = (await this.repos.backendShipments.get((s) => s.isActive === true,
      and(eq(backendShipments.isActive, true), scopeSql(scope, backendShipments.personId, backendShipments.personTokenId), notDataOnlySql(backendShipments.personId)) as SQL))
      .filter((s) => inScope(scope, s.personId, s.personTokenId));
    rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return this.toGridRows(rows);
  }

  /** One page of the grid from SQL (grids/sqlPaged.ts): the rows getGridViewModel() lists, pre-filtered by the page's client / merchant; files and URLs only for that page. */
  async getGridPage(q: GridQuery, scope: AdminScope = SCOPE_ALL): Promise<PagedResult<Row>> {
    const pick = byClientMerchantSql(q, backendShipments.personId, backendShipments.personTokenId);
    // the shared date picker: the date in the shipment's name (claimDates.ts); a shipment without one always stays
    const w = dayWindow(q);
    const base = and(
      eq(backendShipments.isActive, true), scopeSql(scope, backendShipments.personId, backendShipments.personTokenId),
      inScopeSql(scope, backendShipments.personId, backendShipments.personTokenId), pick,
      notDataOnlySql(backendShipments.personId), // hidden data-only accounts, as getGridViewModel()
      w ? claimInWindow('shipments', `${w.from} 00:00:00`, `${w.to} 00:00:00`) : undefined,
    ) as SQL;
    return sqlPage<BackendShipments, Row>({
      db: this.deps.db, table: backendShipments, id: backendShipments.id, base, spec: reconciliationSpecs['shipment']!, columns: shipmentColumns(this.now()), query: q,
      toRows: (rows) => this.toGridRows(rows),
      avoidIndex: 'ix_active_saved',
    });
  }

  /** The view models of these shipment rows (in this order), with their seller-central URL and uploaded files. */
  private async toGridRows(rows: BackendShipments[]): Promise<AdminShipmentGridViewModel[]> {
    const regions = await this.repos.amazonRegions.getAllRegions();
    const ids = [...new Set(rows.map((r) => r.shipmentId))];
    const files = ids.length === 0 ? [] : await this.deps.db.select({
      id: shipmentUploads.id, personId: shipmentUploads.personId, shipmentId: shipmentUploads.shipmentId, documentType: shipmentUploads.documentType, name: shipmentUploads.originalFileName,
    }).from(shipmentUploads).where(and(eq(shipmentUploads.isActive, true), inArray(shipmentUploads.shipmentId, ids))).orderBy(shipmentUploads.id);
    // the files grouped by their exact ShipmentId (in Id order) and the regions by name (first one wins, like find): one lookup per row instead of a scan
    const filesByShipment = new Map<string, typeof files>();
    for (const f of files) {
      const g = filesByShipment.get(f.shipmentId);
      if (g) g.push(f); else filesByShipment.set(f.shipmentId, [f]);
    }
    const urlByRegion = new Map<string, string>();
    for (const r of regions) if (!urlByRegion.has(r.region)) urlByRegion.set(r.region, r.sellerCentralUrl ?? '');
    const filesOf = (s: BackendShipments, type: string) => (filesByShipment.get(s.shipmentId) ?? [])
      .filter((f) => guidEq(f.personId, s.personId) && f.documentType === type)
      .map((f) => newAdminShipmentGridFileViewModel({ fileName: f.name, fileGuid: f.id }));
    return rows.map((s) => newAdminShipmentGridViewModel({
      personId: s.personId, personTokenId: s.personTokenId, sellerCentralUrl: urlByRegion.get(s.region) ?? '',
      shipmentId: s.shipmentId, shipmentName: s.shipmentName, shippedQuantity: s.shippedQuantity, locatedQuantity: s.locatedQuantity, discrepancyQuantity: s.discrepancyQuantity,
      expectedAmount: roundAwayFromZero(s.expectedAmount ?? 0, 2), currency: s.currency, highlightColor: s.highlightColor,
      reimbursedAmount: s.reimbursedAmount === null ? null : roundAwayFromZero(s.reimbursedAmount, 2), caseId: s.caseId, caseStatus: s.caseStatus,
      invoiceFiles: filesOf(s, INVOICE), bolFiles: filesOf(s, BOL),
    })).map((row, i) => ({ ...row, eligibleCheckedOn: rows[i]!.eligibleCheckedOn, ...claimListFields(rows[i]!, 'shipments', this.now()) }));
  }

  /** GetActualFile: the stored document of an active upload the user may see, or null (the .NET answered an empty file with an empty name). */
  async getActualFile(uploadId: string, scope: AdminScope = SCOPE_ALL): Promise<{ name: string; data: Buffer } | null> {
    const u = await this.repos.shipmentUploads.getById(uploadId);
    return u && inScope(scope, u.personId, u.personTokenId) ? { name: u.originalFileName, data: u.documentData } : null;
  }

  /**
   * ShipmentId is NOT unique across clients, so the merchant (`personTokenId`) is required by the controller (fix ADMIN_QUIRKS 22) and picks the row; a row the user may
   * not see is treated as missing.
   */
  private async activeByShipment(shipmentId: string, personTokenId: string, scope: AdminScope): Promise<BackendShipments | undefined> {
    const rows = await this.repos.backendShipments.get(
      (s) => s.isActive === true && s.shipmentId === shipmentId && guidEq(s.personTokenId, personTokenId),
      and(eq(backendShipments.isActive, true), eq(backendShipments.shipmentId, shipmentId), eq(backendShipments.personTokenId, personTokenId.toLowerCase())),
    );
    return rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).find((r) => inScope(scope, r.personId, r.personTokenId));
  }

  /** UpdateCaseInformation (status validated by the controller; the message uses the shared wording, fix ADMIN_QUIRKS 20). */
  async updateCaseInformation(input: { shipmentId: string | null; caseId: string | null; caseStatus: string | null; reimbursedAmount: number | null }, personTokenId: string, adminId: string, scope: AdminScope = SCOPE_ALL): Promise<boolean> {
    const existing = input.shipmentId === null ? undefined : await this.activeByShipment(input.shipmentId, personTokenId, scope);
    if (!existing) return false;
    existing.caseId = input.caseId;
    existing.caseStatus = input.caseStatus;
    existing.reimbursedAmount = input.reimbursedAmount;
    existing.caseLastSavedOn = this.now();
    existing.claimStatus = statusAt(existing, this.now()); // a case id makes it 'case' at once, clearing it brings the window back
    await this.repos.backendShipments.update(existing, adminId);
    const message = caseMessage('Shipment Id', existing.shipmentId, existing.caseStatus ?? '', existing.reimbursedAmount, existing.currency);
    await this.repos.notifications.insertNotification(newNotifications({
      backendPersonId: adminId, personId: existing.personId, region: existing.region, personTokenId: existing.personTokenId, notificationId: existing.caseId,
      notificationMessage: message, notificationDate: this.now(), isDismissed: false, highlightColor: 1,
    }));
    return true;
  }

  /**
   * The team saw "Eligible for investigation" on the shipment's Contents tab in Seller Central (checked) or takes that back. A checked
   * shipment is claimable from that day, even before the 14-day fallback (the daily sweep keeps it so). Returns false for an unknown row.
   */
  async saveEligible(shipmentId: string, checked: boolean, personTokenId: string, adminId: string, scope: AdminScope = SCOPE_ALL): Promise<boolean> {
    const existing = await this.activeByShipment(shipmentId, personTokenId, scope);
    if (!existing) return false;
    const now = this.now();
    existing.eligibleCheckedOn = checked ? (existing.eligibleCheckedOn ?? now) : null;
    existing.eligibleCheckedBy = checked ? (existing.eligibleCheckedBy ?? adminId) : null;
    // the window as the next sweep stamps it (claimRules.sweepSql, claimDaySql): the 14-day start, counted from the event date, else the date
    // in the shipment's name (SHIPMENT_DAY_SQL), or the tick day, whichever is first. No day and no tick: no start, as the sweep leaves it.
    const named = shipmentDay(existing.shipmentName, existing.region);
    const day = existing.eventDate ?? (named ? new Date(`${named}T00:00:00Z`) : null);
    const fallback = windowFor('shipments', existing.region, day)?.claimableFrom ?? null;
    const tick = existing.eligibleCheckedOn ? new Date(Date.UTC(existing.eligibleCheckedOn.getUTCFullYear(), existing.eligibleCheckedOn.getUTCMonth(), existing.eligibleCheckedOn.getUTCDate())) : null;
    existing.claimableFrom = tick && (!fallback || tick < fallback) ? tick : fallback;
    existing.claimStatus = statusAt(existing, now);
    await this.repos.backendShipments.update(existing, adminId);
    return true;
  }

  async saveHighlightColor(shipmentId: string, color: number, personTokenId: string, adminId: string, scope: AdminScope = SCOPE_ALL): Promise<void> {
    const existing = await this.activeByShipment(shipmentId, personTokenId, scope);
    if (existing) {
      existing.highlightColor = color;
      await this.repos.backendShipments.update(existing, adminId);
    }
  }

  /** Soft delete. */
  async deleteShipment(shipmentId: string, personTokenId: string, adminId: string, scope: AdminScope = SCOPE_ALL): Promise<void> {
    const existing = await this.activeByShipment(shipmentId, personTokenId, scope);
    if (existing) await this.repos.backendShipments.delete(existing, adminId);
  }
}
