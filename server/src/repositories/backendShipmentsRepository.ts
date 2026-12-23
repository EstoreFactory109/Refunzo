import { and, eq, sql } from 'drizzle-orm';
import { guidEq, newGuid } from '../common/guid.js';
import { CommonRepository } from '../db/commonRepository.js';
import { regionToCurrency } from '../common/countryCurrency.js';
import { backendShipments } from '../db/schema/tables.js';
import { tableMeta } from '../db/schema/meta.js';
import { newBackendShipments, type BackendShipmentItems, type BackendShipments, type PersonTokens } from '../db/schema/entities.js';
import { newBackendShipmentProcessViewModel, type BackendShipmentProcessViewModel } from '../models/viewModels.js';
import { dbNum, rawRows, type RepoDeps } from './support.js';
import type { Repositories } from './index.js';
import { EMPTY_COSTS } from './productCostsRepository.js';
import type { ValuationBasis } from '../claims/valuation.js';
import { listAt, splitString } from '../common/dotnetString.js';
import { tryParseDouble } from '../common/dotnetParse.js';
import { splitLines, tokenCurrency } from './importSupport.js';

/** BackendShipmentDatabase */
export class BackendShipmentsRepository extends CommonRepository<BackendShipments> {
  constructor(private readonly deps: RepoDeps, private readonly repos: Repositories) {
    super(deps.db, backendShipments, tableMeta.backendShipments, { now: deps.now });
  }

  private mapRows(rows: Record<string, unknown>[]): BackendShipmentProcessViewModel[] {
    return rows.map((r) => newBackendShipmentProcessViewModel({
      shipmentId: String(r.ShipmentId), shipmentName: r.ShipmentName as string, sku: String(r.SKU), fnSKU: String(r.FnSKU),
      quantityShipped: dbNum(r.QuantityShipped), quantityReceived: dbNum(r.QuantityReceived),
    }));
  }

  /**
   * Shipments join their OWN items (ShipmentId + PersonId) and only active rows count (fix #11 / #5: the original joined on ShipmentId only and
   * ignored IsActive, so another tenant's shipment with the same id multiplied every sum). Each FnSKU is valued with ONE BackendShipmentItems row
   * (the one in the token's currency, else the first), so several rows sharing an FnSKU no longer multiply ExpectedAmount (fix #11).
   * EF emits no ORDER BY: ORDER BY the row ids stands in for heap order (PARITY-QUIRK 36), which decides the "first" ShipmentName of a group.
   * `ShipmentId IN (...)` in query 2 is a case-insensitive SQL match, while the in-memory regrouping below is ordinal (as in .NET).
   */
  async processBackendShipmentsOnImport(token: PersonTokens): Promise<void> {
    const personId = token.personId.toLowerCase();
    const tokenId = token.id.toLowerCase();
    const first = this.mapRows(await rawRows<Record<string, unknown>>(this.deps.db, sql`
      SELECT a.ShipmentId, a.ShipmentName, COALESCE(s.SellerSKU, '') AS SKU, COALESCE(s.FulfillmentNetworkSKU, '') AS FnSKU,
             CASE WHEN s0.Id IS NULL THEN s.QuantityShipped ELSE s0.AdjustedShipped END AS QuantityShipped,
             CASE WHEN s0.Id IS NULL THEN s.QuantityReceived ELSE s0.AdjustedReceived END AS QuantityReceived
      FROM AllShipments a
      INNER JOIN ShipmentItems s ON a.ShipmentId = s.ShipmentId AND s.PersonId = a.PersonId AND s.IsActive = 1
      LEFT JOIN ShipmentAdjustments s0 ON s.Id = s0.ShipmentItemId AND s0.IsActive = 1
      WHERE (a.PersonId = ${personId} AND a.PersonTokenId = ${tokenId} AND a.IsActive = 1)
        AND ((s0.Id IS NOT NULL AND s0.AdjustedShipped > s0.AdjustedReceived) OR (s0.Id IS NULL AND s.QuantityShipped > s.QuantityReceived))
      ORDER BY a.Id, s.Id, s0.Id`));
    const uniqueList = [...new Set(first.map((l) => l.shipmentId))];

    let list: BackendShipmentProcessViewModel[] = [];
    if (uniqueList.length > 0) { // `IN ()` with no values is false in EF, so the query returns nothing
      const inList = sql.join(uniqueList.map((u) => sql`${u}`), sql`, `);
      list = this.mapRows(await rawRows<Record<string, unknown>>(this.deps.db, sql`
        SELECT a.ShipmentId, a.ShipmentName, COALESCE(s.SellerSKU, '') AS SKU, COALESCE(s.FulfillmentNetworkSKU, '') AS FnSKU,
               CASE WHEN s0.Id IS NULL THEN s.QuantityShipped ELSE s0.AdjustedShipped END AS QuantityShipped,
               CASE WHEN s0.Id IS NULL THEN s.QuantityReceived ELSE s0.AdjustedReceived END AS QuantityReceived
        FROM AllShipments a
        INNER JOIN ShipmentItems s ON a.ShipmentId = s.ShipmentId AND s.PersonId = a.PersonId AND s.IsActive = 1
        LEFT JOIN ShipmentAdjustments s0 ON s.Id = s0.ShipmentItemId AND s0.IsActive = 1
        WHERE (a.PersonId = ${personId} AND a.PersonTokenId = ${tokenId} AND a.IsActive = 1) AND a.ShipmentId IN (${inList})
        ORDER BY a.Id, s.Id, s0.Id`));
    }

    const inserts: BackendShipments[] = [];
    const updates: BackendShipments[] = [];
    // Both reads happen ONCE, before the loop (they ran once per shipment, each reading every row of the person). Same answers: nothing is
    // written until after the loop, so every shipment saw these same rows; the first existing row per ShipmentId wins, as `get(...)[0]` did,
    // and filtering `activeItems` keeps its row order, so each FnSKU is valued with the same row.
    // (a Map compares keys like `===`, so the lookup by ShipmentId is exactly the old `b.shipmentId === item`)
    const existingByShipmentId = new Map<BackendShipments['shipmentId'], BackendShipments>();
    if (uniqueList.length > 0) {
      for (const b of await this.get(
        (b) => b.isActive === true && guidEq(b.personId, token.personId) && b.region === token.region,
        eq(backendShipments.personId, personId),
      )) if (!existingByShipmentId.has(b.shipmentId)) existingByShipmentId.set(b.shipmentId, b);
    }
    const activeItems: BackendShipmentItems[] = uniqueList.length === 0 ? [] : await this.repos.backendShipmentItems.getEntities(
      (b) => b.isActive === true && guidEq(b.personId, token.personId),
      and(eq(this.repos.backendShipmentItems.personIdColumn, personId), eq(this.repos.backendShipmentItems.isActiveColumn, true)),
    );
    const costs = uniqueList.length === 0 ? EMPTY_COSTS : await this.repos.productCosts.costIndex(token.id);
    for (const item of uniqueList) {
      const existing = existingByShipmentId.get(item);
      const group = list.filter((l) => l.shipmentId === item);
      const fnSKUs = group.map((l) => l.fnSKU);
      const allItems = activeItems.filter((b) => fnSKUs.includes(b.fnSKU));

      // one valuation row per FnSKU: the token's currency first, else the first row (fix #11)
      const tokCurrency = (() => { try { return regionToCurrency(token.region); } catch { return null; } })();
      const byFnSku = new Map<string, BackendShipmentItems>();
      for (const it of allItems) {
        const cur = byFnSku.get(it.fnSKU);
        if (!cur || (cur.currency !== tokCurrency && it.currency === tokCurrency)) byFnSku.set(it.fnSKU, it);
      }
      const shipItems = [...byFnSku.values()];

      // group by ShipmentId over rows that already share it: zero or one group. The missing units are valued at the seller's cost per
      // product (QUIRKS #57; was ReimbursementPerUnit = sale price - fees): a product without a cost adds no money, and a shipment with no
      // costed product at all has no amount ("Amazon's estimate").
      const actual = group.length === 0 ? null : (() => {
        let shipped = 0, located = 0, discrepancy = 0, gross = 0, known = 0, unknown = 0;
        for (const g of group) shipped += g.quantityShipped;
        for (const g of group) located += g.quantityReceived;
        for (const g of group) {
          if (g.quantityShipped <= g.quantityReceived) continue;
          const units = g.quantityShipped - g.quantityReceived;
          discrepancy += units;
          const item = shipItems.find((it) => it.fnSKU === g.fnSKU);
          const cost = costs.find(item?.asin ?? null, g.fnSKU, g.sku);
          if (cost === null) unknown++; else { known++; gross += units * cost; }
        }
        const basis: ValuationBasis = known === 0 ? 'amazon_estimate' : unknown > 0 ? 'partial_cost' : 'cost';
        return { shipmentId: group[0]!.shipmentId, shipmentName: group[0]!.shipmentName, shippedQuantity: shipped, locatedQuantity: located, discrepancyQuantity: discrepancy,
          grossAmount: known === 0 ? (discrepancy > 0 ? null : 0) : gross, basis };
      })();

      if (actual !== null) {
        // string.Join(", ", currencies.Distinct()): null and "" are distinct values that both print as ""
        const currency = [...new Set(shipItems.map((s) => s.currency))].map((c) => c ?? '').join(', ');
        if (existing) {
          if (!updates.some((u) => guidEq(u.id, existing.id))) {
            existing.shipmentName = actual.shipmentName;
            existing.shippedQuantity = actual.shippedQuantity;
            existing.locatedQuantity = actual.locatedQuantity;
            existing.discrepancyQuantity = actual.discrepancyQuantity;
            existing.grossAmount = actual.grossAmount;
            existing.valuationBasis = actual.basis;
            existing.expectedAmount = netOfPaid(actual.grossAmount, existing.amazonPaidAmount);
            existing.currency = currency;
            updates.push(existing);
          }
        } else {
          inserts.push(newBackendShipments({
            id: newGuid(), personId: token.personId, region: token.region, personTokenId: token.id, highlightColor: 0,
            shipmentId: actual.shipmentId ?? '', shipmentName: actual.shipmentName ?? '', shippedQuantity: actual.shippedQuantity,
            locatedQuantity: actual.locatedQuantity, discrepancyQuantity: actual.discrepancyQuantity, grossAmount: actual.grossAmount,
            valuationBasis: actual.basis, expectedAmount: actual.grossAmount, currency,
          }));
        }
      }
    }
    await this.insertRange(inserts, token.personId);
    await this.updateRange(updates, token.personId);
  }

  /** Dates each shipment by its first Receipts line in the ledger detail (the inbound window counts from it); the earliest date seen is kept. */
  async setFirstReceipts(token: PersonTokens, firstReceipt: Map<string, Date>): Promise<void> {
    if (firstReceipt.size === 0) return;
    const rows = await this.get((b) => b.isActive === true && guidEq(b.personTokenId, token.id) && firstReceipt.has(b.shipmentId),
      and(eq(backendShipments.personTokenId, token.id.toLowerCase()), eq(backendShipments.isActive, true)));
    const changed: BackendShipments[] = [];
    for (const row of rows) {
      const d = firstReceipt.get(row.shipmentId)!;
      if (row.eventDate === null || d.getTime() < row.eventDate.getTime()) { row.eventDate = d; changed.push(row); }
    }
    if (changed.length > 0) await this.updateRange(changed, token.personId);
  }

  /**
   * What Amazon already paid per inbound shipment: Lost_Inbound / Damaged_Inbound rows of the reimbursements report (minus their
   * reversals), matched to the shipment by the report's amazon-order-id, which holds the shipment id for inbound reimbursements
   * (NOT VERIFIED against a live report). Each matched shipment's claim becomes its gross value less that payment, never below 0.
   */
  async storeInboundReimbursements(tabData: string, token: PersonTokens): Promise<number> {
    const lines = splitLines(tabData);
    const h = splitString(listAt(lines, 0), '\t', true);
    const reasonIx = h.indexOf('reason'), orderIx = h.indexOf('amazon-order-id'), amountIx = h.indexOf('amount-total'), currencyIx = h.indexOf('currency-unit');
    const origTypeIx = h.indexOf('original-reimbursement-type');
    if (reasonIx < 0 || orderIx < 0 || amountIx < 0 || currencyIx < 0) return 0; // a report without these columns has nothing to match
    const tokCurrency = tokenCurrency(token.region);
    const paid = new Map<string, number>();
    for (let i = 1; i < lines.length; i++) {
      const t = splitString(lines[i]!, '\t');
      const reason = listAt(t, reasonIx).toLowerCase();
      const shipmentId = listAt(t, orderIx).trim();
      if (shipmentId === '' || listAt(t, currencyIx) !== tokCurrency) continue;
      const inbound = reason === 'lost_inbound' || reason === 'damaged_inbound'
        || (reason === 'reimbursement_reversal' && /_inbound$/i.test(origTypeIx >= 0 ? listAt(t, origTypeIx) : ''));
      if (!inbound) continue;
      paid.set(shipmentId, (paid.get(shipmentId) ?? 0) + tryParseDouble(listAt(t, amountIx))); // a reversal's amount is negative
    }
    if (paid.size === 0) return 0;
    const rows = await this.get((b) => b.isActive === true && guidEq(b.personTokenId, token.id) && paid.has(b.shipmentId),
      and(eq(backendShipments.personTokenId, token.id.toLowerCase()), eq(backendShipments.isActive, true)));
    for (const row of rows) {
      row.amazonPaidAmount = Math.max(0, paid.get(row.shipmentId)!);
      row.expectedAmount = netOfPaid(row.grossAmount, row.amazonPaidAmount);
    }
    if (rows.length > 0) await this.updateRange(rows, token.personId);
    return rows.length;
  }
}

/** What is left to claim: the gross value less what Amazon already paid, never below 0 (no gross value: no amount). */
export function netOfPaid(gross: number | null, paid: number | null): number | null {
  return gross === null ? null : Math.max(0, gross - (paid ?? 0));
}
