import { sql } from 'drizzle-orm';
import type { Db } from '../db/connection.js';
import { rawRows } from '../repositories/support.js';

/**
 * Amazon's remeasurement limit (spec F-1, weight and dimension fee policy GGL7U4JFSDXUTQAJ): a fee claim is not eligible while the product
 * was remeasured twice in the past 60 days. Amazon's API does not say how often a product was remeasured, so Refunzo counts its own cases:
 * a fee overcharge or storage fee claim with a case number saved (CaseLastSavedOn) stands for one remeasurement of that SKU.
 * Not seen: remeasurements the seller asked for outside Refunzo. Amazon's monthly limit is not published as a number and is not checked.
 */
export const REMEASURE_LIMIT = 2;
export const REMEASURE_DAYS = 60;

const DAY_MS = 86_400_000;
const dayOf = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
// Days go to and from MySQL as 'YYYY-MM-DD' text, so the driver's time zone cannot shift them (as claimRules does)
const ymd = (d: Date): string => dayOf(d).toISOString().slice(0, 10);

/**
 * The SKUs of one connection that hit the limit on `today`, each with the first day a new claim may be filed again: the day the
 * REMEASURE_LIMIT-th latest case of the last REMEASURE_DAYS days drops out of that window.
 */
export async function remeasureHolds(db: Db, personTokenId: string, today: Date): Promise<Map<string, Date>> {
  const tok = personTokenId.toLowerCase();
  const since = ymd(new Date(dayOf(today).getTime() - REMEASURE_DAYS * DAY_MS));
  const rows = await rawRows<Record<string, unknown>>(db, sql`
    SELECT SKU, DATE_FORMAT(CaseLastSavedOn, '%Y-%m-%d') AS D FROM BackendFees
      WHERE PersonTokenId = ${tok} AND IsActive = 1 AND COALESCE(CaseId, '') <> '' AND CaseLastSavedOn >= ${since}
    UNION ALL
    SELECT SKU, DATE_FORMAT(CaseLastSavedOn, '%Y-%m-%d') AS D FROM BackendOtherClaims
      WHERE PersonTokenId = ${tok} AND IsActive = 1 AND ClaimType = 'storage' AND COALESCE(CaseId, '') <> '' AND CaseLastSavedOn >= ${since}`);
  const bySku = new Map<string, Date[]>();
  for (const r of rows) {
    const sku = String(r.SKU ?? '');
    if (sku === '' || r.D === null || r.D === undefined) continue;
    const list = bySku.get(sku) ?? [];
    list.push(new Date(`${String(r.D)}T00:00:00Z`));
    bySku.set(sku, list);
  }
  const out = new Map<string, Date>();
  for (const [sku, dates] of bySku) {
    if (dates.length < REMEASURE_LIMIT) continue;
    const nth = dates.sort((a, b) => b.getTime() - a.getTime())[REMEASURE_LIMIT - 1]!;
    out.set(sku, new Date(dayOf(nth).getTime() + REMEASURE_DAYS * DAY_MS));
  }
  return out;
}

/**
 * Holds the fee overcharge and storage fee claims (no case yet) of the SKUs that hit the limit: ClaimableFrom moves to the hold day and the
 * status reads Not yet until then. Run after the daily sweep, which stamps the windows from the rules. Returns the rows held.
 */
export async function applyRemeasureHolds(db: Db, personTokenId: string, today: Date): Promise<number> {
  const holds = await remeasureHolds(db, personTokenId, today);
  const tok = personTokenId.toLowerCase();
  const t = dayOf(today);
  let n = 0;
  for (const [sku, until] of holds) {
    const status = t < until ? 'not_yet' : null;
    const u = ymd(until);
    for (const q of [
      sql`UPDATE BackendFees SET ClaimableFrom = GREATEST(COALESCE(DATE(ClaimableFrom), DATE(${u})), DATE(${u})), ClaimStatus = COALESCE(${status}, ClaimStatus)
          WHERE PersonTokenId = ${tok} AND IsActive = 1 AND SKU = ${sku} AND COALESCE(CaseId, '') = ''`,
      sql`UPDATE BackendOtherClaims SET ClaimableFrom = GREATEST(COALESCE(DATE(ClaimableFrom), DATE(${u})), DATE(${u})), ClaimStatus = COALESCE(${status}, ClaimStatus)
          WHERE PersonTokenId = ${tok} AND IsActive = 1 AND ClaimType = 'storage' AND SKU = ${sku} AND COALESCE(CaseId, '') = ''`,
    ]) {
      const res = (await db.execute(q)) as unknown as [{ affectedRows?: number }];
      n += res?.[0]?.affectedRows ?? 0;
    }
  }
  return n;
}
