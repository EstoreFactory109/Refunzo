import { sql, type SQL } from 'drizzle-orm';
import { eventDaySql, type ClaimKind } from '../repositories/claimDates.js';
import { valuationLabel } from './valuation.js';
import type { OtherClaimType } from '../db/schema/entities.js';

/**
 * When Amazon accepts each kind of claim, and the status that gives a claim today.
 *
 * Amazon cut most windows from 18 months to 60 days (23 Oct 2024), pays warehouse losses itself (1 Nov 2024) and moved inbound claims to
 * 14-30 days after receipt (23 Sep 2026). Windows count from the claim's day (claimDates.ts, or the row's EventDate when the import knows it
 * better). Several windows are disputed between Amazon's announcements and its help pages (reports/Amazon FBA reimbursement logic review.md,
 * "Settle these conflicts"): those use the report's safe default, `verified: false`, and a `verifyAfterDays` where the shorter reading ends,
 * so a claim past it is still listed but marked 'verify' instead of expired. Change the numbers here once checked in Seller Central.
 *
 * Statuses: not_yet (too early to file), open, verify (past the short reading of a disputed window), expired (not counted in any total),
 * case (a case id is set: the window no longer matters). A claim without a day (lost and fee balances until their imports date them) is open.
 */
export type ClaimStatus = 'not_yet' | 'open' | 'verify' | 'expired' | 'case';
export const CLAIM_STATUSES: readonly ClaimStatus[] = ['not_yet', 'open', 'verify', 'expired', 'case'];

export interface WindowRule {
  /** first day a claim may be filed, in days after the claim's day */
  fromDays: number;
  /** last day a claim may be filed, in days after the claim's day; null = no deadline */
  untilDays: number | null;
  /** past this many days the window is disputed: still claimable by the longer reading, marked 'verify' */
  verifyAfterDays?: number;
  /** whether the window was confirmed in Seller Central (false = the research report's safe default) */
  verified: boolean;
  /** where the numbers come from */
  source: string;
}

/** The US rules, used for every marketplace without its own entry below. */
const DEFAULT_RULES: Record<ClaimKind, WindowRule> = {
  // Amazon forum, 23 Sep 2026: 14 to 30 days after the shipment is received. Older help-page text still says 9 months: 'verify' after day 30.
  shipments: { fromDays: 14, verifyAfterDays: 30, untilDays: 270, verified: false, source: 'Amazon forum 23 Sep 2026 (14-30 days) vs help page G200213130 (9 months)' },
  // 60 days from the day the loss was reported; Amazon pays most itself, so a claim waits 7 days for the automatic payment first.
  lost: { fromDays: 7, untilDays: 60, verified: true, source: 'FBA inventory reimbursement policy, 15 Oct 2025 windows' },
  damaged: { fromDays: 0, untilDays: 60, verified: true, source: 'FBA inventory reimbursement policy, 15 Oct 2025 windows' },
  disposed: { fromDays: 0, untilDays: 60, verified: true, source: 'FBA inventory reimbursement policy, 15 Oct 2025 windows' },
  missing: { fromDays: 0, untilDays: 60, verified: true, source: 'FBA inventory reimbursement policy, 15 Oct 2025 windows' },
  // a valuation dispute: 60 days from the payment (the policy text) vs 90 days from the claim (Oct 2025 post): the shorter one
  underpaid: { fromDays: 0, untilDays: 60, verified: false, source: 'policy text: 60 days after reimbursement; Oct 2025 post: 90 days from the claim' },
  // itemized fee errors: 90 days from each charge (Amazon staff forum guide)
  fee: { fromDays: 0, untilDays: 90, verified: false, source: 'Amazon staff forum guide: 90 days for itemized fee errors' },
  // BackendOtherClaims: each row's window comes from its ClaimType (OTHER_RULES below); this entry is only the fallback for an unknown type
  other: { fromDays: 0, untilDays: 90, verified: false, source: 'fallback for an unknown ClaimType' },
};

/**
 * The windows of the claim types kept in BackendOtherClaims (ClaimType). None is confirmed in Seller Central; each uses the research report's
 * safe default ("Settle these conflicts").
 */
export const OTHER_RULES: Record<OtherClaimType, WindowRule> = {
  // a refund without a return: Amazon settles it itself after 60 days; claimable until day 105 (US forum, Nov 2024 / Oct 2025) or day 120 (guides)
  returns: { fromDays: 60, untilDays: 105, verified: false, source: 'US forum Nov 2024 / Oct 2025 (45-105 days) vs guides (60-120 days): file between 60 and 105' },
  // removal order units never shipped: from 15 days after the order's last update; 75 days by the older reading, 135 by the Oct 2025 post
  removals: { fromDays: 15, verifyAfterDays: 75, untilDays: 135, verified: false, source: 'Oct 2025 post (lost 15-135 days) vs guides (15-75 days)' },
  // storage fees charged on inflated dimensions: an itemized fee error, 90 days from the charge
  storage: { fromDays: 0, untilDays: 90, verified: false, source: 'Amazon staff forum guide: 90 days for itemized fee errors' },
};
export const OTHER_CLAIM_TYPES = Object.keys(OTHER_RULES) as OtherClaimType[];

/**
 * Marketplace-specific rules (Region as stored on the rows). No Amazon.com.au source was found: Australia uses the US rules until checked.
 * Add an entry here (only the kinds that differ) once a marketplace's windows are confirmed.
 */
const REGION_RULES: Record<string, Partial<Record<ClaimKind, WindowRule>>> = {};

export function ruleFor(kind: ClaimKind, region: string | null | undefined): WindowRule {
  return REGION_RULES[(region ?? '').trim().toUpperCase()]?.[kind] ?? DEFAULT_RULES[kind];
}

/** Days of sales a fee overcharge claim counts: the fee claim window (each charge has its own 90 days). */
export function feeUnitsDays(region: string | null | undefined): number {
  return ruleFor('fee', region).untilDays ?? 90;
}

export interface ClaimWindow { claimableFrom: Date; claimVerifyAfter: Date | null; claimableUntil: Date | null }

const DAY_MS = 86_400_000;
/** midnight UTC of the day `d` falls on */
const dayOf = (d: Date): Date => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
const plusDays = (d: Date, n: number): Date => new Date(dayOf(d).getTime() + n * DAY_MS);

/** The window of a claim that happened on `eventDate`; null when the claim has no day. */
export function windowFor(kind: ClaimKind | OtherClaimType, region: string | null | undefined, eventDate: Date | null | undefined): ClaimWindow | null {
  if (!eventDate || Number.isNaN(eventDate.getTime())) return null;
  const r = (OTHER_RULES as Record<string, WindowRule>)[kind] ?? ruleFor(kind as ClaimKind, region);
  return {
    claimableFrom: plusDays(eventDate, r.fromDays),
    claimVerifyAfter: r.verifyAfterDays === undefined ? null : plusDays(eventDate, r.verifyAfterDays),
    claimableUntil: r.untilDays === null ? null : plusDays(eventDate, r.untilDays),
  };
}

export interface ClaimStatusInput {
  caseId: string | null;
  claimableFrom: Date | null;
  claimVerifyAfter: Date | null;
  claimableUntil: Date | null;
}

/** A claim's status on `today` (day precision; the twin of claimStatusSql). */
export function statusAt(c: ClaimStatusInput, today: Date): ClaimStatus {
  if (c.caseId !== null && c.caseId.trim() !== '') return 'case';
  const t = dayOf(today).getTime();
  if (c.claimableFrom && t < dayOf(c.claimableFrom).getTime()) return 'not_yet';
  if (c.claimableUntil && t > dayOf(c.claimableUntil).getTime()) return 'expired';
  if (c.claimVerifyAfter && t > dayOf(c.claimVerifyAfter).getTime()) return 'verify';
  return 'open';
}

/** The claim columns every claim table has (migration 016). */
export interface ClaimColumns extends ClaimStatusInput {
  region: string;
  eventDate: Date | null;
  claimStatus: string | null;
}

/** Sets a row's window and status from its day (an import calling it on insert / update keeps the row right before the daily sweep). */
export function stampClaim<T extends ClaimColumns>(row: T, kind: ClaimKind | OtherClaimType, eventDate: Date | null, today: Date): T {
  const w = windowFor(kind, row.region, eventDate);
  row.claimableFrom = w?.claimableFrom ?? null;
  row.claimVerifyAfter = w?.claimVerifyAfter ?? null;
  row.claimableUntil = w?.claimableUntil ?? null;
  row.claimStatus = statusAt(row, today);
  return row;
}

// ------------------------------------------------------------------ SQL twins

const ymd = (d: Date): string => dayOf(d).toISOString().slice(0, 10);
const NOT_BLANK_CASE = `(CaseId IS NOT NULL AND RTRIM(CaseId) <> '')`;

/** The status of a row on `today`, from its stored window (the twin of statusAt). */
export function claimStatusSql(today: Date): SQL {
  const d = ymd(today);
  return sql`(CASE WHEN ${sql.raw(NOT_BLANK_CASE)} THEN 'case'
    WHEN ClaimableFrom IS NOT NULL AND DATE(${d}) < DATE(ClaimableFrom) THEN 'not_yet'
    WHEN ClaimableUntil IS NOT NULL AND DATE(${d}) > DATE(ClaimableUntil) THEN 'expired'
    WHEN ClaimVerifyAfter IS NOT NULL AND DATE(${d}) > DATE(ClaimVerifyAfter) THEN 'verify'
    ELSE 'open' END)`;
}

/** The claims that count in a total: everything but expired (a row the daily run has not stamped yet counts). */
export const NOT_EXPIRED_SQL: SQL = sql.raw(`(ClaimStatus IS NULL OR ClaimStatus <> 'expired')`);

/** `day + n days` for a rule field, per marketplace: a CASE over the regions with their own rule, else the default. */
function offsetSql(kind: ClaimKind, day: SQL, pick: (r: WindowRule) => number | null | undefined): SQL {
  const at = (n: number | null | undefined): SQL => (n === null || n === undefined ? sql`NULL` : sql`DATE_ADD(DATE(${day}), INTERVAL ${sql.raw(String(n))} DAY)`);
  if (kind === 'other') { // one table, a window per ClaimType
    const whens = OTHER_CLAIM_TYPES.map((t) => sql`WHEN ClaimType = ${t} THEN ${at(pick(OTHER_RULES[t]))}`);
    return sql`(CASE ${sql.join(whens, sql` `)} ELSE ${at(pick(DEFAULT_RULES.other))} END)`;
  }
  const regions = Object.keys(REGION_RULES).filter((r) => REGION_RULES[r]![kind]);
  if (regions.length === 0) return at(pick(DEFAULT_RULES[kind]));
  const whens = regions.map((r) => sql`WHEN UPPER(TRIM(Region)) = ${r} THEN ${at(pick(REGION_RULES[r]![kind]!))}`);
  return sql`(CASE ${sql.join(whens, sql` `)} ELSE ${at(pick(DEFAULT_RULES[kind]))} END)`;
}

/** The day a row's window counts from: its EventDate, else the kind's day (claimDates.ts), else none. */
export function claimDaySql(kind: ClaimKind): SQL {
  const ev = eventDaySql(kind);
  return ev ? sql`COALESCE(EventDate, ${ev})` : sql`EventDate`;
}

/**
 * Re-stamps the window and status of one seller connection's rows in one claim table (MySQL applies the SET list left to right, so the status
 * reads the new window). `table` is a trusted table-name constant.
 */
export function sweepSql(kind: ClaimKind, table: string, personTokenId: string, today: Date): SQL {
  const day = claimDaySql(kind);
  return sql`UPDATE ${sql.raw(`\`${table}\``)} SET
      ClaimableFrom = ${offsetSql(kind, day, (r) => r.fromDays)},
      ClaimVerifyAfter = ${offsetSql(kind, day, (r) => r.verifyAfterDays)},
      ClaimableUntil = ${offsetSql(kind, day, (r) => r.untilDays)},
      ClaimStatus = ${claimStatusSql(today)}
    WHERE PersonTokenId = ${personTokenId.toLowerCase()} AND IsActive = 1`;
}

// ------------------------------------------------------------------ what the lists show

/** The words the lists show for a status (a row the daily run has not stamped yet reads as Open). */
export const CLAIM_STATUS_LABEL: Record<ClaimStatus, string> = {
  not_yet: 'Not yet', open: 'Open', verify: 'Check window', expired: 'Expired', case: 'Case filed',
};
export const claimStatusLabel = (status: string | null | undefined): string => CLAIM_STATUS_LABEL[(status ?? 'open') as ClaimStatus] ?? 'Open';

/** claimStatusLabel in SQL, for lists sorted and filtered by MySQL. */
export function claimStatusLabelSql(col: unknown): SQL {
  const whens = (Object.keys(CLAIM_STATUS_LABEL) as ClaimStatus[]).filter((k) => k !== 'open').map((k) => sql`WHEN ${k} THEN ${CLAIM_STATUS_LABEL[k]}`);
  return sql`(CASE ${col} ${sql.join(whens, sql` `)} ELSE ${CLAIM_STATUS_LABEL.open} END)`;
}

/** The claim columns every claim list carries: Claim Status (its words), Claim By (the last day to file, or null) and Valued At (what a unit is worth by). */
export function claimListFields(e: { claimStatus: string | null; claimableUntil: Date | null; valuationBasis?: string | null }): { claimStatus: string; claimableUntil: Date | null; valuation: string } {
  return { claimStatus: claimStatusLabel(e.claimStatus), claimableUntil: e.claimableUntil, valuation: valuationLabel(e.valuationBasis) };
}
