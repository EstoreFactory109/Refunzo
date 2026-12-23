import { createHash } from 'node:crypto';
import { inArray, sql, type SQL } from 'drizzle-orm';
import type { AnyMySqlColumn } from 'drizzle-orm/mysql-core';
import { ZERO_GUID } from '../db/csharpDefaults.js';
import { isSuperAdmin, requireAdmin, type SessionData } from '../http/session.js';
import type { AdminDeps } from './deps.js';

/**
 * What the signed-in back-office user may see (fix of ADMIN_QUIRKS 19: the .NET used the grants only to shorten the pick lists).
 *  - IsAdmin: everything.
 *  - Everybody else: the merchants (PersonTokens) granted to them in BackendPersonsTokensAccess (active, PermissionGranted), and the clients those merchants belong to.
 * A row tied to a merchant is visible when that merchant is granted; a row tied only to a client (ticket, card, person) when one of the client's merchants is.
 * A row outside the scope behaves exactly like a row that does not exist (empty list, quiet no-op, 404 on a download) so nothing is revealed.
 */
export type AdminScope = { all: true } | { all: false; personIds: ReadonlySet<string>; tokenIds: ReadonlySet<string> };
export const SCOPE_ALL: AdminScope = { all: true };

/** A short stable name of what a scope may see (a cache key part): "all", or a hash of the sorted granted clients and merchants. */
export function scopeKey(scope: AdminScope): string {
  if (scope.all) return 'all';
  const text = JSON.stringify([[...scope.personIds].sort(), [...scope.tokenIds].sort()]);
  return 's' + createHash('sha1').update(text).digest('hex').slice(0, 24);
}

const lc = (s: string | null | undefined): string => (s ?? '').toLowerCase();

export async function adminScope(d: AdminDeps, session: SessionData): Promise<AdminScope> {
  const adminId = requireAdmin(session);
  if (isSuperAdmin(session)) return SCOPE_ALL;
  const grants = (await d.admin.backendPersonsTokenAccess.getAllTokenAccesses(adminId)).filter((g) => g.permissionGranted);
  return { all: false, personIds: new Set(grants.map((g) => lc(g.personId))), tokenIds: new Set(grants.map((g) => lc(g.personTokenId))) };
}

/** Is a row of this client (and, when it has one, this merchant) visible? */
export function inScope(scope: AdminScope, personId: string | null | undefined, personTokenId?: string | null): boolean {
  if (scope.all) return true;
  if (personTokenId && lc(personTokenId) !== ZERO_GUID) return scope.tokenIds.has(lc(personTokenId));
  return scope.personIds.has(lc(personId));
}

/** The same as a SQL condition (undefined = no restriction). `tokenCol` given: the merchant decides; otherwise the client. Nothing granted: matches no row. */
export function scopeSql(scope: AdminScope, personCol: AnyMySqlColumn, tokenCol?: AnyMySqlColumn): SQL | undefined {
  if (scope.all) return undefined;
  const ids = [...(tokenCol ? scope.tokenIds : scope.personIds)];
  return ids.length === 0 ? sql`1 = 0` : inArray(tokenCol ?? personCol, ids);
}

/**
 * inScope() as SQL, row by row (undefined = no restriction): a row with a merchant (not empty, not the zero Guid) is visible when that merchant is granted, otherwise
 * when its client is. Used together with scopeSql() where a list used to apply `scopeSql` in SQL and then `inScope` in memory, so the SQL list is the same set of rows.
 */
export function inScopeSql(scope: AdminScope, personCol: AnyMySqlColumn, tokenCol: AnyMySqlColumn): SQL | undefined {
  if (scope.all) return undefined;
  const tokens = [...scope.tokenIds], people = [...scope.personIds];
  const tokenOk = tokens.length === 0 ? sql`1 = 0` : inArray(tokenCol, tokens);
  const personOk = people.length === 0 ? sql`1 = 0` : inArray(personCol, people);
  return sql`(CASE WHEN ${tokenCol} IS NOT NULL AND ${tokenCol} <> '' AND LOWER(${tokenCol}) <> ${ZERO_GUID} THEN ${tokenOk} ELSE ${personOk} END)`;
}

/** The same as raw SQL text over a table alias-free column names (for the dashboard's hand-written aggregates). */
export function scopeRawSql(scope: AdminScope, column: 'PersonId' | 'PersonTokenId'): SQL {
  if (scope.all) return sql`1 = 1`;
  const ids = [...(column === 'PersonTokenId' ? scope.tokenIds : scope.personIds)];
  if (ids.length === 0) return sql`1 = 0`;
  return sql`${sql.raw(column)} IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`;
}

/**
 * Leaves out the rows of people Refunzo holds only to fetch their data for eStore Factory (Persons.DataOnly): they are not clients,
 * so the back office never lists them, totals them or files a case for them. `personCol` = the row's client (Persons.Id).
 */
export function notDataOnlySql(personCol: AnyMySqlColumn): SQL {
  return sql`${personCol} NOT IN (SELECT p.Id FROM Persons p WHERE p.DataOnly = 1)`;
}

/** The same over a hand-written aggregate's PersonId column. */
export const notDataOnlyRawSql: SQL = sql`PersonId NOT IN (SELECT p.Id FROM Persons p WHERE p.DataOnly = 1)`;
