import { sql, type SQL } from 'drizzle-orm';
import type { Db } from '../db/connection.js';
import { dbNum, rawRows } from './support.js';

/**
 * Every dashboard figure of ONE Backend* case table, read in three queries instead of 4 + one per month (the customer and back-office dashboards used to send
 * 28 + 7 x months queries one after another; now 21, all at once).
 *
 * Each value is exactly what the old per-figure query returned:
 *   expected   `SELECT SUM(ExpectedAmount) WHERE base AND created`              -> CASE gives NULL outside the window, and SUM skips NULLs (NULL when nothing matches);
 *              `created` = the claim happened inside the window, or has no day (claimDates.ts)
 *   open       `SELECT COUNT(*) WHERE base AND RTRIM(CaseStatus)='Open'`: every case open now, whatever the window (QUIRKS 19, 2026-12-23: it used to need a save
 *              inside the window, so a case still open but last saved before it counted 0)
 *   reimbursed `SELECT COALESCE(SUM(COALESCE(ReimbursedAmount,0)),0) WHERE base AND saved` (only the customer success ratio uses it now)
 *   reimbursedAllTime `SELECT COALESCE(SUM(COALESCE(ReimbursedAmount,0)),0) WHERE base`: the "Total Reimbursements" box, whatever the window
 *   withCase   `SELECT COUNT(*) WHERE base AND <CaseId not blank>`: the "Total Cases" box, every case whatever the window
 *              (QUIRKS 19, 2026-12-23: both boxes used to need a save inside the window, so a seller with only older cases saw 0)
 *   months     `SELECT COALESCE(SUM(COALESCE(ReimbursedAmount,0)),0) WHERE base AND saved AND MONTH(..)=m AND YEAR(..)=y`, for every month at once (GROUP BY);
 *              a month without rows is absent and counts 0, as the old query's COALESCE gave.
 * The money sums that are shown unrounded (reimbursed, months) keep the old query's WHERE, so MySQL reads and adds the same rows in the same order as
 * before; only the counts and the expected sum (rounded to whole units by the callers) share one query. The callers still add the seven tables up in the
 * C# order (floating point addition is not associative).
 */
export interface TableFigures {
  expected: number | null;
  open: number;
  reimbursed: number;
  reimbursedAllTime: number;
  withCase: number;
  /** reimbursed amount per `${year}-${month}` (month 1-12) */
  months: Map<string, number>;
}

/** string.IsNullOrWhiteSpace(x) == false as EF translates it; RTRIM makes MySQL ignore trailing spaces like SQL Server (PARITY-QUIRK 44). */
const notBlank = (col: string): SQL => sql.raw(`(${col} IS NOT NULL AND RTRIM(${col}) <> '')`);

/** `table`: a trusted table-name constant. `base` limits the rows (client / merchant / scope / IsActive); `created` and `saved` are the two windows. */
export async function tableFigures(db: Db, table: string, base: SQL, created: SQL, saved: SQL): Promise<TableFigures> {
  const t = sql.raw(`\`${table}\``);
  const [totals, reimbursed, months] = await Promise.all([
    rawRows<{ expected: unknown; open: unknown; withCase: unknown; reimbursedAllTime: unknown }>(db, sql`
      SELECT SUM(CASE WHEN ${created} THEN ExpectedAmount END) AS expected,
             COALESCE(SUM(CASE WHEN RTRIM(CaseStatus) = 'Open' THEN 1 ELSE 0 END), 0) AS open,
             COALESCE(SUM(CASE WHEN ${notBlank('CaseId')} THEN 1 ELSE 0 END), 0) AS withCase,
             COALESCE(SUM(COALESCE(ReimbursedAmount, 0)), 0) AS reimbursedAllTime
      FROM ${t} WHERE ${base}`),
    rawRows<{ v: unknown }>(db, sql`SELECT COALESCE(SUM(COALESCE(ReimbursedAmount, 0)), 0) AS v FROM ${t} WHERE ${base} AND ${saved}`),
    rawRows<{ y: unknown; m: unknown; v: unknown }>(db, sql`
      SELECT YEAR(CaseLastSavedOn) AS y, MONTH(CaseLastSavedOn) AS m, COALESCE(SUM(COALESCE(ReimbursedAmount, 0)), 0) AS v
      FROM ${t} WHERE ${base} AND ${saved}
      GROUP BY YEAR(CaseLastSavedOn), MONTH(CaseLastSavedOn)`),
  ]);
  const r = totals[0]!;
  return {
    expected: r.expected === null || r.expected === undefined ? null : dbNum(r.expected),
    open: dbNum(r.open),
    reimbursed: dbNum(reimbursed[0]!.v),
    reimbursedAllTime: dbNum(r.reimbursedAllTime),
    withCase: dbNum(r.withCase),
    months: new Map(months.map((x) => [`${dbNum(x.y)}-${dbNum(x.m)}`, dbNum(x.v)])),
  };
}

/**
 * The figures of several tables, read in parallel, by table key. `created` (the expected-refund window) may be one condition for every table or one
 * per table: each claim kind has its own "day it happened" (claimDates.ts).
 */
export async function allTableFigures<K extends string>(
  db: Db, tables: Record<K, string>, base: SQL, created: SQL | ((key: K) => SQL), saved: SQL,
): Promise<Record<K, TableFigures>> {
  const keys = Object.keys(tables) as K[];
  const createdFor = (k: K): SQL => (typeof created === 'function' ? created(k) : created);
  const got = await Promise.all(keys.map((k) => tableFigures(db, tables[k], base, createdFor(k), saved)));
  return Object.fromEntries(keys.map((k, i) => [k, got[i]!])) as Record<K, TableFigures>;
}
