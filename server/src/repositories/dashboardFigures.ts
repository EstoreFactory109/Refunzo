import { sql, type SQL } from 'drizzle-orm';
import { NOT_EXPIRED_SQL } from '../claims/claimRules.js';
import type { Db } from '../db/connection.js';
import { toMySqlDateTime } from '../common/dates.js';
import { claimInWindow, type ClaimKind } from './claimDates.js';
import { dbNum, rawRows } from './support.js';

/**
 * Every dashboard figure of ONE Backend* case table, read in three queries instead of 4 + one per month (the customer and back-office dashboards used to send
 * 28 + 7 x months queries one after another; now 21, all at once).
 *
 * The windows (`caseWindows`): `counted` = the case was last saved inside the chosen range or was never saved (a row without a date always
 * counts, like everywhere else in the app); `charted` = the case was saved inside the range (the chart needs a month); All time = no limit.
 *   expected   `SELECT SUM(ExpectedAmount) WHERE base AND created`              -> CASE gives NULL outside the window, and SUM skips NULLs (NULL when nothing matches);
 *              `created` = the claim happened inside the window, or has no day (claimDates.ts)
 *   open       `SELECT COUNT(*) WHERE base AND RTRIM(CaseStatus)='Open'`: every case open now, whatever the range (QUIRKS 19, 2026-12-23)
 *   reimbursed `SELECT COALESCE(SUM(COALESCE(ReimbursedAmount,0)),0) WHERE base AND counted`
 *   withCase   `SELECT COUNT(*) WHERE base AND <CaseId not blank> AND counted`
 *   months     `SELECT COALESCE(SUM(COALESCE(ReimbursedAmount,0)),0) WHERE base AND charted AND MONTH(..)=m AND YEAR(..)=y`, for every month at once (GROUP BY);
 *              a month without rows is absent and counts 0, as the old query's COALESCE gave.
 * The money sums that are shown unrounded (reimbursed, months) keep the old query's WHERE, so MySQL reads and adds the same rows in the same order as
 * before; only the counts and the expected sum (rounded to whole units by the callers) share one query. The callers still add the seven tables up in the
 * C# order (floating point addition is not associative).
 */
export interface TableFigures {
  expected: number | null;
  open: number;
  reimbursed: number;
  withCase: number;
  /** reimbursed amount per `${year}-${month}` (month 1-12) */
  months: Map<string, number>;
}

/** string.IsNullOrWhiteSpace(x) == false as EF translates it; RTRIM makes MySQL ignore trailing spaces like SQL Server (PARITY-QUIRK 44). */
const notBlank = (col: string): SQL => sql.raw(`(${col} IS NOT NULL AND RTRIM(${col}) <> '')`);

/** `table`: a trusted table-name constant. `base` limits the rows (client / merchant / scope / IsActive); `created` and `cases` are the windows. */
export async function tableFigures(db: Db, table: string, base: SQL, created: SQL, cases: CaseWindows): Promise<TableFigures> {
  const t = sql.raw(`\`${table}\``);
  const [totals, reimbursed, months] = await Promise.all([
    rawRows<{ expected: unknown; open: unknown; withCase: unknown }>(db, sql`
      SELECT SUM(CASE WHEN ${created} THEN ExpectedAmount END) AS expected,
             COALESCE(SUM(CASE WHEN RTRIM(CaseStatus) = 'Open' THEN 1 ELSE 0 END), 0) AS open,
             COALESCE(SUM(CASE WHEN ${notBlank('CaseId')} AND ${cases.counted} THEN 1 ELSE 0 END), 0) AS withCase
      FROM ${t} WHERE ${base}`),
    rawRows<{ v: unknown }>(db, sql`SELECT COALESCE(SUM(COALESCE(ReimbursedAmount, 0)), 0) AS v FROM ${t} WHERE ${base} AND ${cases.counted}`),
    rawRows<{ y: unknown; m: unknown; v: unknown }>(db, sql`
      SELECT YEAR(CaseLastSavedOn) AS y, MONTH(CaseLastSavedOn) AS m, COALESCE(SUM(COALESCE(ReimbursedAmount, 0)), 0) AS v
      FROM ${t} WHERE ${base} AND ${cases.charted}
      GROUP BY YEAR(CaseLastSavedOn), MONTH(CaseLastSavedOn)`),
  ]);
  const r = totals[0]!;
  return {
    expected: r.expected === null || r.expected === undefined ? null : dbNum(r.expected),
    open: dbNum(r.open),
    reimbursed: dbNum(reimbursed[0]!.v),
    withCase: dbNum(r.withCase),
    months: new Map(months.map((x) => [`${dbNum(x.y)}-${dbNum(x.m)}`, dbNum(x.v)])),
  };
}

/**
 * The figures of several tables, read in parallel, by table key. `created` (the expected-refund window) may be one condition for every table or one
 * per table: each claim kind has its own "day it happened" (claimDates.ts).
 */
export async function allTableFigures<K extends string>(
  db: Db, tables: Record<K, string>, base: SQL, created: SQL | ((key: K) => SQL), cases: CaseWindows,
): Promise<Record<K, TableFigures>> {
  const keys = Object.keys(tables) as K[];
  const createdFor = (k: K): SQL => (typeof created === 'function' ? created(k) : created);
  const got = await Promise.all(keys.map((k) => tableFigures(db, tables[k], base, createdFor(k), cases)));
  return Object.fromEntries(keys.map((k, i) => [k, got[i]!])) as Record<K, TableFigures>;
}

/** A dashboard's chosen days as MySQL datetimes; null = All time. */
export interface DashboardWindow {
  start: string;
  end: string;
}

/** The request's dates: both given = that range; either left out (null) = All time. */
export function dashboardWindow(startDate: Date | null, endDate: Date | null): DashboardWindow | null {
  return startDate && endDate ? { start: toMySqlDateTime(startDate), end: toMySqlDateTime(endDate) } : null;
}

/** See the top of this file. */
export interface CaseWindows {
  counted: SQL;
  charted: SQL;
}

export function caseWindows(w: DashboardWindow | null): CaseWindows {
  if (w === null) return { counted: sql`1 = 1`, charted: sql`CaseLastSavedOn IS NOT NULL` };
  const inside = sql`CaseLastSavedOn >= ${w.start} AND CaseLastSavedOn <= ${w.end}`;
  return { counted: sql`(CaseLastSavedOn IS NULL OR (${inside}))`, charted: sql`CaseLastSavedOn IS NOT NULL AND ${inside}` };
}

/** The claims that count for Expected Refund (claimDates.ts); All time = every claim. Expired claims (claimRules.ts) never count. */
export function createdWindow(kind: ClaimKind, w: DashboardWindow | null): SQL {
  return w === null ? NOT_EXPIRED_SQL : sql`${NOT_EXPIRED_SQL} AND ${claimInWindow(kind, w.start, w.end)}`;
}

/**
 * The chart's months, in order. A range: every calendar month from its first to its last day (a start month after the end month in the same year
 * gives none). All time: from the first month with a saved case to the current month (`now`, or the last month with data if that is later);
 * just the current month when nothing was ever saved.
 */
export function chartMonths(startDate: Date | null, endDate: Date | null, figures: Record<string, TableFigures>, now: Date): { y: number; m: number }[] {
  let sy: number, sm: number, ey: number, em: number;
  if (startDate && endDate) {
    sy = startDate.getUTCFullYear(); sm = startDate.getUTCMonth() + 1; ey = endDate.getUTCFullYear(); em = endDate.getUTCMonth() + 1;
  } else {
    ey = now.getUTCFullYear(); em = now.getUTCMonth() + 1; sy = ey; sm = em;
    for (const f of Object.values(figures)) {
      for (const key of f.months.keys()) {
        const [y, m] = key.split('-').map(Number) as [number, number];
        if (y * 12 + m < sy * 12 + sm) { sy = y; sm = m; }
        if (y * 12 + m > ey * 12 + em) { ey = y; em = m; }
      }
    }
  }
  const out: { y: number; m: number }[] = [];
  for (let y = sy; y <= ey; y++) {
    const mStart = y === sy ? sm : 1;
    const mEnd = y === ey ? em : 12;
    for (let m = mStart; m <= mEnd; m++) out.push({ y, m });
  }
  return out;
}
