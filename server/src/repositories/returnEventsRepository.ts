import { sql } from 'drizzle-orm';
import { newGuid } from '../common/guid.js';
import { listAt, splitString } from '../common/dotnetString.js';
import type { PersonTokens } from '../db/schema/entities.js';
import { dbDate, dbNum, rawRows, type RepoDeps } from './support.js';
import { splitLines } from './importSupport.js';

/**
 * What the customer-returns claim (BackendOtherClaims, ClaimType 'returns') is worked out from: one row per event of a customer order.
 *   refund         a refund Amazon gave the customer (Finances API RefundEventList), its principal amount
 *   return         a unit the customer sent back (GET_FBA_FULFILLMENT_CUSTOMER_RETURNS_DATA)
 *   reimbursement  Amazon paid the seller for the order (CustomerReturn / CustomerServiceIssue rows of the reimbursements report; a reversal
 *                  of one counts its units back)
 * EventKey makes re-reading the same event an update, so the daily reads can overlap.
 */
export type ReturnEventType = 'refund' | 'return' | 'reimbursement';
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

/** The refunds in one Finances API listFinancialEvents payload (`payload` of the answer). */
export function parseRefundEvents(payload: unknown): { events: ReturnEvent[]; nextToken: string | null } {
  const p = (payload ?? {}) as { FinancialEvents?: { RefundEventList?: unknown[] }; NextToken?: unknown };
  const events: ReturnEvent[] = [];
  for (const raw of p.FinancialEvents?.RefundEventList ?? []) {
    const e = raw as { AmazonOrderId?: unknown; PostedDate?: unknown; ShipmentItemAdjustmentList?: unknown[] };
    const orderId = str(e.AmazonOrderId);
    if (orderId === '') continue;
    const posted = date(str(e.PostedDate));
    for (const rawItem of e.ShipmentItemAdjustmentList ?? []) {
      const it = rawItem as { SellerSKU?: unknown; OrderAdjustmentItemId?: unknown; QuantityShipped?: unknown; ItemChargeAdjustmentList?: unknown[] };
      const sku = str(it.SellerSKU);
      if (sku === '') continue;
      let amount = 0, currency: string | null = null;
      for (const rawCharge of it.ItemChargeAdjustmentList ?? []) {
        const c = rawCharge as { ChargeType?: unknown; ChargeAmount?: { CurrencyCode?: unknown; CurrencyAmount?: unknown } };
        if (str(c.ChargeType) !== 'Principal') continue;
        amount += Number(c.ChargeAmount?.CurrencyAmount ?? 0) || 0;
        currency = str(c.ChargeAmount?.CurrencyCode) || currency;
      }
      const qty = Number(it.QuantityShipped ?? 0);
      events.push({
        eventType: 'refund', orderId, sku, eventKey: str(it.OrderAdjustmentItemId) || (posted?.toISOString() ?? ''), fnSku: null, asin: null, eventDate: posted,
        quantity: Number.isFinite(qty) && qty > 0 ? qty : 1, amount: Math.round(Math.abs(amount) * 100) / 100, currency, detail: null,
      });
    }
  }
  const next = str(p.NextToken);
  return { events, nextToken: next === '' ? null : next };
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

  /** The totals per order and SKU for the orders refunded between `from` and `to` (first refund day). */
  async refundedOrders(personTokenId: string, from: Date, to: Date): Promise<OrderReturnTotals[]> {
    const tok = personTokenId.toLowerCase();
    const rows = await rawRows<Record<string, unknown>>(this.deps.db, sql`
      SELECT e.OrderId, e.SKU, MAX(e.FnSKU) AS FnSKU, MAX(e.ASIN) AS ASIN,
        SUM(CASE WHEN e.EventType = 'refund' THEN e.Quantity ELSE 0 END) AS Refunded,
        SUM(CASE WHEN e.EventType = 'refund' THEN COALESCE(e.Amount, 0) ELSE 0 END) AS RefundAmount,
        MAX(CASE WHEN e.EventType = 'refund' THEN e.Currency END) AS Currency,
        MIN(CASE WHEN e.EventType = 'refund' THEN e.EventDate END) AS FirstRefund,
        SUM(CASE WHEN e.EventType = 'return' THEN e.Quantity ELSE 0 END) AS Returned,
        SUM(CASE WHEN e.EventType = 'reimbursement' THEN e.Quantity ELSE 0 END) AS Reimbursed
      FROM ReturnEvents e
      WHERE e.PersonTokenId = ${tok} AND (e.OrderId, e.SKU) IN (
        SELECT r.OrderId, r.SKU FROM ReturnEvents r WHERE r.PersonTokenId = ${tok} AND r.EventType = 'refund' GROUP BY r.OrderId, r.SKU
        HAVING MIN(r.EventDate) >= ${from} AND MIN(r.EventDate) < ${to})
      GROUP BY e.OrderId, e.SKU
      ORDER BY e.OrderId, e.SKU`);
    return rows.map((r) => ({
      orderId: String(r.OrderId), sku: String(r.SKU), fnSku: r.FnSKU === null ? null : String(r.FnSKU), asin: r.ASIN === null ? null : String(r.ASIN),
      refunded: dbNum(r.Refunded), refundAmount: dbNum(r.RefundAmount), currency: r.Currency === null ? null : String(r.Currency),
      firstRefund: r.FirstRefund === null ? null : dbDate(r.FirstRefund), returned: dbNum(r.Returned), reimbursed: dbNum(r.Reimbursed),
    }));
  }
}
