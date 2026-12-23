import { sql, type SQL } from 'drizzle-orm';

/**
 * The day a claim happened, one rule for every reader (the customer and back-office dashboards, and eStore Factory's reimbursements read),
 * so the same dates give the same money everywhere, whenever the seller connected.
 *
 *   damaged / disposed / missing  the ledger event's DateAndTime
 *   underpaid                     the reimbursement's ReimbursedDate
 *   shipments                     the date in the shipment's name, "FBA ASDN (10/19/2026 19:34)-TCY1": month/day in the US, Canada, Mexico and
 *                                 Brazil, day/month elsewhere; a first or second number above 12 settles it either way (SellerQI's rule, ShipmentValue.js)
 *   lost / fee                    none: each row is a running balance per product (lost minus found minus reimbursed over the whole ledger), not an event
 *   other                         the EventDate its detector sets (refund day, removal order update, storage fee charge)
 *
 * A claim without a day (lost, fees, a shipment whose name has no date) is an open balance: it counts in every window.
 */
export type ClaimKind = 'shipments' | 'lost' | 'damaged' | 'disposed' | 'missing' | 'underpaid' | 'fee' | 'other';

/** Marketplaces whose Seller Central writes dates month first. */
export const MONTH_FIRST_REGIONS = ['USA', 'CAN', 'MEX', 'BRA'] as const;

// "10/19/2026" out of "FBA ASDN (10/19/2026 19:34)-TCY1"; NULL when the name has no such date.
const NAME_DATE = "SUBSTRING(REGEXP_SUBSTR(ShipmentName, '\\\\(([0-9]{1,2})/([0-9]{1,2})/([0-9]{2,4})\\\\b'), 2)";
const A = `CAST(SUBSTRING_INDEX(${NAME_DATE}, '/', 1) AS UNSIGNED)`;
const B = `CAST(SUBSTRING_INDEX(SUBSTRING_INDEX(${NAME_DATE}, '/', 2), '/', -1) AS UNSIGNED)`;
const Y0 = `CAST(SUBSTRING_INDEX(${NAME_DATE}, '/', -1) AS UNSIGNED)`;
const Y = `(CASE WHEN ${Y0} < 100 THEN ${Y0} + 2000 ELSE ${Y0} END)`;
const MONTH_FIRST = `(TRIM(Region) IN (${MONTH_FIRST_REGIONS.map((r) => `'${r}'`).join(', ')}))`;
const MONTH = `(CASE WHEN ${A} > 12 THEN ${B} WHEN ${B} > 12 THEN ${A} WHEN ${MONTH_FIRST} THEN ${A} ELSE ${B} END)`;
const DAY = `(CASE WHEN ${A} > 12 THEN ${A} WHEN ${B} > 12 THEN ${B} WHEN ${MONTH_FIRST} THEN ${B} ELSE ${A} END)`;
/** The shipment's day as a DATE, or NULL. Exported for tests. */
export const SHIPMENT_DAY_SQL =
  `(CASE WHEN ${NAME_DATE} IS NULL OR ${MONTH} < 1 OR ${MONTH} > 12 OR ${DAY} < 1 OR ${DAY} > 31 OR ${Y} < 1990 THEN NULL` +
  ` ELSE STR_TO_DATE(CONCAT(${Y}, '-', ${MONTH}, '-', ${DAY}), '%Y-%m-%d') END)`;

const NAME_DATE_RE = /\((\d{1,2})\/(\d{1,2})\/(\d{2,4})\b/;

/**
 * `SHIPMENT_DAY_SQL` in JavaScript, for lists filtered in memory: the shipment's day as `YYYY-MM-DD`, or null when its name has no usable date.
 * Locked to the SQL by `test/repositories/claimDates.test.ts`.
 */
export function shipmentDay(name: string | null | undefined, region: string | null | undefined): string | null {
  const m = NAME_DATE_RE.exec(name ?? '');
  if (!m) return null;
  const a = Number(m[1]), b = Number(m[2]), y0 = Number(m[3]);
  const y = y0 < 100 ? y0 + 2000 : y0;
  const monthFirst = (MONTH_FIRST_REGIONS as readonly string[]).includes((region ?? '').trim());
  const month = a > 12 ? b : b > 12 ? a : monthFirst ? a : b;
  const day = a > 12 ? a : b > 12 ? b : monthFirst ? b : a;
  if (month < 1 || month > 12 || day < 1 || day > 31 || y < 1990) return null;
  const d = new Date(Date.UTC(y, month - 1, day));
  // a day the month does not have (31 April) is no date, as STR_TO_DATE gives NULL for it
  if (d.getUTCFullYear() !== y || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return `${String(y).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

const EVENT_SQL: Record<ClaimKind, string | null> = {
  shipments: SHIPMENT_DAY_SQL,
  lost: null,
  damaged: 'DATE(DateAndTime)',
  disposed: 'DATE(DateAndTime)',
  missing: 'DATE(DateAndTime)',
  underpaid: 'DATE(ReimbursedDate)',
  fee: null,
  other: 'DATE(EventDate)',
};

/** The claim's day as a DATE expression (NULL = no day), or null when the kind never has one. */
export function eventDaySql(kind: ClaimKind): SQL | null {
  const e = EVENT_SQL[kind];
  return e ? sql.raw(e) : null;
}

/**
 * Whether a claim counts for [start, end] (MySQL datetimes, both included): its day falls inside, or it has no day (an open balance).
 */
export function claimInWindow(kind: ClaimKind, start: string, end: string): SQL {
  const e = eventDaySql(kind);
  if (!e) return sql`1 = 1`;
  // BETWEEN is NULL for a claim without a day, which COALESCE turns into "counts". The day is written once, not three times: MySQL does not
  // reuse it, and a shipment's day reads the name ~40 times (1.8 s -> 0.75 s over every client's shipments).
  return sql`COALESCE((${e}) BETWEEN DATE(${start}) AND DATE(${end}), TRUE)`;
}
