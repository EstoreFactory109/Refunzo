import { and, eq, sql } from 'drizzle-orm';
import { guidEq, newGuid } from '../common/guid.js';
import { isNullOrWhiteSpace } from '../common/dotnetString.js';
import { CommonRepository } from '../db/commonRepository.js';
import { allShipments } from '../db/schema/tables.js';
import { tableMeta } from '../db/schema/meta.js';
import { newAllShipments, type AllShipments, type PersonTokens } from '../db/schema/entities.js';
import { newAllShipmentGridViewModel, type AllShipmentGridViewModel, type ShipmentData, type ShipmentResponseViewModel } from '../models/viewModels.js';
import { maxGuidSql } from '../db/sqlServerTypes.js';
import { dbNum, rawRows, type RepoDeps } from './support.js';
import type { Repositories } from './index.js';

/** Copies the SP-API shipment fields onto an entity exactly like both branches of UpsertShipments do. */
function applyShipmentFields(e: AllShipments, ship: ShipmentData): void {
  e.fromAddressName = ship.shipFromAddress?.name ?? '';
  e.fromAddressLine1 = ship.shipFromAddress?.addressLine1 ?? '';
  e.fromAddressLine2 = ship.shipFromAddress?.addressLine2 ?? '';
  e.fromAddressDistrict = ship.shipFromAddress?.districtOrCounty ?? '';
  e.fromAddressCity = ship.shipFromAddress?.city ?? '';
  e.fromAddressState = ship.shipFromAddress?.stateOrProvinceCode ?? '';
  e.fromAddressCountry = ship.shipFromAddress?.countryCode ?? '';
  e.fromAddressPostalCode = ship.shipFromAddress?.postalCode ?? '';
  e.shipmentName = ship.shipmentName ?? '';
  e.shipmentStatus = ship.shipmentStatus ?? '';
  e.lablePrepType = ship.labelPrepType ?? ''; // sic
  e.boxSource = ship.boxContentsSource ?? '';
  e.destinationCentreId = ship.destinationFulfillmentCenterId ?? '';
}

/** AllShipmentsDatabase */
export class AllShipmentsRepository extends CommonRepository<AllShipments> {
  constructor(private readonly deps: RepoDeps, private readonly repos: Repositories) {
    super(deps.db, allShipments, tableMeta.allShipments, { now: deps.now });
  }

  /** Returns the ids of the shipments that were newly inserted. */
  async upsertShipments(viewModel: ShipmentResponseViewModel, token: PersonTokens): Promise<string[]> {
    const results: string[] = [];
    // SQL (case-insensitive) lookup, no IsActive filter: every shipment id this person already has for the region
    const existingRows = await this.deps.db
      .select({ shipmentId: allShipments.shipmentId })
      .from(allShipments)
      .where(and(eq(allShipments.personId, token.personId.toLowerCase()), eq(allShipments.region, token.region)));
    const existingShipments = existingRows.map((r) => r.shipmentId);
    const entities: AllShipments[] = [];
    const updateEntities: AllShipments[] = [];
    const shipmentData = viewModel.payload?.shipmentData;
    if (shipmentData) {
      for (const ship of shipmentData) {
        if (isNullOrWhiteSpace(ship.shipmentId)) continue;
        if (!existingShipments.includes(ship.shipmentId as string)) {
          results.push(ship.shipmentId as string);
          const entity = newAllShipments({ id: newGuid(), personId: token.personId, region: token.region, personTokenId: token.id, shipmentId: ship.shipmentId as string, highlightColor: 0 });
          applyShipmentFields(entity, ship);
          entities.push(entity);
        } else {
          // fix #3: only this person's row with that shipment id (the original matched any tenant's row and took it over)
          const update = (await this.get(
            (s) => s.shipmentId === ship.shipmentId && s.isActive === true && guidEq(s.personId, token.personId),
            and(eq(allShipments.shipmentId, ship.shipmentId as string), eq(allShipments.isActive, true), eq(allShipments.personId, token.personId.toLowerCase())),
          ))[0];
          if (update) {
            update.personId = token.personId;
            update.region = token.region;
            update.personTokenId = token.id;
            update.shipmentId = ship.shipmentId as string;
            applyShipmentFields(update, ship);
            updateEntities.push(update);
          }
        }
      }
      await this.insertRange(entities, token.personId);
      await this.updateRange(updateEntities, token.personId); // two instances of one id here throw, like EF's identity map
    }
    return results;
  }

  /**
   * The shipments grid: one row per (ShipmentId, token), active rows only. Items (with their latest active adjustment) and the backend case status
   * are aggregated in sub-queries, so several backend / adjustment rows no longer multiply the quantities (fix #20). Sorted by discrepancy
   * (stable, ties by shipment id).
   */
  async getGridViewModel(personId: string): Promise<AllShipmentGridViewModel[]> {
    // AllShipmentId is MAX(Id) under SQL Server's uniqueidentifier ordering (quirk 43, kept: the grid row id the client sends back)
    const allRegions = await this.repos.amazonRegions.getAllRegions();
    const rows = await rawRows<Record<string, unknown>>(this.deps.db, sql`
      SELECT ${sql.raw(maxGuidSql('a.Id'))} AS AllShipmentId,
             COALESCE(MAX(a.Region), '') AS Region,
             a.PersonTokenId AS PersonTokenId,
             a.ShipmentId AS ShipmentId,
             COALESCE(MAX(a.ShipmentName), '') AS ShipmentName,
             COALESCE(MAX(CONCAT(COALESCE(a.FromAddressCity, ''), ', ', COALESCE(a.FromAddressState, ''))), '') AS \`From\`,
             COALESCE(MAX(a.DestinationCentreId), '') AS \`To\`,
             COALESCE((SELECT MAX(COALESCE(b.CaseStatus, 'N/A')) FROM BackendShipments b
                        WHERE b.ShipmentId = a.ShipmentId AND b.PersonId = a.PersonId AND b.IsActive = 1), 'N/A') AS CaseStatus,
             MAX(a.HighlightColor) AS HighlightColor,
             CAST(COALESCE(MAX(it.Shipped), 0) AS SIGNED) AS ShippedQuantity,
             CAST(COALESCE(MAX(it.Received), 0) AS SIGNED) AS ReceivedQuantity,
             CAST(CASE WHEN MAX(a.ShipmentStatus) = 'CLOSED'
                       THEN COALESCE(MAX(it.Shipped), 0) - COALESCE(MAX(it.Received), 0) ELSE -1 END AS SIGNED) AS DiscrepancyQuantity
      FROM AllShipments a
      LEFT JOIN (
        SELECT s.ShipmentId, s.PersonId,
               SUM(CASE WHEN aj.Id IS NULL THEN s.QuantityShipped ELSE aj.AdjustedShipped END) AS Shipped,
               SUM(CASE WHEN aj.Id IS NULL THEN s.QuantityReceived ELSE aj.AdjustedReceived END) AS Received
        FROM ShipmentItems s
        LEFT JOIN ShipmentAdjustments aj ON aj.Id = (
          SELECT x.Id FROM ShipmentAdjustments x
          WHERE x.ShipmentItemId = s.Id AND x.PersonId = s.PersonId AND x.IsActive = 1
          ORDER BY x.ModifiedOn DESC, x.Id DESC LIMIT 1)
        WHERE s.IsActive = 1 AND s.PersonId = ${personId.toLowerCase()}
        GROUP BY s.ShipmentId, s.PersonId
      ) it ON it.ShipmentId = a.ShipmentId AND it.PersonId = a.PersonId
      WHERE a.PersonId = ${personId.toLowerCase()} AND a.IsActive = 1
      GROUP BY a.ShipmentId, a.PersonTokenId
      ORDER BY a.ShipmentId, a.PersonTokenId`);
    const mapped = rows.map((r) => {
      const region = String(r.Region);
      return newAllShipmentGridViewModel({
        allShipmentId: String(r.AllShipmentId), region, personTokenId: String(r.PersonTokenId),
        shipmentUrlDomain: allRegions.find((x) => x.region === region)?.sellerCentralUrl ?? '',
        shipmentId: String(r.ShipmentId), shipmentName: String(r.ShipmentName), from: String(r.From), to: String(r.To), caseStatus: String(r.CaseStatus),
        highlightColor: dbNum(r.HighlightColor), shippedQuantity: dbNum(r.ShippedQuantity), receivedQuantity: dbNum(r.ReceivedQuantity),
        discrepancyQuantity: dbNum(r.DiscrepancyQuantity),
      });
    });
    return mapped.sort((x, y) => y.discrepancyQuantity - x.discrepancyQuantity); // OrderByDescending: stable
  }

  async getAllShipmentById(allShipmentId: string): Promise<AllShipments | null> {
    return this.getById(allShipmentId);
  }

  async saveHighlightColor(allShipmentId: string, color: number, personId: string): Promise<void> {
    const existing = (await this.get((s) => s.isActive && guidEq(s.id, allShipmentId), eq(allShipments.id, allShipmentId.toLowerCase())))[0];
    if (existing) {
      existing.highlightColor = color;
      await this.update(existing, personId);
    }
  }
}
