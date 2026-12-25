import { and, eq, gt, sql, type SQL } from 'drizzle-orm';
import { dayWindow } from '../../grids/dateWindow.js';
import { claimInWindow, type ClaimKind } from '../../repositories/claimDates.js';
import type { AnyMySqlColumn, AnyMySqlTable } from 'drizzle-orm/mysql-core';
import { roundAwayFromZero } from '../../common/dotnetMath.js';
import { guidEq } from '../../common/guid.js';
import type { CommonRepository, BaseEntity } from '../../db/commonRepository.js';
import { newNotifications } from '../../db/schema/entities.js';
import type {
  BackendDamagedInventory, BackendDisposedInventory, BackendFees, BackendLostInventory, BackendMissingInventory, BackendOtherClaims, BackendUnderpaid,
} from '../../db/schema/entities.js';
import * as t from '../../db/schema/tables.js';
import type { Repositories } from '../../repositories/index.js';
import type { RepoDeps } from '../../repositories/support.js';
import * as vm from '../models/viewModels.js';
import type { AdminCoreRepos } from './index.js';
import { SCOPE_ALL, inScope, inScopeSql, notDataOnlySql, scopeSql, type AdminScope } from '../scope.js';
import type { Db } from '../../db/connection.js';
import { r2Sql, sqlDate, sqlNullableText, sqlNumber, sqlPage, sqlText, type SqlColumn } from '../../grids/sqlPaged.js';
import type { PagedResult } from '../../grids/paged.js';
import type { GridQuery } from '../../grids/query.js';
import { byClientMerchantSql, reconciliationSpecs } from '../../grids/specs/admin.js';
import type { Row } from '../../grids/specs/customer.js';
import { caseMessage } from '../caseNotification.js';
import { claimListFields, claimStatusLabelSql, daysLeftSql, ruleLabelSql, statusAt } from '../../claims/claimRules.js';
import { valuationLabelSql } from '../../claims/valuation.js';

/** What every reconciliation row has in common (the six Backend* tables the admin tool lists). */
export interface CaseRow extends BaseEntity {
  personId: string; region: string; personTokenId: string; highlightColor: number;
  asin: string; fnSKU: string; caseId: string | null; caseStatus: string | null; caseLastSavedOn: Date | null;
  reimbursedAmount: number | null; expectedAmount: number | null;
  /** claim window and status (migration 016, claimRules.ts) */
  claimableFrom: Date | null; claimVerifyAfter: Date | null; claimableUntil: Date | null; claimStatus: string | null; valuationBasis: string | null;
  /** not on BackendFees (that table has no currency) */
  currency?: string | null;
}

/** Math.Round(x ?? 0.0, 2, MidpointRounding.AwayFromZero) */
const r2 = (x: number | null): number => roundAwayFromZero(x ?? 0.0, 2);
const s = (x: string | null): string => x ?? '';

interface Spec<E extends CaseRow> {
  /** Route prefix (the .NET controller name, lower-cased). */
  path: string;
  repo: (r: Repositories) => CommonRepository<E>;
  table: AnyMySqlTable;
  /** The grid hides rows without an expected amount (only Lost does). */
  onlyPositiveExpected: boolean;
  /** The text the "case opened / resolved / updated" notification names the row by. */
  label: 'ASIN' | 'FnSKU';
  updateModel: string;
  /** The id carried by the Update*CaseViewModel. */
  idOf: (m: never) => string;
  grid: (e: E) => unknown;
  /** How the grid's columns (grids/specs/admin.ts, same keys) sort and match in SQL: the twin of `grid` above, for the pages answered by SQL. */
  columns: (c: Record<string, AnyMySqlColumn>, at: ListAt) => Record<string, SqlColumn>;
}

/** `Math.Round(x ?? 0.0, 2)` (r2 above) as a grid column. */
const money = (x: AnyMySqlColumn): SqlColumn => sqlNumber(r2Sql(sql`COALESCE(${x}, 0)`));
/** Reimbursed / Case Id / Case Status / Action, the last four columns of every reconciliation grid. */
/** What the claim columns of a list need: which claim it holds (for the rule) and today (for days left). */
export interface ListAt { kind: ClaimKind; today: Date }
const tailSql = (c: Record<string, AnyMySqlColumn>, at: ListAt): Record<string, SqlColumn> => ({
  claimStatus: sqlText(claimStatusLabelSql(c['claimStatus']!)), claimableUntil: sqlDate(c['claimableUntil']!),
  daysLeft: sqlNumber(daysLeftSql(at.today)), rule: sqlText(ruleLabelSql(at.kind)), valuation: sqlText(valuationLabelSql(c['valuationBasis']!)),
  reimbursedAmount: money(c['reimbursedAmount']!), caseId: sqlText(c['caseId']!), caseStatus: sqlText(c['caseStatus']!), highlightColor: sqlNumber(sql`${c['highlightColor']!}`),
});
/** Damaged / Disposed / Missing share their columns. */
const inventorySql = (c: Record<string, AnyMySqlColumn>, at: ListAt): Record<string, SqlColumn> => ({
  fnSKU: sqlText(c['fnSKU']!), asin: sqlText(c['asin']!), dateAndTime: sqlDate(c['dateAndTime']!), referenceId: sqlText(c['referenceId']!), reason: sqlText(c['reasonCode']!),
  disposition: sqlText(c['disposition']!), discrepancy: sqlNumber(sql`${c['discrepancyUnits']!}`, true), expectedAmount: money(c['expectedAmount']!),
  currency: sqlNullableText(c['currency']!), ...tailSql(c, at),
});

export interface ReconciliationType {
  path: string;
  updateModel: string;
  idOf: (m: never) => string;
}

/** Specs are written with their concrete entity type and stored type-erased (the repository only needs the CaseRow part). */
const spec = <E extends CaseRow>(x: Spec<E>): Spec<CaseRow> => x as unknown as Spec<CaseRow>;
const SPECS: Spec<CaseRow>[] = [
  spec({ // LostInventory
    path: 'lostinventory', repo: (r) => r.backendLostInventory, table: t.backendLostInventory, onlyPositiveExpected: true, label: 'ASIN',
    updateModel: 'AdminUpdateLostInventoryCaseViewModel', idOf: (m: vm.AdminUpdateLostInventoryCaseViewModel) => m.lostInventoryId,
    grid: (e: BackendLostInventory) => vm.newAdminLostInventoryGridViewModel({
      personId: e.personId, personTokenId: e.personTokenId, lostInventoryId: e.id, sku: e.sku, fnSKU: e.fnSKU, asin: e.asin, lost: e.lostUnits ?? 0, found: e.foundUnits ?? 0,
      reimbursed: e.reimbursedUnits ?? 0, discrepancy: e.discrepancyUnits ?? 0, expectedAmount: r2(e.expectedAmount), currency: e.currency, reimbursedAmount: r2(e.reimbursedAmount),
      caseId: e.caseId, caseStatus: e.caseStatus, highlightColor: e.highlightColor,
    }),
    columns: (c, at) => ({
      fnSKU: sqlText(c['fnSKU']!), asin: sqlText(c['asin']!), lost: sqlNumber(sql`${c['lostUnits']!}`, true), found: sqlNumber(sql`${c['foundUnits']!}`, true),
      reimbursed: sqlNumber(sql`${c['reimbursedUnits']!}`, true), discrepancy: sqlNumber(sql`${c['discrepancyUnits']!}`, true), expectedAmount: money(c['expectedAmount']!),
      currency: sqlNullableText(c['currency']!), ...tailSql(c, at),
    }),
  }),
  spec({ // DamagedInventory
    path: 'damagedinventory', repo: (r) => r.backendDamagedInventory, table: t.backendDamagedInventory, onlyPositiveExpected: false, label: 'FnSKU',
    updateModel: 'AdminUpdateDamagedInventoryCaseViewModel', idOf: (m: vm.AdminUpdateDamagedInventoryCaseViewModel) => m.damagedInventoryId,
    grid: (e: BackendDamagedInventory) => vm.newAdminDamagedInventoryGridViewModel({
      personId: e.personId, personTokenId: e.personTokenId, damagedInventoryId: e.id, asin: e.asin, fnSKU: e.fnSKU, dateAndTime: e.dateAndTime ?? undefined, referenceId: s(e.referenceId),
      reason: s(e.reasonCode), disposition: s(e.disposition), discrepancy: e.discrepancyUnits ?? 0, expectedAmount: r2(e.expectedAmount), currency: e.currency,
      reimbursedAmount: r2(e.reimbursedAmount), caseId: e.caseId, caseStatus: e.caseStatus, highlightColor: e.highlightColor,
    }),
    columns: inventorySql,
  }),
  spec({ // DisposedInventory
    path: 'disposedinventory', repo: (r) => r.backendDisposedInventory, table: t.backendDisposedInventory, onlyPositiveExpected: false, label: 'FnSKU',
    updateModel: 'AdminUpdateDisposedInventoryCaseViewModel', idOf: (m: vm.AdminUpdateDisposedInventoryCaseViewModel) => m.disposedInventoryId,
    grid: (e: BackendDisposedInventory) => vm.newAdminDisposedInventoryGridViewModel({
      personId: e.personId, personTokenId: e.personTokenId, disposedInventoryId: e.id, asin: e.asin, fnSKU: e.fnSKU, dateAndTime: e.dateAndTime ?? undefined, referenceId: s(e.referenceId),
      reason: s(e.reasonCode), disposition: s(e.disposition), discrepancy: e.discrepancyUnits ?? 0, expectedAmount: r2(e.expectedAmount), currency: e.currency,
      reimbursedAmount: r2(e.reimbursedAmount), caseId: e.caseId, caseStatus: e.caseStatus, highlightColor: e.highlightColor,
    }),
    columns: inventorySql,
  }),
  spec({ // MissingInventory
    path: 'missinginventory', repo: (r) => r.backendMissingInventory, table: t.backendMissingInventory, onlyPositiveExpected: false, label: 'FnSKU',
    updateModel: 'AdminUpdateMissingInventoryCaseViewModel', idOf: (m: vm.AdminUpdateMissingInventoryCaseViewModel) => m.missingInventoryId,
    grid: (e: BackendMissingInventory) => vm.newAdminMissingInventoryGridViewModel({
      personId: e.personId, personTokenId: e.personTokenId, missingInventoryId: e.id, asin: e.asin, fnSKU: e.fnSKU, dateAndTime: e.dateAndTime ?? undefined, referenceId: s(e.referenceId),
      reason: s(e.reasonCode), disposition: s(e.disposition), discrepancy: e.discrepancyUnits ?? 0, expectedAmount: r2(e.expectedAmount), currency: e.currency,
      reimbursedAmount: r2(e.reimbursedAmount), caseId: e.caseId, caseStatus: e.caseStatus, highlightColor: e.highlightColor,
    }),
    columns: inventorySql,
  }),
  spec({ // Underpaid
    path: 'underpaid', repo: (r) => r.backendUnderpaid, table: t.backendUnderpaid, onlyPositiveExpected: false, label: 'ASIN',
    updateModel: 'AdminUpdateUnderpaidCaseViewModel', idOf: (m: vm.AdminUpdateUnderpaidCaseViewModel) => m.underpaidId,
    grid: (e: BackendUnderpaid) => vm.newAdminUnderpaidGridViewModel({
      personId: e.personId, personTokenId: e.personTokenId, underpaidId: e.id, sku: e.sku, fnSKU: e.fnSKU, asin: e.asin, reimbursedDate: e.reimbursedDate ?? undefined,
      reimbursementId: s(e.reimbursementId), reason: s(e.reasonCode), amountPerUnit: r2(e.amountPerUnitReimbursed), amountActual: r2(e.amountPerUnitActual),
      reimbursedUnits: e.reimbursedUnits, expectedAmount: r2(e.expectedAmount), currency: e.currency, reimbursedAmount: r2(e.reimbursedAmount),
      caseId: e.caseId, caseStatus: e.caseStatus, highlightColor: e.highlightColor,
    }),
    columns: (c, at) => ({
      fnSKU: sqlText(c['fnSKU']!), reimbursedDate: sqlDate(c['reimbursedDate']!), reimbursementId: sqlText(c['reimbursementId']!), reason: sqlText(c['reasonCode']!),
      amountPerUnit: money(c['amountPerUnitReimbursed']!), amountActual: money(c['amountPerUnitActual']!), reimbursedUnits: sqlNumber(sql`${c['reimbursedUnits']!}`),
      expectedAmount: money(c['expectedAmount']!), currency: sqlNullableText(c['currency']!), ...tailSql(c, at),
    }),
  }),
  spec({ // Fees
    path: 'fees', repo: (r) => r.backendFees, table: t.backendFees, onlyPositiveExpected: false, label: 'ASIN',
    updateModel: 'AdminUpdateFeesCaseViewModel', idOf: (m: vm.AdminUpdateFeesCaseViewModel) => m.feesId,
    grid: (e: BackendFees) => vm.newAdminFeesGridViewModel({
      personId: e.personId, personTokenId: e.personTokenId, feesId: e.id, fnSKU: e.fnSKU, asin: e.asin, quantity: e.quantity, chargedFee: r2(e.chargedFee), actualFee: r2(e.actualFee),
      differenceInFees: r2(e.differenceInFees), creditedAmount: r2(e.creditedAmount), expectedAmount: r2(e.expectedAmount), reimbursedAmount: r2(e.reimbursedAmount),
      caseId: e.caseId, caseStatus: e.caseStatus, highlightColor: e.highlightColor,
    }),
    columns: (c, at) => ({
      fnSKU: sqlText(c['fnSKU']!), asin: sqlText(c['asin']!), quantity: sqlNumber(sql`${c['quantity']!}`), chargedFee: money(c['chargedFee']!), actualFee: money(c['actualFee']!),
      differenceInFees: money(c['differenceInFees']!), creditedAmount: money(c['creditedAmount']!), expectedAmount: money(c['expectedAmount']!), ...tailSql(c, at),
    }),
  }),
  spec({ // OtherClaims (BackendOtherClaims: customer returns, removal orders, storage fees; QUIRKS #59)
    path: 'otherclaims', repo: (r) => r.backendOtherClaims, table: t.backendOtherClaims, onlyPositiveExpected: false, label: 'FnSKU',
    updateModel: 'AdminUpdateOtherClaimCaseViewModel', idOf: (m: vm.AdminUpdateOtherClaimCaseViewModel) => m.otherClaimId,
    grid: (e: BackendOtherClaims) => vm.newAdminOtherClaimsGridViewModel({
      personId: e.personId, personTokenId: e.personTokenId, otherClaimId: e.id, claimType: OTHER_CLAIM_LABEL[e.claimType] ?? e.claimType, sku: e.sku, fnSKU: e.fnSKU,
      asin: e.asin, orderId: s(e.orderId), eventDate: e.eventDate, units: e.units, unitValue: e.unitValue === null ? null : r2(e.unitValue), details: s(e.details),
      expectedAmount: r2(e.expectedAmount), currency: e.currency, reimbursedAmount: r2(e.reimbursedAmount), caseId: e.caseId, caseStatus: e.caseStatus,
      highlightColor: e.highlightColor,
    }),
    columns: (c, at) => ({
      claimType: sqlText(sql`(CASE ${c['claimType']!} ${sql.join(Object.entries(OTHER_CLAIM_LABEL).map(([k, v]) => sql`WHEN ${k} THEN ${v}`), sql` `)} ELSE ${c['claimType']!} END)`),
      fnSKU: sqlText(c['fnSKU']!), sku: sqlText(c['sku']!), orderId: sqlText(c['orderId']!), eventDate: sqlDate(c['eventDate']!),
      units: sqlNumber(sql`${c['units']!}`), unitValue: sqlNumber(r2Sql(c['unitValue']!)), details: sqlText(c['details']!), expectedAmount: money(c['expectedAmount']!),
      currency: sqlNullableText(c['currency']!), ...tailSql(c, at),
    }),
  }),
];

/** A list row plus its claim window columns (Claim Status, Claim By). */
const withClaim = (sp: Spec<CaseRow>, e: CaseRow, today: Date): Row => ({ ...(sp.grid(e) as Row), ...claimListFields(e, CLAIM_KIND[sp.path]!, today) });

/** Which claim each list holds, for its day (claimDates.ts). */
const CLAIM_KIND: Record<string, ClaimKind> = {
  lostinventory: 'lost', damagedinventory: 'damaged', disposedinventory: 'disposed', missinginventory: 'missing', underpaid: 'underpaid', fees: 'fee', otherclaims: 'other',
};
/** The words the list shows for a BackendOtherClaims type. */
export const OTHER_CLAIM_LABEL: Record<string, string> = { returns: 'Customer return', removals: 'Removal order', storage: 'Storage fee', removal_damaged: 'Removal damaged', removal_grading: 'Removal graded wrong' };

export const RECONCILIATION_TYPES: ReconciliationType[] = SPECS.map((x) => ({ path: x.path, updateModel: x.updateModel, idOf: x.idOf }));

/**
 * BackendLostInventory/Damaged/Disposed/Missing/Underpaid/FeesDatabase of the admin tool: grid of every client's rows, case information, highlight, soft delete.
 * The six .NET classes are copies of each other; they differ only in columns, the grid filter and whether the notification names the ASIN or the FnSKU,
 * so one table-driven implementation serves all (each spec was checked against its own .NET class).
 */
export class AdminReconciliationRepository {
  constructor(protected readonly deps: RepoDeps, protected readonly repos: Repositories, protected readonly core: AdminCoreRepos) {}
  private now(): Date { return (this.deps.now ?? (() => new Date()))(); }
  private spec(path: string): Spec<CaseRow> {
    const sp = SPECS.find((x) => x.path === path);
    if (!sp) throw new Error(`unknown reconciliation type ${path}`);
    return sp;
  }
  private col(sp: Spec<CaseRow>, name: string): AnyMySqlColumn { return (sp.table as unknown as Record<string, AnyMySqlColumn>)[name]!; }
  /** The active row with this id, if the signed-in user may see it (a row outside the scope is treated as missing). */
  private activeById(sp: Spec<CaseRow>, id: string, scope: AdminScope): Promise<CaseRow | undefined> {
    return sp.repo(this.repos).get((e) => e.isActive === true && guidEq(e.id, id), and(eq(this.col(sp, 'id'), id.toLowerCase()), eq(this.col(sp, 'isActive'), true)) as SQL)
      .then((rows) => rows.find((r) => inScope(scope, r.personId, r.personTokenId)));
  }

  /**
   * Every active row the user may see (IsAdmin: every client; others: their granted merchants. Fix ADMIN_QUIRKS 19), Lost: only rows with an expected amount > 0,
   * in table order. The UI filters by client / merchant itself.
   */
  /**
   * One page of the grid, answered by MySQL (grids/sqlPaged.ts): the same rows as getGridViewModel() + the in-memory engine, without loading the table. The base is
   * what getGridViewModel() keeps (IsActive, Lost: ExpectedAmount > 0, the user's permissions) plus the page's client / merchant pre-filter.
   */
  async getGridPage(path: string, q: GridQuery, scope: AdminScope = SCOPE_ALL): Promise<PagedResult<Row>> {
    const sp = this.spec(path);
    const cols = sp.table as unknown as Record<string, AnyMySqlColumn>;
    const pick = byClientMerchantSql(q, this.col(sp, 'personId'), this.col(sp, 'personTokenId'));
    // the shared date picker: the day each claim happened, a claim without one always stays (lost inventory and fees have none: no limit)
    const w = dayWindow(q);
    const base = and(
      eq(this.col(sp, 'isActive'), true), sp.onlyPositiveExpected ? gt(this.col(sp, 'expectedAmount'), 0) : undefined,
      scopeSql(scope, this.col(sp, 'personId'), this.col(sp, 'personTokenId')), inScopeSql(scope, this.col(sp, 'personId'), this.col(sp, 'personTokenId')), pick,
      notDataOnlySql(this.col(sp, 'personId')), // hidden data-only accounts, as getGridViewModel()
      w ? claimInWindow(CLAIM_KIND[path]!, `${w.from} 00:00:00`, `${w.to} 00:00:00`) : undefined,
    ) as SQL;
    return sqlPage<CaseRow, Row>({
      db: this.deps.db as Db, table: sp.table, id: this.col(sp, 'id'), base, spec: reconciliationSpecs[path]!, columns: sp.columns(cols, { kind: CLAIM_KIND[path]!, today: this.now() }), query: q,
      toRows: (rows) => rows.map((e) => withClaim(sp, e, this.now())),
      avoidIndex: 'ix_active_saved',
    });
  }

  async getGridViewModel(path: string, scope: AdminScope = SCOPE_ALL): Promise<unknown[]> {
    const sp = this.spec(path);
    const where = and(
      eq(this.col(sp, 'isActive'), true), sp.onlyPositiveExpected ? gt(this.col(sp, 'expectedAmount'), 0) : undefined,
      scopeSql(scope, this.col(sp, 'personId'), this.col(sp, 'personTokenId')),
      notDataOnlySql(this.col(sp, 'personId')),
    );
    const rows = (await sp.repo(this.repos).get((e) => e.isActive === true && (!sp.onlyPositiveExpected || (e.expectedAmount ?? 0) > 0), where as SQL))
      .filter((r) => inScope(scope, r.personId, r.personTokenId));
    return rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map((e) => withClaim(sp, e, this.now()));
  }

  /**
   * UpdateCaseInformation: stores CaseId / CaseStatus / ReimbursedAmount / CaseLastSavedOn and tells the client ("opened" / "resolved ... You got X refund." /
   * "updated"). The status is validated by the controller and the amount is written with two decimals and the currency (fix ADMIN_QUIRKS 20).
   */
  async updateCaseInformation(path: string, model: unknown, adminId: string, scope: AdminScope = SCOPE_ALL): Promise<boolean> {
    const sp = this.spec(path);
    const input = model as { caseId: string | null; caseStatus: string | null; reimbursedAmount: number | null };
    const existing = await this.activeById(sp, sp.idOf(model as never), scope);
    if (!existing) return false;
    existing.caseId = input.caseId;
    existing.caseStatus = input.caseStatus;
    existing.reimbursedAmount = input.reimbursedAmount;
    existing.caseLastSavedOn = this.now();
    existing.claimStatus = statusAt(existing, this.now()); // a case id makes it 'case' at once, clearing it brings the window back
    await sp.repo(this.repos).update(existing, adminId);
    const name = sp.label === 'ASIN' ? existing.asin : existing.fnSKU;
    const message = caseMessage(sp.label, name, existing.caseStatus ?? '', existing.reimbursedAmount, existing.currency);
    await this.repos.notifications.insertNotification(newNotifications({
      backendPersonId: adminId, personId: existing.personId, region: existing.region, personTokenId: existing.personTokenId, notificationId: existing.caseId,
      notificationMessage: message, notificationDate: this.now(), isDismissed: false, highlightColor: 1,
    }));
    return true;
  }

  async saveHighlightColor(path: string, id: string, color: number, adminId: string, scope: AdminScope = SCOPE_ALL): Promise<void> {
    const sp = this.spec(path);
    const existing = await this.activeById(sp, id, scope);
    if (existing) {
      existing.highlightColor = color;
      await sp.repo(this.repos).update(existing, adminId);
    }
  }

  /** Soft delete (IsActive = 0): the row leaves the grid, stays in the table. */
  async deleteRow(path: string, id: string, adminId: string, scope: AdminScope = SCOPE_ALL): Promise<void> {
    const sp = this.spec(path);
    const existing = await this.activeById(sp, id, scope);
    if (existing) await sp.repo(this.repos).delete(existing, adminId);
  }
}
