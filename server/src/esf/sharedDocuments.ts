/**
 * Reports eStore Factory (SellerQI) already fetched from Amazon and shares with Refunzo, so the seller's one Amazon allowance is not spent twice.
 * POST /internal/v1/data/documents (scope data:write) leaves the file's address here; the connection's next fetch run downloads it
 * (stage `sharedOrders`, workers/stages.ts) and, by ESF_SHARED_ORDERS, compares it with what Refunzo fetched itself or saves it instead.
 *
 * SellerQI asks Amazon for the marketplace's own days, Refunzo stores UTC days (SalesDaily): only the UTC days that lie wholly inside the
 * file's window are compared or saved; the edges are left to the neighbouring files (or Refunzo's own fetch).
 */
import { z } from 'zod';
import { HttpError } from '../http/httpError.js';
import type { Repositories } from '../repositories/index.js';
import type { SharedDocument, SharedDocumentStore } from './store.js';

export type SharedOrdersMode = 'own' | 'compare' | 'shared';

export interface SharedDocumentDeps {
  repos: Repositories;
  shared: SharedDocumentStore;
  mode: SharedOrdersMode;
  /** ESF_SHARED_FEES; unset = own */
  feesMode?: SharedOrdersMode;
  log: (message: string) => void;
}

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'not a uuid');
const iso = z.string().refine((s) => !Number.isNaN(Date.parse(s)), 'not a date');

const documentSchema = z.object({
  sfUserId: uuid,
  type: z.string(),
  marketplaceId: z.string().min(1).max(20),
  from: iso,
  to: iso,
  rows: z.number().int().nonnegative(),
  documentId: z.string().regex(/^[0-9a-f]{24}$/i, 'not a document id'),
  path: z.string().regex(/^\/internal\/v1\/data\/documents\/[0-9a-f]{24}$/i, 'not a document path'),
  token: z.string().min(20).max(4000),
  expiresAt: iso,
  gzip: z.boolean().default(true),
});

/** -> { stored, reason? }: a file Refunzo does not use is answered, not refused (the sender then forgets it). */
export async function receiveSharedDocument(d: SharedDocumentDeps, body: unknown): Promise<{ stored: boolean; reason?: string; connections?: number }> {
  const parsed = documentSchema.safeParse(body);
  if (!parsed.success) throw new HttpError(400, parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  const m = parsed.data;
  if (m.type !== 'orders' && m.type !== 'fees') return { stored: false, reason: `type ${m.type} is not used` };
  const type: 'orders' | 'fees' = m.type;
  if (type === 'orders' && d.mode === 'own') return { stored: false, reason: 'ESF_SHARED_ORDERS is own' };
  if (type === 'fees' && (d.feesMode ?? 'own') === 'own') return { stored: false, reason: 'ESF_SHARED_FEES is own' };
  if (Date.parse(m.expiresAt) <= Date.now()) return { stored: false, reason: 'expired' };
  const person = await d.repos.persons.getBySfUserId(m.sfUserId);
  if (!person) return { stored: false, reason: 'no person linked to this eStore Factory user' };
  const region = (await d.repos.amazonRegions.getAllRegions()).find((r) => r.marketPlaceId === m.marketplaceId);
  if (!region) return { stored: false, reason: `no Refunzo region for marketplace ${m.marketplaceId}` };
  const tokens = (await d.repos.personTokens.getTokensForPerson(person.id)).filter((t) => t.region === region.region);
  if (tokens.length === 0) return { stored: false, reason: `no connection for ${region.region}` };
  // one file is one seller's report; two sellers in the same marketplace cannot be told apart from the message
  if (new Set(tokens.map((t) => t.sellerPartnerId)).size > 1) return { stored: false, reason: `${tokens.length} sellers connected for ${region.region}` };
  const doc: SharedDocument = { documentId: m.documentId, type, marketplaceId: m.marketplaceId, from: m.from, to: m.to, rows: m.rows, path: m.path, token: m.token, expiresAt: m.expiresAt, gzip: m.gzip };
  for (const t of tokens) await d.shared.addShared(t.id, doc);
  d.log(`eStore Factory: shared ${type} file ${m.documentId} (${m.from} to ${m.to}, ${m.rows} rows) waiting for person ${person.id} ${region.region}`);
  return { stored: true, connections: tokens.length };
}

const DAY_MS = 86_400_000;

/** The UTC days that lie wholly inside [from, to] (ISO times). */
export function fullUtcDays(from: string, to: string): string[] {
  const start = Date.parse(from);
  const end = Date.parse(to);
  const out: string[] = [];
  for (let t = Math.ceil(start / DAY_MS) * DAY_MS; t + DAY_MS - 1 <= end; t += DAY_MS) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

export interface DayDifference { day: string; asin: string; shared: number; own: number }

/** Units per day and ASIN of the shared file against Refunzo's own, over `days`. */
export function compareDays(shared: Map<string, Map<string, number>>, own: Map<string, Map<string, number>>, days: string[]): { same: number; differ: DayDifference[] } {
  let same = 0;
  const differ: DayDifference[] = [];
  for (const day of days) {
    const a = shared.get(day) ?? new Map<string, number>();
    const b = own.get(day) ?? new Map<string, number>();
    let ok = true;
    for (const asin of new Set([...a.keys(), ...b.keys()])) {
      const s = a.get(asin) ?? 0;
      const o = b.get(asin) ?? 0;
      if (s !== o) { ok = false; differ.push({ day, asin, shared: s, own: o }); }
    }
    if (ok) same++;
  }
  return { same, differ };
}
