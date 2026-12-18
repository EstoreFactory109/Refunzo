/**
 * Whether a person's first Amazon fetch is in (POST /internal/v1/accounts/data-status, scope accounts:read). eStore Factory keeps the
 * services page's "Open tool" locked until it is, so nobody lands on empty pages. Same answer as BidBison's:
 * { state: 'loading' | 'ready' | 'delayed', done, total }.
 *
 * A seller connection's first fetch is the earliest run with tasks for its token (FetchTasks: the new-client poll starts it the day the
 * token arrives). Ready = every active token has that run and none of its tasks is still open (pending / queued / running); done,
 * failed and skipped all count as finished, as in the fetch engine. Not ready after 48 hours = 'delayed' (still locked; eStore Factory
 * says it is taking longer).
 *
 * `amazon` says whether Refunzo can still reach the person's Amazon data: 'ok' = at least one connection works, 'reconnect' = every
 * connection is switched off, failed to renew (IsInError) or refused by Amazon (SellerAccess no_access), 'none' = no connection yet.
 * eStore Factory then asks the person to connect Amazon again; the new connection reaches Refunzo through POST /accounts.
 */
import type { EsfStore } from './store.js';
import { z } from 'zod';
import { nowNaive } from '../common/dates.js';
import { HttpError } from '../http/httpError.js';
import type { Repositories } from '../repositories/index.js';

export type DataState = 'loading' | 'ready' | 'delayed';
export type AmazonHealth = 'ok' | 'reconnect' | 'none';
export interface DataStatus { state: DataState; done: number; total: number; amazon?: AmazonHealth; dataThrough?: Record<string, string> }

export const DELAYED_AFTER_MS = 48 * 3600_000;

export interface TokenRun {
  /** When the token was stored (naive, the app's clock); null = unknown. */
  createdOn: Date | null;
  /** Its first run's task counts; null = no task yet. */
  run: { total: number; open: number; done: number } | null;
}

/** Pure: the state from each active token's first run. `personCreatedOn` is used when the person has no token yet. */
export function dataStateOf(tokens: TokenRun[], now: Date, personCreatedOn: Date | null = null): DataStatus {
  const old = (d: Date | null) => d !== null && now.getTime() - d.getTime() > DELAYED_AFTER_MS;
  if (tokens.length === 0) return { state: old(personCreatedOn) ? 'delayed' : 'loading', done: 0, total: 0 };
  let done = 0;
  let total = 0;
  let ready = true;
  let late = false;
  for (const t of tokens) {
    if (t.run) { done += t.run.done; total += t.run.total; }
    const finished = t.run !== null && t.run.total > 0 && t.run.open === 0;
    if (!finished) { ready = false; if (old(t.createdOn)) late = true; }
  }
  return { state: ready ? 'ready' : late ? 'delayed' : 'loading', done, total };
}

/** Pure: whether any of the person's connections still works (see the header). */
export function amazonHealthOf(tokens: { isActive: boolean | null; isInError: boolean | null; noAccess: boolean }[]): AmazonHealth {
  if (tokens.length === 0) return 'none';
  return tokens.some((t) => t.isActive === true && t.isInError !== true && !t.noAccess) ? 'ok' : 'reconnect';
}

const bodySchema = z.object({ sfUserId: z.string().trim().min(1).max(64) });

export async function dataStatus(repos: Pick<Repositories, 'persons' | 'personTokens' | 'fetch'>, body: unknown, now: () => Date = nowNaive, store?: Pick<EsfStore, 'dataThrough'>): Promise<DataStatus> {
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) throw new HttpError(400, 'Invalid request: sfUserId is required.');
  const person = await repos.persons.getBySfUserId(parsed.data.sfUserId);
  if (!person) throw new HttpError(404, 'Unknown person.');
  const tokens = await repos.personTokens.getTokensForPerson(person.id);
  const runs: TokenRun[] = [];
  for (const t of tokens) runs.push({ createdOn: t.createdOn ?? null, run: await repos.fetch.firstRunOfToken(t.id) });
  const noAccess = new Set((await repos.fetch.noAccessSellers()).map((s) => s.personTokenId.toLowerCase()));
  const amazon = amazonHealthOf(tokens.map((t) => ({ isActive: t.isActive, isInError: t.isInError, noAccess: noAccess.has(t.id.toLowerCase()) })));
  // central fetch: the shared "data up to" day per marketplace, when eStore Factory has sent one
  const through = store ? await store.dataThrough(person.id).catch(() => ({})) : {};
  return { ...dataStateOf(runs, now(), person.createdOn ?? null), amazon, ...(Object.keys(through).length ? { dataThrough: through } : {}) };
}
