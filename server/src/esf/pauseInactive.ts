/**
 * One-time cleanup of existing accounts (Dec 2026): Refunzo keeps the daily fetch only for people who use it. Decided once, from
 * today's data: a person with a working connection keeps it when Refunzo fetched them successfully in the last 2 days (a 'done'
 * FetchTasks row), when eStore Factory serves them (EsfServedAt) or when they are data-only. Everyone else with a working connection
 * gets FetchPausedAt: no daily fetch, no weekly summary, no error-token retry, until they reconnect Amazon (Refunzo's own connect or
 * eStore Factory pushing their connection) or eStore Factory starts serving them. Nothing is deleted. New people are never paused.
 * Dry run unless apply is set; the conditions are checked again in the UPDATE itself.
 */
import { sql } from 'drizzle-orm';
import { addDays, toMySqlDateTime } from '../common/dates.js';
import type { Db } from '../db/connection.js';
import { rawRows } from '../repositories/support.js';

export const ACTIVE_DAYS = 2;

export interface PauseRow { id: string; name: string; fetchedOk: number | string; served: number | string; dataOnly: number | string }
export interface PausePlan { withConnection: number; keptFetched: number; keptServed: number; keptDataOnly: number; pause: string[] }

/** Pure: who keeps the daily fetch and who is paused. */
export function planPause(rows: PauseRow[]): PausePlan {
  const plan: PausePlan = { withConnection: rows.length, keptFetched: 0, keptServed: 0, keptDataOnly: 0, pause: [] };
  for (const r of rows) {
    if (Number(r.dataOnly) === 1) plan.keptDataOnly++;
    else if (Number(r.served) === 1) plan.keptServed++;
    else if (Number(r.fetchedOk) === 1) plan.keptFetched++;
    else plan.pause.push(r.id);
  }
  return plan;
}

export async function pauseInactive(db: Db, opts: { apply: boolean; today: Date; now: Date }): Promise<PausePlan & { paused: number }> {
  const since = toMySqlDateTime(addDays(opts.today, -ACTIVE_DAYS)).slice(0, 10);
  // people not paused yet with at least one working connection (the ones the daily plan would fetch)
  const rows = await rawRows<PauseRow>(db, sql`
    SELECT p.Id AS id, p.Name AS name,
           EXISTS (SELECT 1 FROM PersonTokens t JOIN FetchTasks f ON UPPER(f.PersonTokenId) = UPPER(t.Id)
                    WHERE t.PersonId = p.Id AND f.Status = 'done' AND f.RunDate >= ${since}) AS fetchedOk,
           (p.EsfServedAt IS NOT NULL) AS served,
           (p.DataOnly = 1) AS dataOnly
      FROM Persons p
     WHERE p.FetchPausedAt IS NULL
       AND EXISTS (SELECT 1 FROM PersonTokens t WHERE t.PersonId = p.Id AND t.IsActive = 1 AND t.IsInError = 0)`);
  const plan = planPause(rows);
  let paused = 0;
  if (opts.apply) {
    const at = toMySqlDateTime(opts.now);
    for (let i = 0; i < plan.pause.length; i += 200) {
      const ids = plan.pause.slice(i, i + 200);
      const res = (await db.execute(sql`
        UPDATE Persons SET FetchPausedAt = ${at}
         WHERE Id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})
           AND FetchPausedAt IS NULL AND DataOnly = 0 AND EsfServedAt IS NULL`)) as unknown;
      paused += ((Array.isArray(res) ? res[0] : res) as { affectedRows?: number }).affectedRows ?? 0;
    }
  }
  return { ...plan, paused };
}
