import { and, eq, sql } from 'drizzle-orm';
import { guidEq, newGuid } from '../common/guid.js';
import { CommonRepository } from '../db/commonRepository.js';
import { regionToCurrency } from '../common/countryCurrency.js';
import { backendShipments } from '../db/schema/tables.js';
import { tableMeta } from '../db/schema/meta.js';
import { newBackendShipments, type BackendShipmentItems, type BackendShipments, type PersonTokens } from '../db/schema/entities.js';
import { newBackendShipmentProcessViewModel, type BackendShipmentProcessViewModel } from '../models/viewModels.js';
import { dbDate, dbNum, rawRows, type RepoDeps } from './support.js';
import type { Repositories } from './index.js';
import { EMPTY_COSTS } from './productCostsRepository.js';
import { capUnitValue, groupBasis, type ValuationBasis } from '../claims/valuation.js';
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
    const costs = uniqueList.length === 0 ? EMPTY_COSTS : await this.repos.productCosts.costIndex(token.id, token.region);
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
          if (cost === null) unknown++; else { known++; gross += units * capUnitValue(cost, costs.region)!; }
        }
        const basis: ValuationBasis = groupBasis(known, unknown, costs.kind);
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
            // a shipment Amazon has paid units of keeps the value storeInboundReimbursements gave it (that step runs after this one, with the
            // reimbursements report, in every fetch: the units paid per product are not stored to redo it here)
            if ((existing.amazonPaidUnits ?? 0) <= 0) existing.expectedAmount = actual.grossAmount;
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
   * What Amazon already paid per inbound shipment: Lost_Inbound / Damaged_Inbound rows of the reimbursements report, reversals counted back.
   * The real report leaves amazon-order-id EMPTY on these rows (BAR-U-EAT, Dec 2026: 12 units of B0CG2QTWRB paid on 19 June under case
   * 20893767981, no shipment named), so a payment is matched to a shipment by, in this order:
   *   1. amazon-order-id, when it holds one of the seller's shipment ids;
   *   2. case-id, when it is the case stored on a shipment claim;
   *   3. the FNSKU: the shipments short of that product whose date (first receipt, else the day Refunzo stored the shipment) is on or before
   *      the payment, the latest first, never more
   *      units than a shipment is short of it.
   * The paid UNITS come off the claim (a shipment fully paid claims nothing; the rest is valued at the seller's cost as in
   * processBackendShipmentsOnImport). A payment below cost is the underpaid claim's business, so it is not claimed here a second time.
   * AmazonPaidAmount keeps the money Amazon paid, AmazonPaidUnits the units.
   */
  async storeInboundReimbursements(tabData: string, token: PersonTokens): Promise<number> {
    const lines = splitLines(tabData);
    const h = splitString(listAt(lines, 0), '\t', true);
    const ix = (n: string) => h.indexOf(n);
    const reasonIx = ix('reason'), orderIx = ix('amazon-order-id'), amountIx = ix('amount-total'), currencyIx = ix('currency-unit');
    const origTypeIx = ix('original-reimbursement-type'), caseIx = ix('case-id'), fnSkuIx = ix('fnsku'), qtyIx = ix('quantity-reimbursed-total'), dateIx = ix('approval-date');
    if (reasonIx < 0 || amountIx < 0 || currencyIx < 0) return 0; // a report without these columns has nothing to match
    const tokCurrency = tokenCurrency(token.region);
    type Paid = { shipmentId: string; caseId: string; fnSku: string; qty: number; amount: number; day: number | null };
    const payments: Paid[] = [];
    for (let i = 1; i < lines.length; i++) {
      const t = splitString(lines[i]!, '\t');
      const reason = listAt(t, reasonIx).toLowerCase();
      if (listAt(t, currencyIx) !== tokCurrency) continue;
      const inbound = reason === 'lost_inbound' || reason === 'damaged_inbound'
        || (reason === 'reimbursement_reversal' && /_inbound$/i.test(origTypeIx >= 0 ? listAt(t, origTypeIx) : ''));
      if (!inbound) continue;
      const day = dateIx >= 0 ? Date.parse(listAt(t, dateIx).slice(0, 10)) : NaN;
      payments.push({ shipmentId: orderIx >= 0 ? listAt(t, orderIx).trim() : '', caseId: caseIx >= 0 ? listAt(t, caseIx).trim() : '',
        fnSku: fnSkuIx >= 0 ? listAt(t, fnSkuIx).trim() : '', qty: qtyIx >= 0 ? tryParseDouble(listAt(t, qtyIx)) : 0, // a reversal's quantity and amount are negative
        amount: tryParseDouble(listAt(t, amountIx)), day: Number.isNaN(day) ? null : day });
    }
    const rows = await this.get((b) => b.isActive === true && guidEq(b.personTokenId, token.id),
      and(eq(backendShipments.personTokenId, token.id.toLowerCase()), eq(backendShipments.isActive, true)));
    if (rows.length === 0 || (payments.length === 0 && !rows.some((r) => (r.amazonPaidUnits ?? 0) > 0))) return 0;
    const byShipment = new Map(rows.map((r) => [r.shipmentId, r]));
    const byCase = new Map(rows.filter((r) => (r.caseId ?? '').trim() !== '').map((r) => [r.caseId!.trim(), r]));
    const short = (await this.shortLines(token)).filter((l) => byShipment.has(l.shipmentId));
    // the shipment's first receipt (ledger detail, collected before this report), else the day Refunzo first stored the shipment
    const created = new Map(short.map((l) => [l.shipmentId, l.createdOn]));
    const dayOf = (shipmentId: string) => byShipment.get(shipmentId)?.eventDate?.getTime() ?? created.get(shipmentId)?.getTime() ?? null;

    const paidUnits = new Map<string, number>(); // shipmentId|fnSku -> units paid
    const paidMoney = new Map<string, number>(); // shipmentId -> money paid
    const k = (shipmentId: string, fnSku: string) => `${shipmentId}|${fnSku}`;
    const shortOf = (shipmentId: string, fnSku: string) => short.filter((l) => l.shipmentId === shipmentId && l.fnSku === fnSku).reduce((n, l) => n + l.units, 0);
    for (const p of payments.sort((a, b) => (a.day ?? 0) - (b.day ?? 0))) {
      const direct = byShipment.get(p.shipmentId) ?? byCase.get(p.caseId);
      const candidates = direct ? [direct.shipmentId]
        : [...new Set(short.filter((l) => l.fnSku === p.fnSku && (p.day === null || dayOf(l.shipmentId) === null || dayOf(l.shipmentId)! <= p.day)).map((l) => l.shipmentId))]
          .sort((a, b) => (dayOf(b) ?? 0) - (dayOf(a) ?? 0));
      let left = Math.abs(p.qty);
      const perUnit = p.qty !== 0 ? p.amount / p.qty : 0;
      for (const sid of candidates) {
        if (left <= 0) break;
        const have = paidUnits.get(k(sid, p.fnSku)) ?? 0;
        const take = p.qty >= 0 ? (direct ? left : Math.min(left, Math.max(0, shortOf(sid, p.fnSku) - have))) : Math.min(left, have);
        if (take <= 0) continue;
        paidUnits.set(k(sid, p.fnSku), have + (p.qty >= 0 ? take : -take));
        paidMoney.set(sid, (paidMoney.get(sid) ?? 0) + perUnit * (p.qty >= 0 ? take : -take));
        left -= take;
      }
    }

    const costs = await this.repos.productCosts.costIndex(token.id, token.region);
    const asinOf = new Map((await this.repos.backendShipmentItems.getEntities((b) => b.isActive === true && guidEq(b.personId, token.personId),
      and(eq(this.repos.backendShipmentItems.personIdColumn, token.personId.toLowerCase()), eq(this.repos.backendShipmentItems.isActiveColumn, true))))
      .map((b) => [b.fnSKU, b.asin]));
    const changed: BackendShipments[] = [];
    for (const row of rows) {
      const units = [...paidUnits].filter(([key]) => key.startsWith(`${row.shipmentId}|`)).reduce((n, [, u]) => n + u, 0);
      if (units <= 0 && (row.amazonPaidUnits ?? 0) <= 0) continue; // never matched a payment: processBackendShipmentsOnImport's value stands
      let gross = 0, known = 0, unknown = 0;
      for (const l of short.filter((x) => x.shipmentId === row.shipmentId)) {
        const leftUnits = Math.max(0, l.units - (paidUnits.get(k(row.shipmentId, l.fnSku)) ?? 0));
        paidUnits.set(k(row.shipmentId, l.fnSku), Math.max(0, (paidUnits.get(k(row.shipmentId, l.fnSku)) ?? 0) - l.units)); // a line takes its share once
        if (leftUnits === 0) continue;
        const cost = costs.find(asinOf.get(l.fnSku) ?? null, l.fnSku, l.sku);
        if (cost === null) unknown += leftUnits; else { known += leftUnits; gross += leftUnits * capUnitValue(cost, costs.region)!; }
      }
      row.amazonPaidUnits = Math.max(0, units);
      row.amazonPaidAmount = Math.max(0, Math.round((paidMoney.get(row.shipmentId) ?? 0) * 100) / 100);
      row.expectedAmount = known + unknown === 0 ? 0 : known === 0 ? null : gross;
      changed.push(row);
    }
    if (changed.length > 0) await this.updateRange(changed, token.personId);
    return changed.length;
  }

  /** Every item of the token's shipments that Amazon received fewer units of than were sent (ShipmentAdjustments win over the item's counts). */
  private async shortLines(token: PersonTokens): Promise<{ shipmentId: string; fnSku: string; sku: string; units: number; createdOn: Date | null }[]> {
    return (await rawRows<Record<string, unknown>>(this.deps.db, sql`
      SELECT a.ShipmentId, a.CreatedOn, COALESCE(s.SellerSKU, '') AS SKU, COALESCE(s.FulfillmentNetworkSKU, '') AS FnSKU,
             CASE WHEN s0.Id IS NULL THEN s.QuantityShipped ELSE s0.AdjustedShipped END - CASE WHEN s0.Id IS NULL THEN s.QuantityReceived ELSE s0.AdjustedReceived END AS Units
      FROM AllShipments a
      INNER JOIN ShipmentItems s ON a.ShipmentId = s.ShipmentId AND s.PersonId = a.PersonId AND s.IsActive = 1
      LEFT JOIN ShipmentAdjustments s0 ON s.Id = s0.ShipmentItemId AND s0.IsActive = 1
      WHERE a.PersonId = ${token.personId.toLowerCase()} AND a.PersonTokenId = ${token.id.toLowerCase()} AND a.IsActive = 1
      ORDER BY a.Id, s.Id, s0.Id`))
      .map((r) => ({ shipmentId: String(r.ShipmentId), fnSku: String(r.FnSKU), sku: String(r.SKU), units: dbNum(r.Units), createdOn: r.CreatedOn === null ? null : dbDate(r.CreatedOn) }))
      .filter((l) => l.units > 0);
  }
}

