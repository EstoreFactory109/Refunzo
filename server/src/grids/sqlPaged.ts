/**
 * Paged lists answered by MySQL: search, column filters, sort and page run in SQL, and only the rows of the page leave the database.
 *
 * Why: the back-office reconciliation lists (Shipments, Lost, Disposed, Missing, Damaged, Underpaid, Fees) used to load every active row of every client on each
 * request and search / sort / page them in Node (engine.ts). On big tables a page took minutes, held DB connections and blocked the event loop for every other request.
 *
 * Each column gives two SQL expressions that mirror the in-memory engine's column (specs/admin.ts):
 *   sort  the value `EngineColumn.value` returns (numbers sort as numbers, text as text, NULL first ascending / last descending, exactly as the engine)
 *   text  the string `filterTextOf` returns (what the search box and the column filters match, case-insensitively, as a substring)
 * Ties keep Id order (the old list was built in Id order and the engine's sort is stable), so `ORDER BY <sort>, Id`.
 *
 * Known, accepted differences from the in-memory engine (ADMIN_QUIRKS 27): text sorts by the MySQL collation instead of the browser's `localeCompare` (case-insensitive
 * ties fall back to Id order; punctuation and non-ASCII text can order differently), and numbers of 1e15 and more are matched as MySQL writes them.
 */
import { and, getTableName, inArray, sql, type SQL } from 'drizzle-orm';
import type { AnyMySqlColumn, AnyMySqlTable } from 'drizzle-orm/mysql-core';
import type { Db } from '../db/connection.js';
import { rawRows } from '../repositories/support.js';
import { pageOf } from './engine.js';
import type { PagedResult } from './paged.js';
import { toWire } from './paged.js';
import type { GridQuery, GridSpec } from './query.js';

/** How one grid column is sorted and matched in SQL. */
export interface SqlColumn { sort: SQL; text: SQL }

/** Text compared like the engine's `toLowerCase().includes()`: case-insensitive, accent-sensitive, whatever the connection's character set. */
const ci = (e: SQL): SQL => sql`CONVERT(${e} USING utf8mb4) COLLATE utf8mb4_0900_as_ci`;

/** `%`, `_` and the escape character itself are literal in what the user typed. */
export const escapeLike = (s: string): string => s.replace(/[!%_]/g, (c) => `!${c}`);
const contains = (text: SQL, needle: string): SQL => sql`${ci(text)} LIKE ${`%${escapeLike(needle)}%`} ESCAPE '!'`;

// ---- column helpers: the SQL twin of each kind of engine column

/** `s(x)`: NULL is ''. */
export const sqlText = (col: AnyMySqlColumn | SQL): SqlColumn => {
  const v = sql`COALESCE(${col}, '')`;
  return { sort: v, text: v };
};
/**
 * A number as the wire carries it (`value` = the number or null, filter text = `String(n)` or ''). `+ 0e0` turns -0 into 0, as `String(-0)` gives '0'.
 * `orZero`: the view model wrote `x ?? 0`.
 */
export const sqlNumber = (expr: SQL, orZero = false): SqlColumn => {
  const v = orZero ? sql`(COALESCE(${expr}, 0) + 0e0)` : sql`(${expr} + 0e0)`;
  return { sort: v, text: sql`COALESCE(CAST(${v} AS CHAR), '')` };
};
/** A plain text value the grid sorts and matches as it is (NULL sorts first and matches as ''), e.g. Currency. */
export const sqlNullableText = (col: AnyMySqlColumn | SQL): SqlColumn => ({ sort: sql`${col}`, text: sql`COALESCE(${col}, '')` });
/** A DATETIME shown as dd-MMM-yyyy; it sorts by its value (the ISO text the engine compared sorts the same way). NULL: '' (first ascending, last descending). */
export const sqlDate = (col: AnyMySqlColumn): SqlColumn => ({ sort: sql`${col}`, text: sql`COALESCE(DATE_FORMAT(${col}, '%d-%b-%Y'), '')` });

/**
 * `roundAwayFromZero(x, 2)` (common/dotnetMath.ts) in SQL with the same double arithmetic: scale by 100, truncate, add the sign when the fraction is at least a half.
 * (MySQL's ROUND() on doubles may round half to even, which would differ for values such as 0.125.)
 */
export const r2Sql = (x: SQL | AnyMySqlColumn): SQL => sql`((CASE
  WHEN ${x} * 100 - TRUNCATE(${x} * 100, 0) >= 0.5 THEN TRUNCATE(${x} * 100, 0) + 1
  WHEN ${x} * 100 - TRUNCATE(${x} * 100, 0) <= -0.5 THEN TRUNCATE(${x} * 100, 0) - 1
  ELSE TRUNCATE(${x} * 100, 0) END) / 100)`;

// ---- the query

/** The search and filter condition of a query (undefined: nothing to match), with the engine's rules (processRows in engine.ts). */
export function matchSql<T>(spec: GridSpec<T>, columns: Record<string, SqlColumn>, q: GridQuery): SQL | undefined {
  const col = (key: string): SqlColumn => {
    const c = columns[key];
    if (!c) throw new Error(`${spec.name}: no SQL for column "${key}"`);
    return c;
  };
  const parts: SQL[] = [];
  const search = q.search.trim();
  if (search !== '') {
    const searchable = spec.columns.filter((c) => c.searchable ?? (c.filterable !== false && c.caption !== 'Action'));
    parts.push(searchable.length === 0 ? sql`1 = 0` : sql`(${sql.join(searchable.map((c) => contains(col(c.key).text, search)), sql` OR `)})`);
  }
  for (const c of spec.columns) {
    const f = q.filters[c.key];
    if (f && f.trim() !== '') parts.push(contains(col(c.key).text, f)); // the engine skips a blank filter but matches the text as typed
  }
  return parts.length === 0 ? undefined : and(...parts);
}

export interface SqlPageOptions<E, W> {
  db: Db;
  table: AnyMySqlTable;
  /** the table's Id column (tie order, and the order without a sort) */
  id: AnyMySqlColumn;
  /** the rows the list contains before search / filters: IsActive, permissions, the page's client / merchant pre-filter ... */
  base: SQL;
  spec: GridSpec<W>;
  columns: Record<string, SqlColumn>;
  query: GridQuery;
  /** the page's table rows -> the rows as the endpoint has always written them (its own view-model mapper) */
  toRows: (rows: E[]) => unknown[] | Promise<unknown[]>;
  /**
   * An index MySQL must not use for this list (an optimizer hint, so a missing index only gives a warning). The back-office tables have `ix_active_saved`
   * (IsActive, CaseLastSavedOn) for the dashboard; for an "All Clients" page MySQL takes it (it believes half the rows are active) and then reads every row one by one:
   * seconds on a million rows, where a plain scan or the primary key takes a fraction of that.
   */
  avoidIndex?: string;
}

/**
 * One page: one query for both counts (`unfiltered` after the pre-filters, `total` after search and filters), one for the page's Ids, one for those rows. The page number is clamped
 * exactly like pageRows() does (a page past the end shows the last one).
 */
export async function sqlPage<E, W>(o: SqlPageOptions<E, W>): Promise<PagedResult<W>> {
  const q = o.query;
  const match = matchSql(o.spec, o.columns, q);
  const hint = (): SQL => (o.avoidIndex ? sql.raw(`/*+ NO_INDEX(${getTableName(o.table)} ${o.avoidIndex}) */ `) : sql``);
  const totalSql = match ? sql`COALESCE(SUM(CASE WHEN ${match} THEN 1 ELSE 0 END), 0)` : sql`COUNT(*)`;
  const [counts] = await rawRows<{ unfiltered: unknown; total: unknown }>(o.db,
    sql`SELECT ${hint()}COUNT(*) AS unfiltered, ${totalSql} AS total FROM ${o.table} WHERE ${o.base}`);
  const unfiltered = Number(counts?.unfiltered ?? 0), total = Number(counts?.total ?? 0);
  const { current } = pageOf(total, q.page, q.pageSize);
  if (total === 0) return { rows: [], total, unfiltered, page: current, pageSize: q.pageSize };

  const order: SQL[] = [];
  if (q.sort) {
    const c = o.columns[q.sort.key];
    if (!c) throw new Error(`${o.spec.name}: no SQL for column "${q.sort.key}"`);
    order.push(q.sort.dir === 'asc' ? sql`${c.sort} ASC` : sql`${c.sort} DESC`);
  }
  order.push(sql`${o.id} ASC`);
  // the page's Ids first (MySQL sorts Id + sort key only), then those rows (a "deferred join": sorting whole rows of a big table is much slower)
  const limit = sql.raw(String(Math.trunc(q.pageSize))), offset = sql.raw(String(Math.trunc((current - 1) * q.pageSize)));
  const ids = (await rawRows<{ id: string }>(o.db, sql`SELECT ${hint()}${o.id} AS id FROM ${o.table} WHERE ${match ? and(o.base, match) : o.base}
    ORDER BY ${sql.join(order, sql`, `)} LIMIT ${limit} OFFSET ${offset}`)).map((r) => r.id);
  const byId = new Map<string, E>();
  if (ids.length > 0) for (const row of (await o.db.select().from(o.table).where(inArray(o.id, ids))) as unknown as E[]) byId.set((row as { id: string }).id, row);
  const rows = ids.map((id) => byId.get(id)).filter((r): r is E => r !== undefined);
  return { rows: toWire<W>(await o.toRows(rows)), total, unfiltered, page: current, pageSize: q.pageSize };
}
