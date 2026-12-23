import { sql } from 'drizzle-orm';
import { newGuid } from '../common/guid.js';
import { listAt, splitString } from '../common/dotnetString.js';
import type { PersonTokens } from '../db/schema/entities.js';
import { dbDate, dbNum, rawRows, type RepoDeps } from './support.js';
import { splitLines } from './importSupport.js';

/** One line of a removal / disposal order (GET_FBA_FULFILLMENT_REMOVAL_ORDER_DETAIL_DATA): one order, FNSKU and disposition. */
export interface RemovalOrderLine {
  orderId: string;
  orderType: string;
  orderStatus: string;
  requestDate: Date | null;
  lastUpdatedDate: Date | null;
  sku: string;
  fnSku: string;
  disposition: string;
  requested: number;
  cancelled: number;
  disposed: number;
  shipped: number;
  inProcess: number;
  removalFee: number | null;
  currency: string;
}

const DAY_MS = 86_400_000;
/** a ledger disposal this many days after the order's last update still belongs to the order (Amazon books it a little later) */
export const DISPOSAL_MATCH_DAYS = 30;

const int = (s: string): number => {
  const n = Number.parseInt(s.trim(), 10);
  return Number.isFinite(n) ? n : 0;
};
const num = (s: string): number | null => {
  const n = Number.parseFloat(s.trim());
  return Number.isFinite(n) ? n : null;
};
const date = (s: string): Date | null => {
  const t = s.trim();
  if (t === '') return null;
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** Reads the report's lines (tab separated, header first). */
export function parseRemovalOrders(text: string): RemovalOrderLine[] {
  const lines = splitLines(text);
  const h = splitString(listAt(lines, 0), '\t', true).map((x) => x.trim().toLowerCase());
  const ix = (name: string) => h.indexOf(name);
  const c = {
    request: ix('request-date'), order: ix('order-id'), type: ix('order-type'), status: ix('order-status'), updated: ix('last-updated-date'), sku: ix('sku'),
    fnsku: ix('fnsku'), disp: ix('disposition'), req: ix('requested-quantity'), canc: ix('cancelled-quantity'), dispd: ix('disposed-quantity'),
    ship: ix('shipped-quantity'), proc: ix('in-process-quantity'), fee: ix('removal-fee'), cur: ix('currency'),
  };
  const out: RemovalOrderLine[] = [];
  for (let i = 1; i < lines.length; i++) {
    if (lines[i]!.trim() === '') continue;
    const t = splitString(lines[i]!, '\t');
    const at = (k: number) => (k >= 0 ? listAt(t, k) : '');
    const orderId = at(c.order).trim(), fnSku = at(c.fnsku).trim();
    if (orderId === '' || fnSku === '') continue;
    out.push({
      orderId, orderType: at(c.type).trim(), orderStatus: at(c.status).trim(), requestDate: date(at(c.request)), lastUpdatedDate: date(at(c.updated)),
      sku: at(c.sku).trim(), fnSku, disposition: at(c.disp).trim(), requested: int(at(c.req)), cancelled: int(at(c.canc)), disposed: int(at(c.dispd)),
      shipped: int(at(c.ship)), inProcess: int(at(c.proc)), removalFee: num(at(c.fee)), currency: at(c.cur).trim(),
    });
  }
  return out;
}

/** The seller's removal / disposal orders (table RemovalOrders, migration 018). */
export class RemovalOrdersRepository {
  private readonly now: () => Date;
  constructor(private readonly deps: RepoDeps) { this.now = deps.now ?? (() => new Date()); }

  /** Stores the report: each order line is inserted or updated (the latest report wins). Returns how many lines were read. */
  async storeTabbedData(text: string, token: PersonTokens): Promise<number> {
    const rows = parseRemovalOrders(text);
    const now = this.now();
    for (let i = 0; i < rows.length; i += 200) {
      const part = rows.slice(i, i + 200);
      await this.deps.db.execute(sql`
        INSERT INTO RemovalOrders (Id, PersonId, PersonTokenId, Region, OrderId, OrderType, OrderStatus, RequestDate, LastUpdatedDate, SKU, FnSKU, Disposition,
          RequestedQuantity, CancelledQuantity, DisposedQuantity, ShippedQuantity, InProcessQuantity, RemovalFee, Currency, ModifiedOn)
        VALUES ${sql.join(part.map((r) => sql`(${newGuid()}, ${token.personId.toLowerCase()}, ${token.id.toLowerCase()}, ${token.region}, ${r.orderId}, ${r.orderType},
          ${r.orderStatus}, ${r.requestDate}, ${r.lastUpdatedDate}, ${r.sku}, ${r.fnSku}, ${r.disposition}, ${r.requested}, ${r.cancelled}, ${r.disposed},
          ${r.shipped}, ${r.inProcess}, ${r.removalFee}, ${r.currency}, ${now})`), sql`, `)}
        ON DUPLICATE KEY UPDATE OrderType = VALUES(OrderType), OrderStatus = VALUES(OrderStatus), RequestDate = VALUES(RequestDate),
          LastUpdatedDate = VALUES(LastUpdatedDate), SKU = VALUES(SKU), RequestedQuantity = VALUES(RequestedQuantity),
          CancelledQuantity = VALUES(CancelledQuantity), DisposedQuantity = VALUES(DisposedQuantity), ShippedQuantity = VALUES(ShippedQuantity),
          InProcessQuantity = VALUES(InProcessQuantity), RemovalFee = VALUES(RemovalFee), Currency = VALUES(Currency), ModifiedOn = VALUES(ModifiedOn)`);
    }
    return rows.length;
  }

  async forToken(personTokenId: string): Promise<RemovalOrderLine[]> {
    const rows = await rawRows<Record<string, unknown>>(this.deps.db, sql`
      SELECT * FROM RemovalOrders WHERE PersonTokenId = ${personTokenId.toLowerCase()} ORDER BY RequestDate, OrderId, FnSKU`);
    const d = (v: unknown) => (v === null || v === undefined ? null : dbDate(v));
    return rows.map((r) => ({
      orderId: String(r.OrderId), orderType: String(r.OrderType ?? ''), orderStatus: String(r.OrderStatus ?? ''), requestDate: d(r.RequestDate),
      lastUpdatedDate: d(r.LastUpdatedDate), sku: String(r.SKU ?? ''), fnSku: String(r.FnSKU), disposition: String(r.Disposition), requested: dbNum(r.RequestedQuantity),
      cancelled: dbNum(r.CancelledQuantity), disposed: dbNum(r.DisposedQuantity), shipped: dbNum(r.ShippedQuantity), inProcess: dbNum(r.InProcessQuantity),
      removalFee: r.RemovalFee === null ? null : dbNum(r.RemovalFee), currency: String(r.Currency ?? ''),
    }));
  }

  /**
   * Whether a ledger disposal (FNSKU, Reference ID, date) belongs to one of the seller's own orders: the Reference ID is an order id, or a
   * disposal order for the same FNSKU was requested on or before that day and last updated at most DISPOSAL_MATCH_DAYS before it.
   */
  async sellerOrderMatcher(personTokenId: string): Promise<(fnSku: string, referenceId: string | null, day: Date | null) => boolean> {
    const orders = await this.forToken(personTokenId);
    const ids = new Set(orders.map((o) => o.orderId));
    const disposals = new Map<string, RemovalOrderLine[]>();
    for (const o of orders) {
      if (o.orderType.toLowerCase() !== 'disposal') continue;
      const list = disposals.get(o.fnSku) ?? disposals.set(o.fnSku, []).get(o.fnSku)!;
      list.push(o);
    }
    return (fnSku, referenceId, day) => {
      if (referenceId && ids.has(referenceId.trim())) return true;
      if (!day) return false;
      const t = day.getTime();
      return (disposals.get(fnSku) ?? []).some((o) => {
        const from = o.requestDate?.getTime() ?? Number.NEGATIVE_INFINITY;
        const until = (o.lastUpdatedDate ?? o.requestDate)?.getTime();
        return t >= from - DAY_MS && (until === undefined || t <= until + DISPOSAL_MATCH_DAYS * DAY_MS);
      });
    };
  }
}
