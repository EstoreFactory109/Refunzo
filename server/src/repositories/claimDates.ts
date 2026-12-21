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
 *
 * A claim without a day (lost, fees, a shipment whose name has no date) is an open balance: it counts in every window.
 */
export type ClaimKind = 'shipments' | 'lost' | 'damaged' | 'disposed' | 'missing' | 'underpaid' | 'fee';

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

const EVENT_SQL: Record<ClaimKind, string | null> = {
  shipments: SHIPMENT_DAY_SQL,
  lost: null,
  damaged: 'DATE(DateAndTime)',
  disposed: 'DATE(DateAndTime)',
  missing: 'DATE(DateAndTime)',
  underpaid: 'DATE(ReimbursedDate)',
  fee: null,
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
  return sql`((${e}) IS NULL OR ((${e}) >= DATE(${start}) AND (${e}) <= DATE(${end})))`;
}
