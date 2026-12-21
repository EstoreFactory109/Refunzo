/**
 * What eStore Factory pushes to Refunzo (POST /internal/v1/accounts and /billing-state, src/esf/internalRoutes.ts).
 * Both are safe to receive twice: eStore Factory delivers at least once and retries.
 */
import { z } from 'zod';
import type { Persons } from '../db/schema/entities.js';
import { HttpError } from '../http/httpError.js';
import type { Repositories } from '../repositories/index.js';
import type { EmailService } from '../services/emailService.js';
import { ESF_SYSTEM_ID } from './platform.js';
import type { EsfStore, SharedDocumentStore } from './store.js';
import type { SharedOrdersMode } from './sharedDocuments.js';
import { dataStatus } from './dataStatus.js';

export interface EsfAccountDeps {
  repos: Repositories;
  /** The app's clock (DateTime.Now in APP_TZ, naive): compared with stored dates. */
  clock?: () => Date;
  store: EsfStore;
  /** Starts the first data fetch for new connections now, instead of at the next 30-minute new-client poll. */
  kickNewClients: () => Promise<void>;
  email?: Pick<EmailService, 'sendAccountConfirmationEmailToClient' | 'sendInternalEmail' | 'sendInternalAdminEmail' | 'sendEmailAfterDataArrived'>;
  log: (message: string) => void;
  /** SellerQI's original SP-API client is set (SELLERQI_OLD_LWA_CLIENT_ID/SECRET): needed to store tokens pushed marked old. */
  sellerQiOldConfigured?: boolean;
  /** Reports eStore Factory shares (POST /data/documents, esf/sharedDocuments.ts); absent = not used. */
  shared?: SharedDocumentStore;
  sharedOrders?: SharedOrdersMode;
  sharedFees?: SharedOrdersMode;
}

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'not a uuid');

const provisionSchema = z.object({
  /** eStore Factory's central fetch: hold the person only to fetch their data; they are not a client (no e-mails, no commission). */
  dataOnly: z.boolean().optional(),
  user: z.object({
    sfUserId: uuid,
    email: z.string().trim().email().max(200),
    firstName: z.string().trim().max(100).default(''),
    lastName: z.string().trim().max(100).default(''),
    phone: z.string().trim().max(40).nullable().optional(),
  }),
  amazon: z.object({
    /** SellerQI's own first fetch for this person still runs: hold Refunzo's first fetch until /accounts/first-fetch-release. */
    waitForSellerQi: z.boolean().optional(),
    spApi: z.array(z.object({
      marketplaceId: z.string().trim().min(1).max(32),
      country: z.string().max(8).nullable().optional(),
      region: z.string().max(8).nullable().optional(),
      sellingPartnerId: z.string().trim().min(1).max(64),
      refreshToken: z.string().min(1).max(2000),
      sellerName: z.string().max(200).nullable().optional(),
      /** Which SellerQI client made the token: 'old' = SellerQI's original, 'new' = Refunzo's own (missing = old). */
      credentials: z.enum(['old', 'new']).default('old'),
    }).passthrough()).max(50).default([]),
  }).passthrough().default({ spApi: [] }),
}).passthrough();

const billingSchema = z.object({
  sfUserId: uuid,
  seq: z.number().int().nonnegative(),
  status: z.enum(['active', 'payment_failed']),
  unpaid: z.array(z.object({
    invoiceId: z.string().max(64), period: z.string().max(7), currency: z.string().max(3), amount: z.number(),
    hostedUrl: z.string().max(512).nullable(), lastError: z.string().max(255).nullable(),
  })).max(100).default([]),
}).passthrough();

const parse = <T>(schema: z.ZodType<T>, body: unknown): T => {
  const r = schema.safeParse(body);
  if (!r.success) throw new HttpError(400, `Invalid request: ${r.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`);
  return r.data;
};

/** The person eStore Factory means: linked by SfUserId, else the Refunzo account with the same e-mail (linked now), else a new one. */
async function personFor(d: EsfAccountDeps, user: z.infer<typeof provisionSchema>['user'], dataOnly: boolean): Promise<{ person: Persons; created: boolean; linked: boolean }> {
  const linked = await d.repos.persons.getBySfUserId(user.sfUserId);
  if (linked) return { person: linked, created: false, linked: false };
  const sameEmail = await d.repos.persons.getByEmail(user.email);
  if (sameEmail.length > 1) throw new HttpError(409, 'Several Refunzo accounts use this e-mail; link one by hand.');
  const existing = sameEmail[0];
  if (existing) {
    if (existing.sfUserId) throw new HttpError(409, 'This e-mail belongs to a Refunzo account linked to another eStore Factory person.');
    if (existing.isActive !== true) throw new HttpError(409, 'The Refunzo account with this e-mail is deactivated.');
    await d.repos.persons.linkSfUser(existing, user.sfUserId);
    d.log(`eStore Factory: linked Refunzo person ${existing.id} to ${user.sfUserId}`);
    return { person: existing, created: false, linked: true };
  }
  const name = `${user.firstName} ${user.lastName}`.trim() || user.email.split('@')[0]!;
  try {
    // only someone new can be data-only: an existing Refunzo customer linked by e-mail stays a client
    const person = await d.repos.persons.createFromEsf({ sfUserId: user.sfUserId, name, email: user.email, mobileNumber: user.phone ?? '', dataOnly });
    d.log(`eStore Factory: created Refunzo person ${person.id} for ${user.sfUserId}`);
    return { person, created: true, linked: false };
  } catch (error) {
    // the same person sent twice at once: the other request created them
    const again = await d.repos.persons.getBySfUserId(user.sfUserId);
    if (again) return { person: again, created: false, linked: false };
    throw error;
  }
}

/**
 * eStore Factory deleted the person: stop fetching their data. Only a data-only person (central fetch, never a Refunzo client) is
 * closed: their tokens and the person are switched off, nothing is deleted. A client keeps their Refunzo account (claims, commission).
 */
export async function closeAccount(d: EsfAccountDeps, body: unknown) {
  const { sfUserId } = parse(z.object({ sfUserId: uuid }), body);
  const person = await d.repos.persons.getBySfUserId(sfUserId);
  if (!person) return { closed: false, reason: 'unknown' };
  if (!person.dataOnly) return { closed: false, reason: 'client' };
  const tokens = await d.repos.personTokens.deactivateForPerson(person.id);
  if (person.isActive) await d.repos.persons.closeDataOnly(person);
  d.log(`eStore Factory: closed data-only person ${person.id} (${tokens} token(s) switched off)`);
  return { closed: true, tokens };
}

/**
 * eStore Factory starts or stops serving the person (their SellerQI user is Pro with a working Seller Central connection, so SellerQI
 * reads their refund data from Refunzo). Served lifts the one-time cleanup's pause; not served only removes the mark. An unknown
 * person is not an error (nothing to do), so the outbox does not retry it.
 */
export async function setServed(d: EsfAccountDeps, body: unknown) {
  const { sfUserId, served } = parse(z.object({ sfUserId: uuid, served: z.boolean() }), body);
  const person = await d.repos.persons.getBySfUserId(sfUserId);
  if (!person) return { applied: false, reason: 'unknown' };
  const changed = await d.repos.persons.setServed(person.id, served);
  if (changed) d.log(`eStore Factory: person ${person.id} ${served ? 'is now' : 'is no longer'} served`);
  return { applied: true, changed };
}

/** Longest Refunzo's first fetch waits for SellerQI's, if the release message never comes. */
export const FIRST_FETCH_WAIT_MS = 3 * 3_600_000;

/** SellerQI's first fetch finished: start the first fetch held for this person. Unknown person or nothing held: nothing to do. */
export async function releaseFirstFetch(d: EsfAccountDeps, body: unknown) {
  const { sfUserId } = parse(z.object({ sfUserId: uuid }), body);
  const person = await d.repos.persons.getBySfUserId(sfUserId);
  if (!person) return { released: false };
  const released = await d.store.releaseFirstFetch(person.id);
  if (released) {
    await d.kickNewClients();
    d.log(`eStore Factory: SellerQI's first fetch of person ${person.id} is done; Refunzo's starts now`);
  }
  return { released };
}

export async function provisionAccount(d: EsfAccountDeps, body: unknown) {
  const { user, amazon, dataOnly = false } = parse(provisionSchema, body);
  // a token can only be renewed with the client that made it: refuse before anything is written
  if (amazon.spApi.some((sp) => sp.credentials === 'old') && !d.sellerQiOldConfigured) {
    throw new HttpError(503, 'Tokens made with SellerQI\'s original SP-API client cannot be stored: SELLERQI_OLD_LWA_CLIENT_ID/SECRET are not set.');
  }
  const { person, created, linked } = await personFor(d, user, dataOnly);
  // a data-only person who now starts Refunzo becomes a client (never the other way: a client is never made data-only)
  const activated = person.dataOnly && !dataOnly;
  if (activated) {
    await d.repos.persons.activateDataOnly(person);
    d.log(`eStore Factory: data-only person ${person.id} started Refunzo; now a client`);
  }

  // A token per marketplace, under Refunzo's region code for it (AmazonRegions.MarketPlaceId); the refresh token works for every
  // marketplace of its Amazon region because all products use the same Amazon app.
  const regions = await d.repos.amazonRegions.getAllRegions();
  const before = await d.repos.personTokens.getTokensForPerson(person.id);
  const stored: string[] = [];
  const skipped: string[] = [];
  const added: string[] = [];
  for (const sp of amazon.spApi) {
    const region = regions.find((r) => r.marketPlaceId === sp.marketplaceId);
    if (!region) { skipped.push(sp.marketplaceId); continue; }
    const isNew = !before.some((t) => t.region === region.region && t.sellerPartnerId === sp.sellingPartnerId);
    await d.repos.personTokens.storeToken(person.id, region.region, sp.refreshToken, '', sp.sellingPartnerId, sp.credentials === 'new' ? 'refunzo' : 'sellerqi-old');
    stored.push(region.region);
    if (isNew) added.push(`${region.region}:${sp.sellingPartnerId}`);
  }
  if (skipped.length) d.log(`eStore Factory: no Refunzo region for marketplaces ${skipped.join(', ')} (person ${person.id})`);
  // eStore Factory pushing a connection is a reconnect: it lifts the one-time cleanup's pause
  if (stored.length && await d.repos.persons.resumeFetch(person.id)) d.log(`eStore Factory: person ${person.id} is fetched again (connection pushed)`);

  // A connection sent again replaces one Amazon may have refused: clear its no-access mark so the next daily run fetches it
  // again instead of waiting for the weekly check. If Amazon still refuses, that run marks it again.
  if (stored.length) {
    const sent = new Set(amazon.spApi.map((sp) => `${regions.find((r) => r.marketPlaceId === sp.marketplaceId)?.region}|${sp.sellingPartnerId}`));
    for (const t of await d.repos.personTokens.getTokensForPerson(person.id)) {
      if (sent.has(`${t.region}|${t.sellerPartnerId}`)) await d.repos.fetch.markAccessOk(t.id);
    }
  }

  if (added.length) {
    if (amazon.waitForSellerQi) {
      // the first fetch starts at the release message, or by itself once the wait runs out (newClientPoll checks every 30 minutes)
      await d.store.waitFirstFetch(person.id, FIRST_FETCH_WAIT_MS);
      d.log(`eStore Factory: first fetch of person ${person.id} waits for SellerQI's (at most ${FIRST_FETCH_WAIT_MS / 3_600_000} h)`);
    } else {
      await d.kickNewClients();
    }
    // the same notices the Amazon connect page sends (best effort: a mail problem must not undo the provisioning); none for data-only
    for (const entry of person.dataOnly ? [] : added) {
      const spId = entry.split(':')[1]!;
      try {
        await d.email?.sendAccountConfirmationEmailToClient(person.name, person.email ?? '', spId);
        await d.email?.sendInternalEmail(person.name, person.email ?? '', spId);
        await d.email?.sendInternalAdminEmail(person.name, person.email ?? '', spId);
      } catch (error) {
        d.log(`eStore Factory: connection e-mails for ${person.id} failed: ${(error as Error).message}`);
      }
    }
  }
  if (activated) await welcomeActivated(d, person, added);
  return { appUserRef: person.id, created, linked, regions: [...new Set(stored)], skipped, ...(person.dataOnly ? { dataOnly: true } : {}), ...(activated ? { activated } : {}) };
}

/**
 * A data-only person just became a client: the notices a new connection sends, for each seller they already had (those just added
 * were mailed above), and "your data has arrived" when it already has: the new-client poll only looks at new connections.
 */
async function welcomeActivated(d: EsfAccountDeps, person: Persons, mailed: string[]) {
  try {
    const sellers = new Set((await d.repos.personTokens.getTokensForPerson(person.id)).filter((t) => t.sellerPartnerId).map((t) => t.sellerPartnerId!));
    for (const spId of sellers) {
      if (mailed.some((m) => m.endsWith(`:${spId}`))) continue;
      await d.email?.sendAccountConfirmationEmailToClient(person.name, person.email ?? '', spId);
      await d.email?.sendInternalEmail(person.name, person.email ?? '', spId);
      await d.email?.sendInternalAdminEmail(person.name, person.email ?? '', spId);
    }
    if (person.sfUserId && (await dataStatus(d.repos, { sfUserId: person.sfUserId }, d.clock)).state === 'ready') await d.email?.sendEmailAfterDataArrived(person.id);
  } catch (error) {
    d.log(`eStore Factory: welcome e-mails for ${person.id} failed: ${(error as Error).message}`);
  }
}

/**
 * The person's commission payments. `payment_failed`: an active client (IsClient 1) is paused (2, PartiallyInactive: the daily
 * fetch skips them). `active`: resumed, but only if eStore Factory paused them; an admin's own status change is never undone.
 */
export async function applyBillingState(d: EsfAccountDeps, body: unknown, receivedAt: Date) {
  const state = parse(billingSchema, body);
  const person = await d.repos.persons.getBySfUserId(state.sfUserId);
  if (!person) throw new HttpError(404, 'Unknown person.');
  const last = await d.store.billing(person.id);
  if (last && last.seq >= state.seq) return { applied: false, isClient: person.isClient };
  await d.store.saveBilling(person.id, { seq: state.seq, status: state.status, unpaid: state.unpaid, receivedAt: receivedAt.toISOString() });

  // a data-only person owes nothing: a stray state must never pause their fetch
  if (person.dataOnly) return { applied: false, isClient: person.isClient };
  if (state.status === 'payment_failed' && person.isClient === 1) {
    await d.store.hold(person.id);
    await d.repos.persons.setClientStatus(person, 2, ESF_SYSTEM_ID);
    d.log(`eStore Factory: commission unpaid, Refunzo person ${person.id} paused`);
  } else if (state.status === 'active' && (await d.store.release(person.id))) {
    // still PartiallyInactive = nobody changed it since eStore Factory paused them (an admin's 3, Inactive, stays)
    if (person.isClient === 2) {
      await d.repos.persons.setClientStatus(person, 1, ESF_SYSTEM_ID);
      d.log(`eStore Factory: commission paid, Refunzo person ${person.id} resumed`);
    }
  }
  return { applied: true, isClient: person.isClient };
}
