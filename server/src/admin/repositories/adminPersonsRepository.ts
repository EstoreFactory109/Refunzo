import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { compareCulture, isNullOrWhiteSpace } from '../../common/dotnetString.js';
import { guidEq } from '../../common/guid.js';
import { argon2Hasher } from '../../common/passwordHash.js';
import { backendPersonsTokensAccess, personCreditCards, personTokens, persons } from '../../db/schema/tables.js';
import type { Repositories } from '../../repositories/index.js';
import type { RepoDeps } from '../../repositories/support.js';
import {
  newAdminListOfClientsViewModel, newAdminListOfMerchantsViewModel, newAdminPersonCreditCardGridViewModel, newAdminPersonTokenClientViewModel, newAdminPersonsViewModel,
  type AdminListOfClientsViewModel, type AdminListOfMerchantsViewModel, type AdminPersonCreditCardGridViewModel, type AdminPersonTokenClientViewModel, type AdminPersonsViewModel,
} from '../models/viewModels.js';
import type { AdminCoreRepos } from './index.js';
import { SCOPE_ALL, inScope, scopeSql, type AdminScope } from '../scope.js';
import { merchantLabel } from '../merchantLabel.js';

/** `OrderBy(x => x.Name.ToLower())` (default string comparer = culture order). */
const byLowerName = <T>(items: T[], key: (t: T) => string): T[] => [...items].sort((a, b) => compareCulture(key(a).toLowerCase(), key(b).toLowerCase()));

/**
 * PersonDatabase / PersonTokenDatabase / PersonCreditCardsDatabase of the admin tool: the pick lists (clients, merchants), the persons grid,
 * the token overview and the card grid. Everything is SQL; the .NET loaded whole tables and filtered in memory.
 */
export class AdminPersonsRepository {
  constructor(protected readonly deps: RepoDeps, protected readonly repos: Repositories, protected readonly core: AdminCoreRepos) {}

  private get db() { return this.deps.db; }

  /** The Persons / PersonTokens ids a non-admin backend person was granted (active grants with PermissionGranted). */
  private async grantedIds(backendPersonId: string, column: 'personId' | 'personTokenId'): Promise<string[]> {
    const rows = await this.db.selectDistinct({ id: backendPersonsTokensAccess[column] }).from(backendPersonsTokensAccess)
      .where(and(eq(backendPersonsTokensAccess.backendPersonId, backendPersonId.toLowerCase()), eq(backendPersonsTokensAccess.permissionGranted, true), eq(backendPersonsTokensAccess.isActive, true)));
    return rows.map((r) => r.id);
  }

  /**
   * GetAllClients(backendPersonId). IsAdmin: every active client (IsClient == 1). Others: the granted ones among those (fix ADMIN_QUIRKS 13: the .NET non-admin branch
   * wrote `s.IsActive = true && ...`, an assignment, and also listed inactive persons and non-clients).
   */
  async getAllClients(backendPersonId: string): Promise<AdminListOfClientsViewModel[]> {
    const me = await this.core.backendPersons.getByPersonId(backendPersonId);
    if (!me) return [];
    let rows: { id: string; name: string }[];
    if (me.isAdmin) {
      // data-only people (eStore Factory's central fetch) are not clients
      rows = await this.db.select({ id: persons.id, name: persons.name }).from(persons).where(and(eq(persons.isActive, true), eq(persons.isClient, 1), eq(persons.dataOnly, false)));
    } else {
      const ids = await this.grantedIds(backendPersonId, 'personId');
      rows = ids.length === 0 ? [] : await this.db.select({ id: persons.id, name: persons.name }).from(persons)
        .where(and(inArray(persons.id, ids), eq(persons.isActive, true), eq(persons.isClient, 1), eq(persons.dataOnly, false)));
    }
    return byLowerName(rows, (r) => r.name).map((r) => newAdminListOfClientsViewModel({ personId: r.id, clientName: r.name }));
  }

  /** GetAllMerchants(backendPersonId): active tokens (all for IsAdmin, the granted ones otherwise), labelled "SellerName (SellerPartnerId)" (or the partner id alone, ADMIN_QUIRKS 18). */
  async getAllMerchants(backendPersonId: string): Promise<AdminListOfMerchantsViewModel[]> {
    const me = await this.core.backendPersons.getByPersonId(backendPersonId);
    if (!me) return [];
    const cols = { id: personTokens.id, personId: personTokens.personId, sellerName: personTokens.sellerName, sellerPartnerId: personTokens.sellerPartnerId, region: personTokens.region };
    let rows;
    if (me.isAdmin) {
      rows = await this.db.select(cols).from(personTokens).innerJoin(persons, eq(personTokens.personId, persons.id))
        .where(and(eq(personTokens.isActive, true), eq(persons.dataOnly, false)));
    } else {
      const ids = await this.grantedIds(backendPersonId, 'personTokenId');
      rows = ids.length === 0 ? [] : await this.db.select(cols).from(personTokens).innerJoin(persons, eq(personTokens.personId, persons.id))
        .where(and(eq(personTokens.isActive, true), inArray(personTokens.id, ids), eq(persons.dataOnly, false)));
    }
    return byLowerName(
      rows.map((p) => newAdminListOfMerchantsViewModel({ personId: p.personId, personTokenId: p.id, merchantName: merchantLabel(p.sellerName, p.sellerPartnerId), region: p.region })),
      (m) => m.merchantName,
    );
  }

  /**
   * GetAllPersonTokens(backendPersonId): the active tokens of active clients, for the access page (fix ADMIN_QUIRKS 14: the .NET also offered inactive ones).
   */
  async getAllPersonTokens(backendPersonId: string): Promise<AdminPersonTokenClientViewModel[]> {
    const rows = await this.db.select({
      personId: personTokens.personId, tokenId: personTokens.id, clientName: persons.name, clientEmail: persons.email, merchantName: personTokens.sellerName,
      region: personTokens.region, sellerPartnerId: personTokens.sellerPartnerId, isInError: personTokens.isInError,
    }).from(personTokens).innerJoin(persons, eq(personTokens.personId, persons.id)).where(and(eq(personTokens.isActive, true), eq(persons.isActive, true), eq(persons.dataOnly, false)));
    return rows
      .map((r) => newAdminPersonTokenClientViewModel({
        backendPersonId, personId: r.personId, personTokenId: r.tokenId, clientName: r.clientName, clientEmail: r.clientEmail ?? '', merchantName: r.merchantName ?? '',
        region: r.region, sellerPartnerId: r.sellerPartnerId, isInError: r.isInError,
      }))
      .sort((a, b) => compareCulture(a.clientName, b.clientName) || compareCulture(a.merchantName, b.merchantName) || compareCulture(a.sellerPartnerId, b.sellerPartnerId));
  }

  /**
   * GetAllPersons: every active person the user may see (fix ADMIN_QUIRKS 19) with the distinct last-4 digits of their active real cards joined by ", " (fix
   * ADMIN_QUIRKS 15: inactive cards and the blank placeholder row gave empty parts), ordered by IsClient. Same IsClient: creation order.
   */
  async getAllPersons(scope: AdminScope = SCOPE_ALL): Promise<AdminPersonsViewModel[]> {
    const people = await this.db.select({
      id: persons.id, name: persons.name, email: persons.email, isClient: persons.isClient, modifiedBy: persons.modifiedBy, modifiedOn: persons.modifiedOn,
    }).from(persons).where(and(eq(persons.isActive, true), eq(persons.dataOnly, false), scopeSql(scope, persons.id))).orderBy(asc(persons.isClient), asc(persons.createdOn));
    const cards = (await this.db.select({ personId: personCreditCards.personId, last4: personCreditCards.last4Digits }).from(personCreditCards)
      .where(eq(personCreditCards.isActive, true)).orderBy(asc(personCreditCards.createdOn))).filter((c) => !isNullOrWhiteSpace(c.last4));
    const byPerson = new Map<string, string[]>();
    for (const c of cards) {
      const list = byPerson.get(c.personId.toLowerCase()) ?? byPerson.set(c.personId.toLowerCase(), []).get(c.personId.toLowerCase())!;
      if (!list.includes(c.last4)) list.push(c.last4);
    }
    return people.map((p) => newAdminPersonsViewModel({
      id: p.id, name: p.name, email: p.email ?? '', isClient: p.isClient ?? 0, modifiedBy: p.modifiedBy ?? undefined, modifiedOn: p.modifiedOn ?? undefined,
      last4Digits: (byPerson.get(p.id.toLowerCase()) ?? []).join(', '),
    }));
  }

  /**
   * UpdatePersons: sets only Persons.IsClient. Returns false for an unknown person or one the user may not see.
   * ADMIN-QUIRK: the .NET stamped ModifiedBy with the CLIENT's own id; here it is the admin who made the change (the audit column now tells who did it).
   */
  async updatePersons(personId: string, isClient: number, adminId: string, scope: AdminScope = SCOPE_ALL): Promise<boolean> {
    const existing = (await this.repos.persons.get((s) => guidEq(s.id, personId), eq(persons.id, personId.toLowerCase()))).find((p) => inScope(scope, p.id));
    if (!existing) return false;
    existing.isClient = isClient;
    await this.repos.persons.update(existing, adminId);
    return true;
  }

  /**
   * Admin sets a new password for a client: stores the argon2 hash and empties the old AES blob, exactly like the customer's own reset does.
   * Returns false for an unknown person or one the user may not see.
   */
  async setClientPassword(personId: string, newPassword: string, adminId: string, scope: AdminScope = SCOPE_ALL): Promise<boolean> {
    const existing = (await this.repos.persons.get((s) => guidEq(s.id, personId), eq(persons.id, personId.toLowerCase()))).find((p) => inScope(scope, p.id));
    if (!existing) return false;
    existing.passwordHash = await (this.deps.passwords ?? argon2Hasher).hash(newPassword);
    existing.password = Buffer.alloc(0);
    await this.repos.persons.update(existing, adminId);
    return true;
  }

  /** GetAllPersonCards: real cards (blank Last4Digits hidden) of the clients the user may see, with the client name, ordered by lower-cased client name. */
  async getAllPersonCards(scope: AdminScope = SCOPE_ALL): Promise<AdminPersonCreditCardGridViewModel[]> {
    const rows = await this.db.select({
      id: personCreditCards.id, personId: personCreditCards.personId, clientName: persons.name, last4: personCreditCards.last4Digits, expiry: personCreditCards.expiryDate,
      brand: personCreditCards.cardBrand, country: personCreditCards.cardCountry,
    }).from(personCreditCards).innerJoin(persons, eq(personCreditCards.personId, persons.id))
      .where(and(sql`TRIM(${personCreditCards.last4Digits}) <> ''`, scopeSql(scope, personCreditCards.personId)));
    return byLowerName(rows.filter((r) => !isNullOrWhiteSpace(r.last4)), (r) => r.clientName).map((r) => newAdminPersonCreditCardGridViewModel({
      id: r.id, personId: r.personId, clientName: r.clientName, last4Digits: r.last4, expiryDate: r.expiry, cardBrand: r.brand ?? '', cardCountry: r.country ?? '',
    }));
  }
}
