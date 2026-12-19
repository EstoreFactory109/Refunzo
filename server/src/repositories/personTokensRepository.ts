import { and, asc, desc, eq, isNull, or, sql } from 'drizzle-orm';
import { guidEq, newGuid } from '../common/guid.js';
import { timeSpanDays, nowNaive } from '../common/dates.js';
import { CommonRepository } from '../db/commonRepository.js';
import { ZERO_GUID } from '../db/csharpDefaults.js';
import { InvalidOperationError } from '../db/errors.js';
import { personTokens, persons } from '../db/schema/tables.js';
import { tableMeta } from '../db/schema/meta.js';
import { newPersonTokens, type CredentialSet, type PersonTokens } from '../db/schema/entities.js';
import { newNoSellerPartnerPersonViewModel, newPersonTokenViewModel, type NoSellerPartnerPersonViewModel, type PersonTokenViewModel } from '../models/viewModels.js';
import type { RepoDeps } from './support.js';

/** Row of GetAllErrorTokensForEmail: PersonTokens plus the person's name (PersonTokenWithPersonName). */
export interface PersonTokenWithPersonName extends PersonTokens {
  personName: string;
}

/**
 * SQL Server `DATEDIFF(day, CreatedOn, GETDATE())`: GETDATE() is the DATABASE server's clock (EF translates DateTime.Now inside a query to it),
 * which on Azure SQL is UTC, while CreatedOn was stamped with the app's DateTime.Now. DATEDIFF counts calendar-day boundaries.
 * MySQL: DATEDIFF(UTC_TIMESTAMP(), CreatedOn). All token-age rules use it (fix #41).
 */
const daysSinceCreated = sql`DATEDIFF(UTC_TIMESTAMP(), ${personTokens.createdOn})`;

/** The token's person is not paused by the one-time cleanup (Persons.FetchPausedAt); a token without a person row stays in. */
const notPaused = sql`NOT EXISTS (SELECT 1 FROM Persons pp WHERE pp.Id = ${personTokens.personId} AND pp.FetchPausedAt IS NOT NULL)`;

/** PersonTokenDatabase */
export class PersonTokensRepository extends CommonRepository<PersonTokens> {
  constructor(private readonly deps: RepoDeps) {
    super(deps.db, personTokens, tableMeta.personTokens, { now: deps.now });
  }

  /** Upsert by (PersonId, Region, SellerPartnerId) (in-memory ordinal compare); an existing token is reset (IsInError = false). */
  /** `credentialSet`: the Amazon client that made `refreshToken`; a reconnect through Refunzo (the default) moves the row to Refunzo's client. */
  async storeToken(personId: string, region: string, refreshToken: string, authToken: string, sellerPartnerId: string, credentialSet: CredentialSet = 'refunzo'): Promise<void> {
    const existing = (await this.get((t) => guidEq(t.personId, personId) && t.region === region && t.sellerPartnerId === sellerPartnerId, eq(personTokens.personId, personId.toLowerCase())))[0];
    if (existing) {
      existing.refreshToken = refreshToken;
      existing.credentialSet = credentialSet;
      existing.lastAccessToken = authToken;
      existing.isInError = false;
      existing.isActive = true; // reconnecting a seller revives its token: now explicit (the old update forced IsActive for every row, #4)
      await this.update(existing, personId);
    } else {
      await this.insert(newPersonTokens({ id: newGuid(), personId, region, refreshToken, lastAccessToken: authToken, isInError: false, sellerPartnerId, credentialSet }), personId);
    }
  }

  /** First ACTIVE token for (person, region); '' if none (fix #5: deleted tokens were returned too). */
  async retrieveRefreshToken(personId: string, region: string): Promise<string> {
    const existing = await this.get((pt) => pt.isActive === true && guidEq(pt.personId, personId) && pt.region === region, eq(personTokens.personId, personId.toLowerCase()));
    return existing.length > 0 ? existing[0]!.refreshToken : '';
  }

  /** Stores a freshly refreshed LWA access token on the token row (fix #53). */
  async saveAccessToken(tokenId: string, accessToken: string): Promise<void> {
    const token = await this.getTokenById(tokenId);
    if (token) {
      token.lastAccessToken = accessToken;
      await this.update(token, token.personId);
    }
  }

  async storeTokenInError(tokenInError: PersonTokens, userId: string): Promise<void> {
    const token = (await this.get((t) => guidEq(t.id, tokenInError.id), eq(personTokens.id, tokenInError.id.toLowerCase())))[0];
    if (token) {
      token.isInError = true;
      await this.update(token, userId);
    }
  }

  /** The token row with this id (active or not), or null. */
  async getTokenById(id: string): Promise<PersonTokens | null> {
    return (await this.get((t) => guidEq(t.id, id), eq(personTokens.id, id.toLowerCase())))[0] ?? null;
  }

  async getAllTokens(): Promise<PersonTokens[]> {
    return this.get((p) => p.isActive === true, eq(personTokens.isActive, true));
  }

  /**
   * Tokens the daily run processes: active, not in error, owned by a client, and created at least 2 days ago (a day-boundary count in either
   * direction). Newest first. SQL from EF Core 6 (scripts/golden/efprobe); ties on CreatedOn are broken by Id.
   */
  async getAllTokensWithoutError(): Promise<PersonTokens[]> {
    return this.deps.db
      .select({ t: personTokens })
      .from(personTokens)
      .innerJoin(persons, eq(personTokens.personId, persons.id))
      // a person the one-time cleanup paused (FetchPausedAt) is not fetched and gets no weekly summary until they reconnect
      .where(and(eq(personTokens.isActive, true), eq(personTokens.isInError, false), or(sql`${daysSinceCreated} >= 2`, sql`${daysSinceCreated} <= -2`), eq(persons.isClient, 1), isNull(persons.fetchPausedAt)))
      .orderBy(desc(personTokens.createdOn), asc(personTokens.id))
      .then((rows) => rows.map((r) => r.t as PersonTokens));
  }

  /**
   * Tokens in error, at least 2 days old, newest first. Fix #41: the same age rule and clock as the other token queries (calendar days on the
   * database clock); the original counted whole 24-hour periods on the app clock here.
   */
  async getAllTokensWithError(): Promise<PersonTokens[]> {
    return this.deps.db
      .select({ t: personTokens })
      .from(personTokens)
      // a paused person's tokens are not retried weekly (a retry is not a reconnect: it would not resume them either)
      .where(and(eq(personTokens.isActive, true), eq(personTokens.isInError, true), or(sql`${daysSinceCreated} >= 2`, sql`${daysSinceCreated} <= -2`), notPaused))
      .orderBy(desc(personTokens.createdOn), asc(personTokens.id))
      .then((rows) => rows.map((r) => r.t as PersonTokens));
  }

  /**
   * The error tokens with their person's name, for the weekly admin mail. Fix #42 / #55: the original LINQ could not be translated by EF and
   * ALWAYS threw, which aborted the weekly job; this is the query it meant.
   */
  async getAllErrorTokensForEmail(): Promise<PersonTokenWithPersonName[]> {
    const rows = await this.deps.db
      .select({ t: personTokens, personName: persons.name })
      .from(personTokens)
      .innerJoin(persons, eq(personTokens.personId, persons.id))
      // data-only people (central fetch) are not clients: kept out of the mail (their tokens are still renewed)
      .where(and(eq(personTokens.isActive, true), eq(personTokens.isInError, true), or(sql`${daysSinceCreated} >= 2`, sql`${daysSinceCreated} <= -2`), eq(persons.dataOnly, false), isNull(persons.fetchPausedAt)))
      .orderBy(desc(personTokens.createdOn), asc(personTokens.id));
    return rows.map((r) => ({ ...(r.t as PersonTokens), personName: r.personName }));
  }

  /** Tokens created within the last day or so (day-boundary count between -1 and 1), active, not in error, client-owned. Newest first. */
  async getNewClientTokens(): Promise<PersonTokens[]> {
    return this.deps.db
      .select({ t: personTokens })
      .from(personTokens)
      .innerJoin(persons, eq(personTokens.personId, persons.id))
      .where(and(eq(personTokens.isActive, true), eq(personTokens.isInError, false), sql`${daysSinceCreated} <= 1`, sql`${daysSinceCreated} >= -1`, eq(persons.isClient, 1)))
      .orderBy(desc(personTokens.createdOn), asc(personTokens.id))
      .then((rows) => rows.map((r) => r.t as PersonTokens));
  }

  async getTokensForPerson(personId: string): Promise<PersonTokens[]> {
    return this.get((p) => guidEq(p.personId, personId) && p.isActive === true, and(eq(personTokens.personId, personId.toLowerCase()), eq(personTokens.isActive, true)));
  }

  /** Switches off every active token of the person (the fetch skips inactive tokens); rows are kept. Returns how many. */
  async deactivateForPerson(personId: string): Promise<number> {
    const tokens = await this.getTokensForPerson(personId);
    for (const t of tokens) {
      t.isActive = false;
      await this.update(t, personId);
    }
    return tokens.length;
  }

  async getTokensViewModelsForPerson(personId: string): Promise<PersonTokenViewModel[]> {
    return (await this.getTokensForPerson(personId)).map((t) =>
      newPersonTokenViewModel({ id: t.id, region: t.region, sellerPartnerId: t.sellerPartnerId, sellerName: t.sellerName ?? '', isInError: t.isInError }));
  }

  /** Stamped with the zero Guid as the user, like the original. */
  async saveSellerName(personTokenId: string, sellerName: string): Promise<void> {
    const token = await this.getById(personTokenId);
    if (token) {
      token.sellerName = sellerName;
      await this.update(token, ZERO_GUID);
    }
  }

  /**
   * Every person with no token row, or with a token whose SellerPartnerId is NULL (unauthenticated endpoint upstream: PARITY-QUIRK 23).
   * Newest person first.
   */
  async getNullSellerPartnerId(): Promise<NoSellerPartnerPersonViewModel[]> {
    const rows = await this.deps.db
      .select({ sellerPartnerId: personTokens.sellerPartnerId, sellerName: personTokens.sellerName, name: persons.name, email: persons.email, createdOn: persons.createdOn })
      .from(persons)
      .leftJoin(personTokens, eq(persons.id, personTokens.personId))
      .where(and(or(isNull(personTokens.id), isNull(personTokens.sellerPartnerId)), eq(persons.dataOnly, false)))
      .orderBy(desc(persons.createdOn), asc(persons.id));
    return rows.map((r) => newNoSellerPartnerPersonViewModel({ sellerPartnerId: r.sellerPartnerId, sellerName: r.sellerName, name: r.name, email: r.email, createdOn: r.createdOn as Date }));
  }
}
