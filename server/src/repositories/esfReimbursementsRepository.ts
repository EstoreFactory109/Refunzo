import { sql, type SQL } from 'drizzle-orm';
import { dbNum, rawRows, type RepoDeps } from './support.js';

/**
 * SellerQI reads Refunzo's own findings for its reimbursement pages (esf/reimbursements.ts): per claim kind, the expected amount per day
 * and the claims themselves, for one person and one marketplace (Region code, e.g. USA). Read only.
 *
 * The window is the customer dashboard's: a claim counts on the day Refunzo created it (CreatedOn), and the money is
 * SUM(ExpectedAmount) of the active rows, any case status (reportsRepository.getDashboardViewModel). The claims listed are the ones
 * with something to claim (ExpectedAmount > 0).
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
   * Per created day (YYYY-MM-DD) inside the window: [SUM(ExpectedAmount) of every row (the customer dashboard's figure, negatives
   * included), claims with ExpectedAmount > 0, SUM of those claims]; days without rows are absent.
   */
  days: Record<string, [number, number, number]>;
  /** The listed claims, newest first, at most `maxItems`. */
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
    const base = sql`PersonId = ${personId.toLowerCase()} AND IsActive = 1 AND Region = ${region}`;
    const window = (start: string) => sql`CreatedOn >= ${`${start} 00:00:00.000`} AND CreatedOn <= ${`${to} 23:59:59.999`}`;
    const [days, items] = await Promise.all([
      rawRows<{ d: unknown; v: unknown; n: unknown; p: unknown }>(this.deps.db, sql`
        SELECT DATE_FORMAT(CreatedOn, '%Y-%m-%d') AS d, SUM(ExpectedAmount) AS v, SUM(ExpectedAmount > 0) AS n,
               COALESCE(SUM(CASE WHEN ExpectedAmount > 0 THEN ExpectedAmount END), 0) AS p
        FROM ${table} WHERE ${base} AND ${window(from)} AND ExpectedAmount IS NOT NULL
        GROUP BY DATE_FORMAT(CreatedOn, '%Y-%m-%d')`),
      maxItems > 0
        ? rawRows<Record<string, unknown>>(this.deps.db, sql`
            SELECT Id, DATE_FORMAT(CreatedOn, '%Y-%m-%d') AS CreatedDay, ExpectedAmount, ReimbursedAmount, CaseId, CaseStatus, ${sql.raw(COLUMNS[kind])}
            FROM ${table} WHERE ${base} AND ${window(itemsFrom)} AND ExpectedAmount > 0
            ORDER BY CreatedOn DESC, ExpectedAmount DESC, Id
            LIMIT ${maxItems + 1}`)
        : Promise.resolve([]),
    ]);
    const byDay: Record<string, [number, number, number]> = {};
    for (const r of days) if (r.d) byDay[String(r.d)] = [dbNum(r.v), dbNum(r.n), dbNum(r.p)];
    return { days: byDay, items: items.slice(0, maxItems), truncated: items.length > maxItems };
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
