import { eventDaySql } from './claimDates.js';
import { NOT_EXPIRED_SQL } from '../claims/claimRules.js';
import { sql, type SQL } from 'drizzle-orm';
import { dbNum, rawRows, type RepoDeps } from './support.js';

/**
 * SellerQI reads Refunzo's own findings for its reimbursement pages (esf/reimbursements.ts): per claim kind, the expected amount per day
 * and the claims themselves, for one person and one marketplace (Region code, e.g. USA). Read only.
 *
 * The window is the customer dashboard's: a claim counts on the day it happened (claimDates.ts; a claim with no day, an open balance,
 * counts in every window), and the money is SUM(ExpectedAmount) of the active rows, any case status (reportsRepository.getDashboardViewModel).
 * The claims listed are the ones with something to claim (ExpectedAmount > 0).
 */
export const REIMBURSEMENT_KINDS = ['shipments', 'lost', 'damaged', 'disposed', 'missing', 'underpaid', 'fee'] as const;
export type ReimbursementKind = (typeof REIMBURSEMENT_KINDS)[number];

const TABLE: Record<ReimbursementKind, string> = {
  shipments: 'BackendShipments',
  lost: 'BackendLostInventory',
  damaged: 'BackendDamagedInventory',
  disposed: 'BackendDisposedInventory',
  missing: 'BackendMissingInventory',
  underpaid: 'BackendUnderpaid',
  fee: 'BackendFees',
};

/** The columns listed per kind, besides the ones every kind has. Trusted constants. */
const COLUMNS: Record<ReimbursementKind, string> = {
  shipments: 'ShipmentId, ShipmentName, ShippedQuantity, LocatedQuantity, DiscrepancyQuantity, Currency',
  lost: 'SKU, FnSKU, ASIN, LostUnits, FoundUnits, ReimbursedUnits, DiscrepancyUnits, Currency',
  damaged: 'ASIN, FnSKU, DateAndTime, ReferenceId, ReasonCode, Disposition, DiscrepancyUnits, Currency',
  disposed: 'ASIN, FnSKU, DateAndTime, ReferenceId, ReasonCode, Disposition, DiscrepancyUnits, Currency',
  missing: 'ASIN, FnSKU, DateAndTime, ReferenceId, ReasonCode, Disposition, DiscrepancyUnits, Currency',
  underpaid: 'SKU, FnSKU, ASIN, ReimbursedDate, ReimbursementId, ReasonCode, AmountPerUnitReimbursed, AmountPerUnitActual, ReimbursedUnits, Currency',
  fee: 'SKU, FnSKU, ASIN, Quantity, ChargedFee, ActualFee, DifferenceInFees',
};

export interface KindRead {
  /**
   * Per day the claim happened (YYYY-MM-DD, claimDates.ts) inside the window: [SUM(ExpectedAmount) of every row (the customer dashboard's
   * figure, negatives included), claims with ExpectedAmount > 0, SUM of those claims]; days without rows are absent.
   */
  days: Record<string, [number, number, number]>;
  /** The same three figures for the claims with no day (lost, fees, a shipment whose name has no date): open balances, in every window. */
  open: [number, number, number];
  /** The listed claims, highest value first, at most `maxItems`; `EventDay` is null for an open balance. */
  items: Record<string, unknown>[];
  /** More claims than `maxItems` in the item window. */
  truncated: boolean;
}

export interface PriceInfo { sku: string | null; salesPrice: number | null; fees: number | null; reimbursementPerUnit: number | null }

const t = (name: string): SQL => sql.raw(`\`${name}\``);

export class EsfReimbursementsRepository {
  constructor(private readonly deps: RepoDeps) {}

  /**
   * One kind for a person and marketplace. `from` / `to` bound the days (YYYY-MM-DD, inclusive), `itemsFrom` the days whose claims are
   * listed (the money per day always covers from..to).
   */
  async readKind(kind: ReimbursementKind, personId: string, region: string, from: string, to: string, itemsFrom: string, maxItems: number): Promise<KindRead> {
    const table = t(TABLE[kind]);
    // expired claims (claimRules.ts) can no longer be filed: SellerQI never sees them
    const base = sql`PersonId = ${personId.toLowerCase()} AND IsActive = 1 AND Region = ${region} AND ${NOT_EXPIRED_SQL}`;
    // the day the claim happened (claimDates.ts); a claim without one is an open balance and is always read
    const ev = eventDaySql(kind);
    const day = ev ? sql`DATE_FORMAT(${ev}, '%Y-%m-%d')` : sql`NULL`;
    const counts = (start: string) => (ev ? sql`((${ev}) IS NULL OR ((${ev}) >= ${start} AND (${ev}) <= ${to}))` : sql`1 = 1`);
    const [days, items] = await Promise.all([
      rawRows<{ d: unknown; v: unknown; n: unknown; p: unknown }>(this.deps.db, sql`
        SELECT ${day} AS d, SUM(ExpectedAmount) AS v, SUM(ExpectedAmount > 0) AS n,
               COALESCE(SUM(CASE WHEN ExpectedAmount > 0 THEN ExpectedAmount END), 0) AS p
        FROM ${table} WHERE ${base} AND ${counts(from)} AND ExpectedAmount IS NOT NULL
        GROUP BY d`),
      maxItems > 0
        ? rawRows<Record<string, unknown>>(this.deps.db, sql`
            SELECT Id, ${day} AS EventDay, ExpectedAmount, ReimbursedAmount, CaseId, CaseStatus, ${sql.raw(COLUMNS[kind])}
            FROM ${table} WHERE ${base} AND ${counts(itemsFrom)} AND ExpectedAmount > 0
            ORDER BY ExpectedAmount DESC, Id
            LIMIT ${maxItems + 1}`)
        : Promise.resolve([]),
    ]);
    const byDay: Record<string, [number, number, number]> = {};
    let open: [number, number, number] = [0, 0, 0];
    for (const r of days) {
      const figures: [number, number, number] = [dbNum(r.v), dbNum(r.n), dbNum(r.p)];
      if (r.d === null || r.d === undefined) open = figures;
      else byDay[String(r.d)] = figures;
    }
    return { days: byDay, open, items: items.slice(0, maxItems), truncated: items.length > maxItems };
  }

  /** Sales price, fees and per-unit reimbursement Refunzo used, by FnSKU (newest row of each), for the listed inventory claims. */
  async pricesByFnSku(personId: string, region: string, fnSkus: string[]): Promise<Map<string, PriceInfo>> {
    const wanted = [...new Set(fnSkus.filter((s) => s && s.trim()))];
    const out = new Map<string, PriceInfo>();
    if (wanted.length === 0) return out;
    for (let i = 0; i < wanted.length; i += 500) {
      const chunk = wanted.slice(i, i + 500);
      const rows = await rawRows<Record<string, unknown>>(this.deps.db, sql`
        SELECT FnSKU, SKU, SalesPrice, EstimatedFeesTotal, ReimbursementPerUnit
        FROM ${t('BackendShipmentItems')}
        WHERE PersonId = ${personId.toLowerCase()} AND IsActive = 1 AND Region = ${region} AND FnSKU IN (${sql.join(chunk.map((s) => sql`${s}`), sql`, `)})
        ORDER BY COALESCE(ModifiedOn, CreatedOn) DESC`);
      for (const r of rows) {
        const key = String(r.FnSKU);
        if (out.has(key)) continue; // newest first
        const num = (v: unknown) => (v === null || v === undefined ? null : dbNum(v));
        out.set(key, { sku: (r.SKU as string | null) ?? null, salesPrice: num(r.SalesPrice), fees: num(r.EstimatedFeesTotal), reimbursementPerUnit: num(r.ReimbursementPerUnit) });
      }
    }
    return out;
  }
}
