/**
 * Moving Refunzo's existing customers to eStore Factory (SellerQI's one-time script scripts/migrations/linkRefunzoAccounts.js).
 *
 *   POST /internal/v1/accounts/export       scope accounts:export  { afterId?, limit? }   active customers, paged by Id
 *   POST /internal/v1/accounts/link         scope accounts:write   { appUserRef, email, sfUserId }   sets SfUserId + SfLinkedAt only
 *   POST /internal/v1/accounts/connections  scope accounts:export  { appUserRef, sfUserId }   the linked person's Seller Central tokens
 *
 * The export carries the argon2id password hash (never the old AES blob), so the customer keeps their password on eStore Factory. A person who
 * still has only the old AES password gets a hash made in memory for the export; Refunzo's own row is not changed.
 * Refresh tokens are never logged. A token made with Refunzo's own client is SellerQI's "new" set (Refunzo's client IS that set);
 * one made with SellerQI's original client is "old".
 */
import { z } from 'zod';
import { toLowerNet } from '../common/titleCase.js';
import { HttpError } from '../http/httpError.js';
import type { Repositories } from '../repositories/index.js';

type MoveRepos = Pick<Repositories, 'persons' | 'personTokens' | 'amazonRegions'>;

const parse = <T>(schema: z.ZodType<T>, body: unknown): T => {
  const r = schema.safeParse(body);
  if (!r.success) throw new HttpError(400, `Invalid request: ${r.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`);
  return r.data;
};

const ARGON2ID = /^\$argon2id\$/;

const exportSchema = z.object({ afterId: z.string().trim().max(36).optional().default(''), limit: z.number().int().min(1).max(100).optional().default(100) });

export async function exportAccounts(repos: MoveRepos, body: unknown) {
  const { afterId, limit } = parse(exportSchema, body);
  const people = await repos.persons.listForMove(afterId, limit);
  const accounts = [];
  for (const p of people) {
    const hash = await repos.persons.passwordHashForExport(p);
    accounts.push({
      id: p.id, email: p.email, name: p.name, countryCode: p.countryCode ?? '', mobile: p.mobileNumber ?? '', sfUserId: p.sfUserId,
      passwordHash: hash && ARGON2ID.test(hash) ? hash : null,
    });
  }
  return {
    accounts,
    nextAfterId: people.length === limit ? people[people.length - 1]!.id : null,
  };
}

const linkSchema = z.object({ appUserRef: z.string().trim().min(1).max(36), email: z.string().trim().min(3).max(200), sfUserId: z.string().trim().min(1).max(36) });

/** Links only: no tokens, no billing state. Running it again for the same pair is harmless. */
export async function linkAccount(repos: MoveRepos, body: unknown) {
  const b = parse(linkSchema, body);
  const person = await repos.persons.getPersonById(b.appUserRef);
  if (!person || person.isActive !== true) throw new HttpError(404, 'Unknown person.');
  if (toLowerNet(person.email) !== toLowerNet(b.email)) throw new HttpError(409, 'The e-mail does not match this Refunzo account.');
  const wanted = b.sfUserId.toLowerCase();
  if (person.sfUserId && person.sfUserId.toLowerCase() !== wanted) throw new HttpError(409, 'This Refunzo account is linked to another eStore Factory person.');
  const holder = await repos.persons.getBySfUserId(wanted);
  if (holder && holder.id.toLowerCase() !== person.id.toLowerCase()) throw new HttpError(409, 'This eStore Factory person is linked to another Refunzo account.');
  if (!person.sfUserId || !person.sfLinkedAt) await repos.persons.linkSfUser(person, wanted);
  return { appUserRef: person.id, linked: true };
}

const connectionsSchema = z.object({ appUserRef: z.string().trim().min(1).max(36), sfUserId: z.string().trim().min(1).max(36) });

export async function exportConnections(repos: MoveRepos, body: unknown) {
  const b = parse(connectionsSchema, body);
  const person = await repos.persons.getPersonById(b.appUserRef);
  if (!person || (person.sfUserId ?? '').toLowerCase() !== b.sfUserId.toLowerCase()) throw new HttpError(404, 'No Refunzo account is linked to this person.');
  const regions = await repos.amazonRegions.getAllRegions();
  const tokens = (await repos.personTokens.getTokensForPerson(person.id))
    .filter((t) => !t.isInError && t.refreshToken)
    .sort((a, b2) => (a.createdOn?.getTime() ?? 0) - (b2.createdOn?.getTime() ?? 0));
  const spApi: Record<string, unknown>[] = [];
  const unknownRegions: string[] = [];
  for (const t of tokens) {
    const region = regions.find((r) => r.region === t.region);
    if (!region?.marketPlaceId) { unknownRegions.push(t.region); continue; }
    spApi.push({
      marketplaceId: region.marketPlaceId, sellingPartnerId: t.sellerPartnerId, sellerName: t.sellerName ?? null, refreshToken: t.refreshToken,
      credentials: t.credentialSet === 'sellerqi-old' ? 'old' : 'new', isPrimary: spApi.length === 0, needsReconnect: false,
    });
  }
  return { spApi, ads: [], unknownRegions };
}
