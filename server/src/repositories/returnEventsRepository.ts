import { sql } from 'drizzle-orm';
import { newGuid } from '../common/guid.js';
import { listAt, splitString } from '../common/dotnetString.js';
import type { PersonTokens } from '../db/schema/entities.js';
import { dbDate, dbNum, rawRows, type RepoDeps } from './support.js';
import { splitLines } from './importSupport.js';

/**
 * Events of customer orders, one row each, that the customer-returns claim (BackendOtherClaims, ClaimType 'returns') and the fee
 * overcharge claim (BackendFees) are worked out from:
 *   refund         a refund Amazon gave the customer (Finances API RefundEventList). Amount is the refunded principal less the referral fee
 *                  Amazon gave back with it (the Commission line of the refund): what Amazon pays the seller for a unit never returned is
 *                  that, less the fulfillment fee (QUIRKS #60)
 *   return         a unit the customer sent back (GET_FBA_FULFILLMENT_CUSTOMER_RETURNS_DATA)
 *   reimbursement  Amazon paid the seller for the order (CustomerReturn / CustomerServiceIssue rows of the reimbursements report; a reversal
 *                  of one counts its units back)
 *   sale           an FBA order line (Finances API ShipmentEventList); Amount is the fulfillment fee charged on it. Kept for orders with a
 *                  product the seller gave measurements for (to tell which product a fee_credit belongs to) and for refunded orders (read by
 *                  order, getFinancialEventsForOrder: a unit never returned is valued with the fee Amazon charged on that order, QUIRKS #63)
 *   order_checked  a refunded order read by order that had no FBA line: Detail 'not FBA' (shipped by the seller, so Amazon owes nothing for
 *                  it) or 'no sale found' (Amazon gave no sale; the fee report's fee is used). Keeps the order from being read again
 *   fee_credit     fulfillment fee Amazon refunded on an order after re-measuring a product (ServiceFeeEventList, FeeReason
 *                  WeightDimensionChange; positive = refunded to the seller). SKU is '' (Amazon names only the order)
 * EventKey makes re-reading the same event an update, so the daily reads can overlap.
 */
export type ReturnEventType = 'refund' | 'return' | 'reimbursement' | 'sale' | 'fee_credit' | 'order_checked';
export interface ReturnEvent {
  eventType: ReturnEventType;
  orderId: string;
  sku: string;
  eventKey: string;
  fnSku: string | null;
  asin: string | null;
  eventDate: Date | null;
  quantity: number;
  amount: number | null;
  currency: string | null;
  detail: string | null;
}

/** The reimbursement reasons that settle a customer order (and their reversals). */
export const ORDER_REIMBURSEMENT_REASONS = ['customerreturn', 'customerserviceissue'];

const date = (s: string | null | undefined): Date | null => {
  const t = (s ?? '').trim();
  if (t === '') return null;
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? null : d;
};
const num = (s: string | null | undefined): number | null => {
  const n = Number.parseFloat((s ?? '').trim());
  return Number.isFinite(n) ? n : null;
};
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : v === null || v === undefined ? '' : String(v));

/** Reads a tab-separated report into rows keyed by lower-case header. */
function table(text: string): Record<string, string>[] {
  const lines = splitLines(text);
  const h = splitString(listAt(lines, 0), '\t', true).map((x) => x.trim().toLowerCase());
  const out: Record<string, string>[] = [];
  for (let i = 1; i < lines.length; i++) {
    if (lines[i]!.trim() === '') continue;
    const cells = splitString(lines[i]!, '\t');
    out.push(Object.fromEntries(h.map((k, j) => [k, (cells[j] ?? '').trim()])));
  }
  return out;
}

type Money = { CurrencyCode?: unknown; CurrencyAmount?: unknown };
const moneyOf = (m: Money | undefined): number => Number(m?.CurrencyAmount ?? 0) || 0;
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/**
 * The refunds in one Finances API listFinancialEvents payload (`payload` of the answer). Amount is the refunded principal less the referral
 * fee refunded with it (Commission in ItemFeeAdjustmentList): Amazon reimburses a unit that never came back at that, less the fulfillment fee.
 */
export function parseRefundEvents(payload: unknown): { events: ReturnEvent[]; nextToken: string | null } {
  const p = (payload ?? {}) as { FinancialEvents?: { RefundEventList?: unknown[] }; NextToken?: unknown };
  const events: ReturnEvent[] = [];
  for (const raw of p.FinancialEvents?.RefundEventList ?? []) {
    const e = raw as { AmazonOrderId?: unknown; PostedDate?: unknown; ShipmentItemAdjustmentList?: unknown[] };
    const orderId = str(e.AmazonOrderId);
    if (orderId === '') continue;
    const posted = date(str(e.PostedDate));
    for (const rawItem of e.ShipmentItemAdjustmentList ?? []) {
      const it = rawItem as { SellerSKU?: unknown; OrderAdjustmentItemId?: unknown; QuantityShipped?: unknown; ItemChargeAdjustmentList?: unknown[]; ItemFeeAdjustmentList?: unknown[] };
      const sku = str(it.SellerSKU);
      if (sku === '') continue;
      let principal = 0, referral = 0, currency: string | null = null;
      for (const rawCharge of it.ItemChargeAdjustmentList ?? []) {
        const c = rawCharge as { ChargeType?: unknown; ChargeAmount?: Money };
        if (str(c.ChargeType) !== 'Principal') continue;
        principal += moneyOf(c.ChargeAmount);
        currency = str(c.ChargeAmount?.CurrencyCode) || currency;
      }
      for (const rawFee of it.ItemFeeAdjustmentList ?? []) {
        const f = rawFee as { FeeType?: unknown; FeeAmount?: Money };
        if (str(f.FeeType) === 'Commission') referral += moneyOf(f.FeeAmount);
      }
      const qty = Number(it.QuantityShipped ?? 0);
      const gross = round2(Math.abs(principal)), fee = round2(Math.abs(referral));
      events.push({
        eventType: 'refund', orderId, sku, eventKey: str(it.OrderAdjustmentItemId) || (posted?.toISOString() ?? ''), fnSku: null, asin: null, eventDate: posted,
        quantity: Number.isFinite(qty) && qty > 0 ? qty : 1, amount: round2(Math.max(0, gross - fee)), currency,
        detail: fee > 0 ? `principal ${gross}, referral ${fee}` : null,
      });
    }
  }
  const next = str(p.NextToken);
  return { events, nextToken: next === '' ? null : next };
}

/**
 * The FBA order lines (those charged a fulfillment fee) of a Finances payload's ShipmentEventList, as sale events (Amount = the fee), and
 * every order the list names, FBA or not (an order named with no FBA line was shipped by the seller).
 */
export function parseSaleLines(payload: unknown): { sales: ReturnEvent[]; orders: Set<string> } {
  const p = (payload ?? {}) as { FinancialEvents?: { ShipmentEventList?: unknown[] } };
  const sales: ReturnEvent[] = [], orders = new Set<string>();
  for (const raw of p.FinancialEvents?.ShipmentEventList ?? []) {
    const e = raw as { AmazonOrderId?: unknown; PostedDate?: unknown; ShipmentItemList?: unknown[] };
    const orderId = str(e.AmazonOrderId);
    if (orderId === '') continue;
    orders.add(orderId);
    let n = 0;
    for (const rawItem of e.ShipmentItemList ?? []) {
      const it = rawItem as { SellerSKU?: unknown; OrderItemId?: unknown; QuantityShipped?: unknown; ItemFeeList?: unknown[] };
      const sku = str(it.SellerSKU);
      let fee = 0, currency: string | null = null;
      for (const rawFee of it.ItemFeeList ?? []) {
        const f = rawFee as { FeeType?: unknown; FeeAmount?: Money };
        if (str(f.FeeType) !== 'FBAPerUnitFulfillmentFee') continue;
        fee += moneyOf(f.FeeAmount);
        currency = str(f.FeeAmount?.CurrencyCode) || currency;
      }
      if (sku === '' || fee === 0) continue; // not fulfilled by Amazon
      const qty = Number(it.QuantityShipped ?? 0);
      sales.push({
        eventType: 'sale', orderId, sku, eventKey: str(it.OrderItemId) || `${n}`, fnSku: null, asin: null, eventDate: date(str(e.PostedDate)),
        quantity: Number.isFinite(qty) && qty > 0 ? qty : 1, amount: round2(Math.abs(fee)), currency, detail: null,
      });
      n++;
    }
  }
  return { sales, orders };
}

/**
 * The re-measurement fee credits in one listFinancialEvents payload, and the FBA order lines that say which product each belongs to.
 * Credits (ServiceFeeEventList, FeeReason WeightDimensionChange) name only the order, so the FBA lines (those charged a fulfillment fee) of
 * every order with a product in `tracked` (SKUs the seller gave measurements for) are kept as sale events. Amazon gives a credit no date or
 * id: it is keyed by `windowStart` (the PostedAfter of the read) and its place among the order's credits in the window (`seen`, shared by the
 * window's pages), so re-reading the same window updates it. Credits of 0 are skipped.
 */
export function parseFeeEvents(payload: unknown, tracked: ReadonlySet<string>, windowStart: Date, seen: Map<string, number> = new Map()): { sales: ReturnEvent[]; credits: ReturnEvent[] } {
  const p = (payload ?? {}) as { FinancialEvents?: { ServiceFeeEventList?: unknown[] } };
  const all = parseSaleLines(payload).sales;
  const keep = new Set(all.filter((l) => tracked.has(l.sku)).map((l) => l.orderId));
  const sales = all.filter((l) => keep.has(l.orderId)), credits: ReturnEvent[] = [];
  for (const raw of p.FinancialEvents?.ServiceFeeEventList ?? []) {
    const e = raw as { AmazonOrderId?: unknown; FeeReason?: unknown; FeeList?: unknown[] };
    const orderId = str(e.AmazonOrderId);
    if (orderId === '' || str(e.FeeReason) !== 'WeightDimensionChange') continue;
    let amount = 0, currency: string | null = null;
    for (const rawFee of e.FeeList ?? []) {
      const f = rawFee as { FeeAmount?: Money };
      amount += moneyOf(f.FeeAmount);
      currency = str(f.FeeAmount?.CurrencyCode) || currency;
    }
    amount = round2(amount);
    if (amount === 0) continue;
    const n = seen.get(orderId) ?? 0;
    seen.set(orderId, n + 1);
    credits.push({
      eventType: 'fee_credit', orderId, sku: '', eventKey: `wdc:${windowStart.toISOString()}:${n}`, fnSku: null, asin: null, eventDate: windowStart,
      quantity: 0, amount, currency, detail: 'WeightDimensionChange',
    });
  }
  return { sales, credits };
}

/** The units customers sent back (GET_FBA_FULFILLMENT_CUSTOMER_RETURNS_DATA). */
export function parseCustomerReturns(text: string): ReturnEvent[] {
  return table(text).filter((r) => r['order-id'] && r['sku']).map((r) => ({
    eventType: 'return' as const, orderId: r['order-id']!, sku: r['sku']!, eventKey: r['license-plate-number'] || r['return-date'] || '',
    fnSku: r['fnsku'] || null, asin: r['asin'] || null, eventDate: date(r['return-date']), quantity: num(r['quantity']) ?? 1, amount: null, currency: null,
    detail: [r['detailed-disposition'], r['status'], r['reason']].filter(Boolean).join(' / ').slice(0, 255) || null,
  }));
}

/** The reimbursements that settle a customer order (reimbursements report): CustomerReturn / CustomerServiceIssue, reversals counted back. */
export function parseOrderReimbursements(text: string): ReturnEvent[] {
  const out: ReturnEvent[] = [];
  for (const r of table(text)) {
    const orderId = r['amazon-order-id'] ?? '', sku = r['sku'] ?? '';
    if (orderId === '' || sku === '') continue;
    const reason = (r['reason'] ?? '').toLowerCase();
    const reversal = reason === 'reimbursement_reversal' && ORDER_REIMBURSEMENT_REASONS.includes((r['original-reimbursement-type'] ?? '').toLowerCase());
    if (!ORDER_REIMBURSEMENT_REASONS.includes(reason) && !reversal) continue;
    const qty = Math.abs(num(r['quantity-reimbursed-total']) ?? 0);
    out.push({
      eventType: 'reimbursement', orderId, sku, eventKey: r['reimbursement-id'] || r['approval-date'] || '', fnSku: r['fnsku'] || null, asin: r['asin'] || null,
      eventDate: date(r['approval-date']), quantity: reversal ? -qty : qty, amount: num(r['amount-total']), currency: r['currency-unit'] || null, detail: r['reason'] || null,
    });
  }
  return out;
}

/**
 * Gives an order's returned and reimbursed units to its refunded SKUs: same SKU first, then what is left to the other SKUs (in the given order),
 * never more than a SKU's refunded units in all. A reversal (negative quantity) only lowers what there is to give.
 */
export function allocateSettled(lines: OrderReturnTotals[], events: { type: 'return' | 'reimbursement'; sku: string; qty: number }[]): void {
  const room = (l: OrderReturnTotals) => Math.max(0, l.refunded - l.returned - l.reimbursed);
  const give = (l: OrderReturnTotals, type: 'return' | 'reimbursement', qty: number) => {
    const n = Math.min(qty, room(l));
    if (type === 'return') l.returned += n; else l.reimbursed += n;
    return qty - n;
  };
  const left = { return: 0, reimbursement: 0 };
  for (const type of ['return', 'reimbursement'] as const) {
    const bySku = new Map<string, number>();
    for (const e of events) if (e.type === type) bySku.set(e.sku, (bySku.get(e.sku) ?? 0) + e.qty);
    for (const [sku, qty] of bySku) {
      if (qty <= 0) continue;
      const own = lines.find((l) => l.sku === sku);
      left[type] += own ? give(own, type, qty) : qty;
    }
  }
  for (const type of ['return', 'reimbursement'] as const) for (const l of lines) if (left[type] > 0) left[type] = give(l, type, left[type]);
}

/** Per customer order and SKU, the totals the returns claim compares. */
export interface OrderReturnTotals {
  orderId: string; sku: string; fnSku: string | null; asin: string | null;
  refunded: number; refundAmount: number; currency: string | null; firstRefund: Date | null;
  returned: number; reimbursed: number;
}

/** Table ReturnEvents (migration 020). */
export class ReturnEventsRepository {
  private readonly now: () => Date;
  constructor(private readonly deps: RepoDeps) { this.now = deps.now ?? (() => new Date()); }

  /** Inserts or updates the events (same type, order, SKU and EventKey = the same event). Returns how many were written. */
  async store(events: ReturnEvent[], token: PersonTokens): Promise<number> {
    const now = this.now();
    for (let i = 0; i < events.length; i += 200) {
      const part = events.slice(i, i + 200);
      await this.deps.db.execute(sql`
        INSERT INTO ReturnEvents (Id, PersonId, PersonTokenId, Region, EventType, OrderId, SKU, EventKey, FnSKU, ASIN, EventDate, Quantity, Amount, Currency, Detail, CreatedOn, ModifiedOn)
        VALUES ${sql.join(part.map((e) => sql`(${newGuid()}, ${token.personId.toLowerCase()}, ${token.id.toLowerCase()}, ${token.region}, ${e.eventType}, ${e.orderId.slice(0, 64)},
          ${e.sku.slice(0, 255)}, ${e.eventKey.slice(0, 128)}, ${e.fnSku?.slice(0, 255) ?? null}, ${e.asin?.slice(0, 255) ?? null}, ${e.eventDate}, ${e.quantity}, ${e.amount},
          ${e.currency?.slice(0, 50) ?? null}, ${e.detail?.slice(0, 255) ?? null}, ${now}, ${now})`), sql`, `)}
        ON DUPLICATE KEY UPDATE FnSKU = COALESCE(VALUES(FnSKU), FnSKU), ASIN = COALESCE(VALUES(ASIN), ASIN), EventDate = VALUES(EventDate),
          Quantity = VALUES(Quantity), Amount = VALUES(Amount), Currency = VALUES(Currency), Detail = VALUES(Detail), ModifiedOn = VALUES(ModifiedOn)`);
    }
    return events.length;
  }

  /** Drops events older than `before` (the returns claim never looks that far back). */
  async deleteBefore(personTokenId: string, before: Date): Promise<void> {
    await this.deps.db.execute(sql`DELETE FROM ReturnEvents WHERE PersonTokenId = ${personTokenId.toLowerCase()} AND EventDate < ${before}`);
  }

  /**
   * Per SKU, the fulfillment fee Amazon refunded itself (fee_credit events) on orders posted since `since`. A credit of an order with several
   * FBA lines is shared out by units. Credits of orders with no sale line kept (no product with measurements in them) are not counted.
   */
  async feeCreditsBySku(personTokenId: string, since: Date): Promise<Map<string, number>> {
    const tok = personTokenId.toLowerCase();
    const rows = await rawRows<Record<string, unknown>>(this.deps.db, sql`
      SELECT s.SKU, SUM(c.Amount * s.Quantity / o.Units) AS Credited
      FROM (SELECT OrderId, SUM(Amount) AS Amount FROM ReturnEvents WHERE PersonTokenId = ${tok} AND EventType = 'fee_credit' GROUP BY OrderId) c
      JOIN (SELECT OrderId, SUM(Quantity) AS Units, MIN(EventDate) AS Posted FROM ReturnEvents WHERE PersonTokenId = ${tok} AND EventType = 'sale' GROUP BY OrderId) o
        ON o.OrderId = c.OrderId
      JOIN ReturnEvents s ON s.PersonTokenId = ${tok} AND s.EventType = 'sale' AND s.OrderId = c.OrderId
      WHERE o.Units > 0 AND o.Posted >= ${since}
      GROUP BY s.SKU`);
    return new Map(rows.map((r) => [String(r.SKU), round2(dbNum(r.Credited))]));
  }

  /**
   * The refunded orders since `since` (first refund day) not yet read by order: no sale line and no order_checked event. Newest first, at most `limit`.
   */
  async refundedOrdersToRead(personTokenId: string, since: Date, limit: number): Promise<string[]> {
    const tok = personTokenId.toLowerCase();
    const rows = await rawRows<Record<string, unknown>>(this.deps.db, sql`
      SELECT r.OrderId, MIN(r.EventDate) AS FirstRefund FROM ReturnEvents r
      WHERE r.PersonTokenId = ${tok} AND r.EventType = 'refund'
        AND NOT EXISTS (SELECT 1 FROM ReturnEvents x WHERE x.PersonTokenId = ${tok} AND x.OrderId = r.OrderId AND x.EventType IN ('sale', 'order_checked'))
      GROUP BY r.OrderId
      HAVING MIN(r.EventDate) >= ${since}
      ORDER BY FirstRefund DESC
      LIMIT ${Math.max(0, Math.floor(limit))}`);
    return rows.map((r) => String(r.OrderId));
  }

  /**
   * Per order: the fulfillment fee per unit Amazon charged on each SKU (its sale lines), and whether Amazon fulfilled it at all (true: it has
   * a sale line; false: read by order and found shipped by the seller; null: not known).
   */
  async orderFulfillmentFees(personTokenId: string, orderIds: string[]): Promise<Map<string, { fba: boolean | null; fees: Map<string, number> }>> {
    const tok = personTokenId.toLowerCase();
    const out = new Map<string, { fba: boolean | null; fees: Map<string, number> }>();
    const ids = [...new Set(orderIds)];
    for (let i = 0; i < ids.length; i += 500) {
      const list = sql.join(ids.slice(i, i + 500).map((o) => sql`${o}`), sql`, `);
      for (const r of await rawRows<Record<string, unknown>>(this.deps.db, sql`
        SELECT OrderId, EventType, SKU, SUM(COALESCE(Amount, 0)) AS Amount, SUM(Quantity) AS Qty, MAX(Detail) AS Detail FROM ReturnEvents
        WHERE PersonTokenId = ${tok} AND EventType IN ('sale', 'order_checked') AND OrderId IN (${list})
        GROUP BY OrderId, EventType, SKU`)) {
        const o = out.get(String(r.OrderId)) ?? out.set(String(r.OrderId), { fba: null, fees: new Map() }).get(String(r.OrderId))!;
        if (r.EventType === 'sale') {
          const qty = dbNum(r.Qty);
          if (qty > 0) o.fees.set(String(r.SKU), round2(dbNum(r.Amount) / qty));
          o.fba = true;
        } else if (o.fba === null && String(r.Detail ?? '') === 'not FBA') o.fba = false;
      }
    }
    return out;
  }

  /**
   * The totals per order and SKU for the orders refunded between `from` and `to` (first refund day).
   * Returns and reimbursements are matched to the refund by ORDER: Amazon's reports often name another SKU for the same product than the
   * refund does (BAR-U-EAT, Dec 2026: refund "BUE-1018 FBA", reimbursement "BUE-1018"; one reimbursement even "2B-3KII-5VV4"), so a match on
   * order and SKU missed payments Amazon had made and claimed them again. Units of the same SKU are given to that SKU first; what is left of
   * the order's returns and reimbursements then goes to its other refunded SKUs, in SKU order, never more than a SKU's refunded units.
   */
  async refundedOrders(personTokenId: string, from: Date, to: Date): Promise<OrderReturnTotals[]> {
    const tok = personTokenId.toLowerCase();
    const refunds = await rawRows<Record<string, unknown>>(this.deps.db, sql`
      SELECT e.OrderId, e.SKU, MAX(e.FnSKU) AS FnSKU, MAX(e.ASIN) AS ASIN, SUM(e.Quantity) AS Refunded, SUM(COALESCE(e.Amount, 0)) AS RefundAmount,
        MAX(e.Currency) AS Currency, MIN(e.EventDate) AS FirstRefund
      FROM ReturnEvents e
      WHERE e.PersonTokenId = ${tok} AND e.EventType = 'refund'
      GROUP BY e.OrderId, e.SKU
      HAVING MIN(e.EventDate) >= ${from} AND MIN(e.EventDate) < ${to}
      ORDER BY e.OrderId, e.SKU`);
    if (refunds.length === 0) return [];
    const orders = [...new Set(refunds.map((r) => String(r.OrderId)))];
    const settled = new Map<string, { type: 'return' | 'reimbursement'; sku: string; qty: number; fnSku: string | null; asin: string | null }[]>();
    for (let i = 0; i < orders.length; i += 500) {
      const ids = sql.join(orders.slice(i, i + 500).map((o) => sql`${o}`), sql`, `);
      for (const r of await rawRows<Record<string, unknown>>(this.deps.db, sql`
        SELECT e.OrderId, e.EventType, e.SKU, SUM(e.Quantity) AS Qty, MAX(e.FnSKU) AS FnSKU, MAX(e.ASIN) AS ASIN FROM ReturnEvents e
        WHERE e.PersonTokenId = ${tok} AND e.EventType IN ('return', 'reimbursement') AND e.OrderId IN (${ids})
        GROUP BY e.OrderId, e.EventType, e.SKU`)) {
        const list = settled.get(String(r.OrderId)) ?? settled.set(String(r.OrderId), []).get(String(r.OrderId))!;
        list.push({ type: r.EventType as 'return' | 'reimbursement', sku: String(r.SKU ?? ''), qty: dbNum(r.Qty),
          fnSku: r.FnSKU === null ? null : String(r.FnSKU), asin: r.ASIN === null ? null : String(r.ASIN) });
      }
    }
    const out: OrderReturnTotals[] = refunds.map((r) => ({
      orderId: String(r.OrderId), sku: String(r.SKU), fnSku: r.FnSKU === null ? null : String(r.FnSKU), asin: r.ASIN === null ? null : String(r.ASIN),
      refunded: dbNum(r.Refunded), refundAmount: dbNum(r.RefundAmount), currency: r.Currency === null ? null : String(r.Currency),
      firstRefund: r.FirstRefund === null ? null : dbDate(r.FirstRefund), returned: 0, reimbursed: 0,
    }));
    for (const order of orders) {
      const lines = out.filter((o) => o.orderId === order);
      const events = settled.get(order) ?? [];
      allocateSettled(lines, events);
      // the refund carries no FNSKU / ASIN: take them from the order's returns and reimbursements (same SKU, else the order's only SKU)
      for (const l of lines) {
        const from = events.find((e) => e.sku === l.sku && e.fnSku) ?? (lines.length === 1 ? events.find((e) => e.fnSku) : undefined);
        if (l.fnSku === null && from) l.fnSku = from.fnSku;
        if (l.asin === null && from) l.asin = from.asin;
      }
    }
    return out;
  }

}
