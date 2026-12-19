import { and, eq, getTableColumns, isNull, or, sql } from 'drizzle-orm';
import { guidEq, newGuid } from '../common/guid.js';
import { isNullOrWhiteSpace } from '../common/dotnetString.js';
import type { PasswordCrypto } from '../common/encryption.js';
import { argon2Hasher, type PasswordHasher } from '../common/passwordHash.js';
import { toLowerNet, toTitleCase } from '../common/titleCase.js';
import { nowNaive, toMySqlDateTime } from '../common/dates.js';
import { CommonRepository } from '../db/commonRepository.js';
import { ZERO_GUID } from '../db/csharpDefaults.js';
import { InvalidOperationError } from '../db/errors.js';
import { personCreditCards, personTokens, persons } from '../db/schema/tables.js';
import { tableMeta } from '../db/schema/meta.js';
import { newPersons, type PersonTokens, type Persons } from '../db/schema/entities.js';
import {
  newErrorTokenSellerDetailsViewModel, newProfilePersonViewModel,
  type AuthenticationViewModel, type ErrorTokenSellerDetailsViewModel, type LoginViewModel, type PasswordChangeViewModel, type PasswordResetViewModel, type ProfilePersonViewModel,
} from '../models/viewModels.js';
import { rawRows, type RepoDeps } from './support.js';

/** PersonDatabase */
export class PersonsRepository extends CommonRepository<Persons> {
  private readonly crypto: PasswordCrypto | undefined;
  private readonly hasher: PasswordHasher;
  constructor(private readonly deps: RepoDeps) {
    super(deps.db, persons, tableMeta.persons, { now: deps.now });
    this.crypto = deps.crypto;
    this.hasher = deps.passwords ?? argon2Hasher;
  }

  /**
   * Fix #21: passwords are argon2id hashes in `PasswordHash`. A row that still only has the old AES blob (not re-hashed yet) is checked with AES once
   * and upgraded to a hash on that successful login; without AES_KEY/AES_IV configured such a row simply never matches.
   * A blank stored or typed password never matches (as before).
   */
  private async passwordMatches(p: Persons, typed: string): Promise<boolean> {
    if (isNullOrWhiteSpace(typed)) return false;
    if (p.passwordHash) return this.hasher.verify(p.passwordHash, typed);
    if (!this.crypto || p.password.length === 0) return false;
    const dec = this.crypto.decrypt(p.password) ?? '';
    if (isNullOrWhiteSpace(dec) || dec !== typed) return false;
    await this.setPassword(p, typed);
    return true;
  }

  /**
   * The password as an argon2id hash for the move to eStore Factory, WITHOUT changing the row: the stored hash, or one made in memory from the
   * old AES blob. Null when there is neither (or the blob is blank / cannot be read: that person could not sign in either).
   */
  async passwordHashForExport(p: Persons): Promise<string | null> {
    if (p.passwordHash) return p.passwordHash;
    if (!this.crypto || p.password.length === 0) return null;
    let plain: string | null = null;
    try { plain = this.crypto.decrypt(p.password); } catch { plain = null; }
    if (plain === null || isNullOrWhiteSpace(plain)) return null;
    return this.hasher.hash(plain);
  }

  /** Stores the hash and empties the AES blob (the column is NOT NULL). */
  private async setPassword(p: Persons, password: string): Promise<void> {
    p.passwordHash = await this.hasher.hash(password);
    p.password = Buffer.alloc(0);
    await this.update(p, p.id);
  }

  /** Get(p => p.Email.ToLower().Equals(email.ToLower())): in-memory ordinal match. The SQL prefilter (case-insensitive equality) is a superset. */
  private async byEmail(email: string): Promise<Persons[]> {
    const wanted = toLowerNet(email);
    return this.get((p) => toLowerNet(p.email) === wanted, eq(persons.email, email));
  }


  /** Returns the new person's id, or the zero Guid when the e-mail is already registered. Name is title-cased; the password is stored encrypted. */
  async createSubscriberAccount(viewModel: AuthenticationViewModel): Promise<string> {
    if ((await this.checkIfAccountExists(viewModel.email)) !== false) return ZERO_GUID;
    const sub = newPersons({
      id: newGuid(), name: toTitleCase(toLowerNet(viewModel.name)), email: viewModel.email, password: Buffer.alloc(0), passwordHash: await this.hasher.hash(viewModel.password),
      countryCode: viewModel.countryCode, mobileNumber: viewModel.mobileNumber,
    });
    await this.insert(sub, ZERO_GUID);
    return sub.id;
  }

  /** SQL: LOWER(Email) = @lowered (no IsActive filter). SQL Server ignores trailing spaces in `=`; RTRIM reproduces that on MySQL. */
  async checkIfAccountExists(email: string): Promise<boolean> {
    const lowered = toLowerNet(email);
    const rows = await rawRows<{ c: number | string }>(this.deps.db, sql`SELECT COUNT(*) AS c FROM Persons WHERE LOWER(RTRIM(Email)) = RTRIM(${lowered})`);
    return Number(rows[0]!.c) > 0;
  }

  /** The first ACTIVE e-mail match whose password matches, else null (fixes PARITY-QUIRK 25: deactivated people could log in). */
  async performLogin(viewModel: LoginViewModel): Promise<Persons | null> {
    const person = (await this.byEmail(viewModel.email)).find((p) => p.isActive === true);
    if (person && (await this.passwordMatches(person, viewModel.password))) return person;
    return null;
  }

  async checkPasswordIsCorrect(email: string, pass: string): Promise<boolean> {
    const existing = (await this.byEmail(email))[0];
    return existing ? this.passwordMatches(existing, pass) : false;
  }

  async changePassword(viewModel: PasswordChangeViewModel, email: string): Promise<boolean> {
    const existing = (await this.byEmail(email))[0];
    if (existing && viewModel.newPassword === viewModel.confirmPassword && (await this.passwordMatches(existing, viewModel.existingPassword))) {
      await this.setPassword(existing, viewModel.newPassword);
      return true;
    }
    return false;
  }

  /** Reset (forgot-password, after the OTP check): sets the new password when new and confirm match. */
  async resetPassword(viewModel: PasswordResetViewModel): Promise<boolean> {
    const existing = (await this.byEmail(viewModel.email))[0];
    if (existing && viewModel.newPassword === viewModel.confirmPassword) {
      await this.setPassword(existing, viewModel.newPassword);
      return true;
    }
    return false;
  }

  async getPersonById(id: string): Promise<Persons | null> {
    return this.getById(id);
  }

  // ---- eStore Factory (src/esf): people eStore Factory signs up and bills are linked by Persons.SfUserId ----

  /** The person eStore Factory knows by this id, or null. */
  async getBySfUserId(sfUserId: string): Promise<Persons | null> {
    const wanted = sfUserId.toLowerCase();
    return (await this.get((p) => (p.sfUserId ?? '').toLowerCase() === wanted, eq(persons.sfUserId, wanted)))[0] ?? null;
  }

  /** Every person with this e-mail (case-insensitive), active or not. */
  async getByEmail(email: string): Promise<Persons[]> {
    return this.byEmail(email);
  }

  /** A person created by eStore Factory: no Refunzo password (they sign in through eStore Factory), a client from the start. */
  async createFromEsf(input: { sfUserId: string; name: string; email: string; mobileNumber: string; dataOnly?: boolean }): Promise<Persons> {
    const p = newPersons({
      id: newGuid(), name: toTitleCase(toLowerNet(input.name)).slice(0, 200), email: input.email, password: Buffer.alloc(0), passwordHash: null,
      countryCode: '', mobileNumber: input.mobileNumber.slice(0, 20), sfUserId: input.sfUserId.toLowerCase(), isClient: 1, sfLinkedAt: this.clock(),
      dataOnly: input.dataOnly === true,
    });
    await this.insert(p, ZERO_GUID);
    return p;
  }

  private clock(): Date { return (this.deps.now ?? nowNaive)(); }

  /**
   * A data-only person (central fetch) starts Refunzo from eStore Factory: now a client. Commission starts here: the usage push only
   * sends reports made at or after SfLinkedAt, and a report only counts reimbursements Amazon approved at or after DataOnlyEndedAt.
   */
  async activateDataOnly(p: Persons): Promise<void> {
    p.dataOnly = false;
    p.sfLinkedAt = this.clock();
    p.dataOnlyEndedAt = p.sfLinkedAt;
    await this.update(p, ZERO_GUID);
  }

  private async affected(q: ReturnType<typeof sql>): Promise<number> {
    const res = (await this.deps.db.execute(q)) as unknown;
    const head = (Array.isArray(res) ? res[0] : res) as { affectedRows?: number };
    return head.affectedRows ?? 0;
  }

  /**
   * Daily fetching starts again for a person the one-time cleanup paused (FetchPausedAt): they reconnected Amazon, or eStore Factory
   * pushed their connection. -> true when they were paused. Not called by the weekly error-token retry (that is not a reconnect).
   */
  async resumeFetch(personId: string): Promise<boolean> {
    return (await this.affected(sql`UPDATE Persons SET FetchPausedAt = NULL WHERE Id = ${personId.toLowerCase()} AND FetchPausedAt IS NOT NULL`)) > 0;
  }

  /**
   * eStore Factory starts (served) or stops serving the person. Served: EsfServedAt is stamped and any pause is lifted, so they are fetched.
   * Not served: only the mark goes; nobody is paused by it (the pause was a one-time cleanup). -> true when the row changed.
   */
  async setServed(personId: string, served: boolean): Promise<boolean> {
    const id = personId.toLowerCase();
    return (await this.affected(served
      ? sql`UPDATE Persons SET EsfServedAt = COALESCE(EsfServedAt, ${toMySqlDateTime(this.clock())}), FetchPausedAt = NULL
             WHERE Id = ${id} AND (EsfServedAt IS NULL OR FetchPausedAt IS NOT NULL)`
      : sql`UPDATE Persons SET EsfServedAt = NULL WHERE Id = ${id} AND EsfServedAt IS NOT NULL`)) > 0;
  }

  /** eStore Factory deleted the person: a data-only person is switched off (IsActive = 0), never deleted. */
  async closeDataOnly(p: Persons): Promise<void> {
    p.isActive = false;
    await this.update(p, ZERO_GUID);
  }

  /** Links a person who signed up on Refunzo before to their eStore Factory account. From now on eStore Factory bills their commission. */
  async linkSfUser(p: Persons, sfUserId: string): Promise<void> {
    p.sfUserId = sfUserId.toLowerCase();
    p.sfLinkedAt ??= this.clock();
    await this.update(p, ZERO_GUID);
  }

  /**
   * The move to eStore Factory: active customers (IsClient 1 Active, 2 PartiallyInactive, 3 Inactive), paged by Id. Only the argon2id
   * hash leaves Refunzo, never the old AES blob (a person still on it has `passwordHash` null and is reported by the move, not moved).
   */
  async listForMove(afterId: string, limit: number): Promise<Persons[]> {
    const rows = await rawRows<Record<string, unknown>>(this.deps.db, sql`
      SELECT Id, Name, Email, CountryCode, MobileNumber, Password, PasswordHash, SfUserId, IsClient FROM Persons
      WHERE IsActive = 1 AND IsClient IN (1, 2, 3) AND Id > ${afterId.toLowerCase()} ORDER BY Id LIMIT ${limit}`);
    return rows.map((r) => newPersons({
      id: String(r.Id).toLowerCase(), name: String(r.Name ?? ''), email: String(r.Email ?? ''), countryCode: (r.CountryCode as string | null) ?? '',
      mobileNumber: (r.MobileNumber as string | null) ?? '', passwordHash: (r.PasswordHash as string | null) ?? null,
      password: Buffer.isBuffer(r.Password) ? r.Password : Buffer.alloc(0),
      sfUserId: (r.SfUserId as string | null) ?? null, isClient: Number(r.IsClient ?? 1), isActive: true,
    }));
  }

  /** PersonsStatus: 1 Active, 2 PartiallyInactive, 3 Inactive. */
  async setClientStatus(p: Persons, isClient: number, userId: string): Promise<void> {
    p.isClient = isClient;
    await this.update(p, userId);
  }

  /** Ids (lower-case) of the people held only for eStore Factory's central fetch: fetched, but sent no e-mails. */
  async dataOnlyIds(): Promise<Set<string>> {
    const rows = await rawRows<{ Id: string }>(this.deps.db, sql`SELECT Id FROM Persons WHERE DataOnly = 1`);
    return new Set(rows.map((r) => r.Id.toLowerCase()));
  }

  /** Clients (IsClient = 1) with no PersonTokens row at all (inactive tokens count as tokens). */
  async getPersonsWithoutAnyToken(): Promise<Persons[]> {
    return this.deps.db
      .select(getTableColumns(persons))
      .from(persons)
      .leftJoin(personTokens, eq(persons.id, personTokens.personId))
      .where(and(isNull(personTokens.id), eq(persons.isActive, true), eq(persons.isClient, 1), eq(persons.dataOnly, false)))
      .orderBy(persons.id) as unknown as Promise<Persons[]>;
  }

  /**
   * INNER JOIN tokens and cards, so a person appears once per (active token x blank card) pair (duplicates kept, as in the original).
   * IsNullOrWhiteSpace is `IS NULL OR = N''` in SQL Server, which is true for all-space strings (trailing spaces are ignored): RTRIM here.
   */
  async getPersonsWithoutCreditCards(): Promise<Persons[]> {
    return this.deps.db
      .select(getTableColumns(persons))
      .from(persons)
      .innerJoin(personTokens, eq(persons.id, personTokens.personId))
      .innerJoin(personCreditCards, eq(persons.id, personCreditCards.personId))
      .where(and(eq(persons.isActive, true), eq(persons.dataOnly, false), eq(personTokens.isActive, true), or(isNull(personCreditCards.last4Digits), sql`RTRIM(${personCreditCards.last4Digits}) = ''`)))
      .orderBy(persons.id, personTokens.id, personCreditCards.id) as unknown as Promise<Persons[]>;
  }

  /** Seller details for the admin e-mail. The password field stays empty: passwords are no longer readable (fix #21). */
  async getErrorPerson(allErrorTokens: PersonTokens[]): Promise<ErrorTokenSellerDetailsViewModel[]> {
    const result: ErrorTokenSellerDetailsViewModel[] = [];
    for (const token of allErrorTokens) {
      const existing = (await this.get((p) => guidEq(p.id, token.personId), eq(persons.id, token.personId.toLowerCase())))[0];
      if (existing) {
        result.push(newErrorTokenSellerDetailsViewModel({
          sellerPartnerId: token.sellerPartnerId, sellerName: token.sellerName, email: existing.email, password: '',
        }));
      }
    }
    return result;
  }

  async getProfilePerson(id: string): Promise<ProfilePersonViewModel> {
    const person = await this.getById(id);
    if (!person) throw new InvalidOperationError('Backend person not found.'); // (sic: it says "Backend")
    return newProfilePersonViewModel({ id: person.id, name: person.name, email: person.email });
  }

  /** Edits the person named by `list.id`; the controller sets it from the session. */
  async updateProfilePerson(list: ProfilePersonViewModel | null): Promise<void> {
    if (list === null || list === undefined) throw new Error("Value cannot be null. (Parameter 'list')"); // ArgumentNullException
    const person = await this.getById(list.id);
    if (!person) throw new InvalidOperationError('Person not found.');
    person.name = list.name;
    person.email = list.email;
    await this.update(person, person.id);
  }


  async sendForgotPasswordEmail(email: string): Promise<Persons | null> {
    return (await this.byEmail(email))[0] ?? null;
  }
}
