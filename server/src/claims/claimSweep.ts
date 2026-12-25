import type { Db } from '../db/connection.js';
import type { RepoDeps } from '../repositories/support.js';
import { tableMeta } from '../db/schema/meta.js';
import type { ClaimKind } from '../repositories/claimDates.js';
import { sql, type SQL } from 'drizzle-orm';
import { observeWrite } from '../cache/writeObserver.js';
import { sweepSql } from './claimRules.js';
import { applyRemeasureHolds } from './remeasure.js';

/** The claim table of each kind. */
export const CLAIM_TABLES: Record<ClaimKind, string> = {
  shipments: tableMeta.backendShipments.table,
  lost: tableMeta.backendLostInventory.table,
  damaged: tableMeta.backendDamagedInventory.table,
  disposed: tableMeta.backendDisposedInventory.table,
  missing: tableMeta.backendMissingInventory.table,
  underpaid: tableMeta.backendUnderpaid.table,
  fee: tableMeta.backendFees.table,
  other: tableMeta.backendOtherClaims.table,
};

/**
 * A lost claim is a balance per product (ledger summary), so it has no day of its own: it takes the day of the latest misplaced event
 * (ledger detail M / 5, the Missing table) of the same product. Without one it stays undated (open).
 */
export function lostEventDateSql(personTokenId: string): SQL {
  return sql`UPDATE BackendLostInventory l SET l.EventDate = (
      SELECT MAX(m.DateAndTime) FROM BackendMissingInventory m
      WHERE m.PersonTokenId = l.PersonTokenId AND m.FnSKU = l.FnSKU AND m.ASIN = l.ASIN AND m.IsActive = 1)
    WHERE l.PersonTokenId = ${personTokenId.toLowerCase()} AND l.IsActive = 1`;
}

/**
 * Stamps the window and status of every active claim of one seller connection (the daily stage `claimStatus`, after its imports).
 * Each write tells the list cache (observeWrite), as CommonRepository writes do. Returns the rows touched per kind.
 */
export async function sweepClaims(db: Db, personTokenId: string, today: Date, personId?: string): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  const who = [{ personId: personId ?? '' }];
  const run = (table: string, q: SQL) => observeWrite(table, who, async () => {
    const res = (await db.execute(q)) as unknown as [{ affectedRows?: number }];
    return res?.[0]?.affectedRows ?? 0;
  });
  await run(CLAIM_TABLES.lost, lostEventDateSql(personTokenId));
  for (const kind of Object.keys(CLAIM_TABLES) as (keyof typeof CLAIM_TABLES)[]) {
    out[kind] = await run(CLAIM_TABLES[kind], sweepSql(kind, CLAIM_TABLES[kind], personTokenId, today));
  }
  // Amazon's remeasurement limit: fee and storage claims of a SKU with two cases in 60 days wait (claims/remeasure.ts)
  out['remeasureHeld'] = await observeWrite(CLAIM_TABLES.fee, who, () => observeWrite(CLAIM_TABLES.other, who, () => applyRemeasureHolds(db, personTokenId, today)));
  return out;
}

/** The claim tables as a whole (Repositories.claims). */
export class ClaimsRepository {
  constructor(private readonly deps: RepoDeps) {}
  sweep(personTokenId: string, today: Date, personId?: string): Promise<Record<string, number>> {
    return sweepClaims(this.deps.db as Db, personTokenId, today, personId);
  }
}
