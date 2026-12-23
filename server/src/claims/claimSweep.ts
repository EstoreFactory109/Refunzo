import type { Db } from '../db/connection.js';
import type { RepoDeps } from '../repositories/support.js';
import { tableMeta } from '../db/schema/meta.js';
import type { ClaimKind } from '../repositories/claimDates.js';
import { sweepSql } from './claimRules.js';

/** The claim table of each kind. */
export const CLAIM_TABLES: Record<ClaimKind, string> = {
  shipments: tableMeta.backendShipments.table,
  lost: tableMeta.backendLostInventory.table,
  damaged: tableMeta.backendDamagedInventory.table,
  disposed: tableMeta.backendDisposedInventory.table,
  missing: tableMeta.backendMissingInventory.table,
  underpaid: tableMeta.backendUnderpaid.table,
  fee: tableMeta.backendFees.table,
};

/**
 * Stamps the window and status of every active claim of one seller connection (the daily stage `claimStatus`, after its imports).
 * Returns the rows touched per kind.
 */
export async function sweepClaims(db: Db, personTokenId: string, today: Date): Promise<Record<ClaimKind, number>> {
  const out = {} as Record<ClaimKind, number>;
  for (const kind of Object.keys(CLAIM_TABLES) as ClaimKind[]) {
    const res = (await db.execute(sweepSql(kind, CLAIM_TABLES[kind], personTokenId, today))) as unknown as [{ affectedRows?: number }];
    out[kind] = res?.[0]?.affectedRows ?? 0;
  }
  return out;
}

/** The claim tables as a whole (Repositories.claims). */
export class ClaimsRepository {
  constructor(private readonly deps: RepoDeps) {}
  sweep(personTokenId: string, today: Date): Promise<Record<ClaimKind, number>> {
    return sweepClaims(this.deps.db as Db, personTokenId, today);
  }
}
