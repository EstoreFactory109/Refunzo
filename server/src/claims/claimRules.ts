import { sql, type SQL } from 'drizzle-orm';
import { eventDaySql, type ClaimKind } from '../repositories/claimDates.js';
import { valuationLabel } from './valuation.js';
import type { OtherClaimType } from '../db/schema/entities.js';

/**
 * When Amazon accepts each kind of claim, and the status that gives a claim today.
 *
 * Amazon cut most windows from 18 months to 60 days (23 Oct 2024) and pays warehouse losses itself (1 Nov 2024). Windows count from the
 * claim's day (claimDates.ts, or the row's EventDate when the import knows it better). Each marketplace has its own rule set (USA, AUS; the
 * final rules spec of 24 Dec 2026); every rule carries the spec's status (confirmed / secondary / heuristic / open), and `verified` means
 * confirmed on an Amazon page. Other marketplaces get the US numbers marked open. A rule may set `verifyAfterDays` where a disputed window's shorter reading ends: a claim past it is still listed but
 * marked 'verify' instead of expired (no rule needs it since the 24 Dec 2026 check).
 *
 * Statuses: not_yet (too early to file), open, verify (past the short reading of a disputed window), expired (not counted in any total),
 * case (a case id is set: the window no longer matters). A claim without a day (lost and fee balances until their imports date them) is open.
 */
export type ClaimStatus = 'not_yet' | 'open' | 'verify' | 'expired' | 'case';
export const CLAIM_STATUSES: readonly ClaimStatus[] = ['not_yet', 'open', 'verify', 'expired', 'case'];

/**
 * How firm a rule is (the final rules spec, 24 Dec 2026): confirmed = stated on an Amazon help page; secondary = an Amazon announcement,
 * forum post or policy summary; heuristic = Refunzo's own choice; open = not checked for this marketplace yet.
 */
export type RuleStatus = 'confirmed' | 'secondary' | 'heuristic' | 'open';
export const RULE_STATUS_LABEL: Record<RuleStatus, string> = { confirmed: 'Confirmed', secondary: 'Secondary', heuristic: 'Estimate', open: 'Unconfirmed' };

export interface WindowRule {
  /** first day a claim may be filed, in days after the claim's day */
  fromDays: number;
  /** last day a claim may be filed, in days after the claim's day; null = no deadline */
  untilDays: number | null;
  /** past this many days the window is disputed: still claimable by the longer reading, marked 'verify' */
  verifyAfterDays?: number;
  /** how firm the rule is (the spec's status tag) */
  status: RuleStatus;
  /** a warning the lists show next to every claim of this kind (e.g. disposals Amazon often refuses) */
  confidence?: string;
  /** where the numbers come from */
  source: string;
}
/** A rule as callers get it: `verified` = confirmed on an Amazon page. */
export type MarketRule = WindowRule & { verified: boolean };

/** Every kind a window exists for: the claim tables, and each ClaimType of BackendOtherClaims. */
export type RuleKind = ClaimKind | OtherClaimType;
type RuleSet = Record<RuleKind, WindowRule>;

const FC_US = 'Fulfillment center operations claims, GGEV4254LJJ9BAEG (60 days from the date in the Inventory Ledger)';
const DISPOSAL_CONFIDENCE = 'Likely denied: confirm it was Amazon\'s error';

/** The US rules (spec section 1-3). Other marketplaces without their own set use these, marked 'open' (ruleFor). */
const US: RuleSet = {
  // nine months (270 days, the short end) from the verified delivery; one claim per shipment. Amazon opens a claim when the shipment is
  // "eligible for investigation", which the API does not give: 14 days (Amazon's Sep 2026 post) stand in for it
  shipments: { fromDays: 14, untilDays: 270, status: 'confirmed', source: 'Shipment to Amazon claims, GEYPWTSQRTXXXMVB (nine months from delivery); Amazon opens a claim when the shipment shows "eligible for investigation", which the API does not give: the 14-day start is a fallback' },
  // Amazon pays most lost units itself: a lost claim waits 7 days for that payment first (Refunzo's wait, not Amazon's)
  lost: { fromDays: 7, untilDays: 60, status: 'confirmed', source: `${FC_US}; the 7-day wait is Refunzo's` },
  damaged: { fromDays: 0, untilDays: 60, status: 'confirmed', source: FC_US },
  // the window is Amazon's; whether a disposal is claimable rests on policy summaries (spec section 2), so every one is flagged
  disposed: { fromDays: 0, untilDays: 60, status: 'secondary', confidence: DISPOSAL_CONFIDENCE, source: `${FC_US}; eligibility from policy summaries` },
  missing: { fromDays: 0, untilDays: 60, status: 'confirmed', source: FC_US },
  // 60 days after the reimbursement: Amazon states it for customer-return payments, applied to every reason as the safe reading
  underpaid: { fromDays: 0, untilDays: 60, status: 'secondary', source: 'policy G200213130: 60 days after a customer-return reimbursement, applied to all' },
  // weight / dimension fee errors: 90 days from each charge
  fee: { fromDays: 0, untilDays: 90, status: 'confirmed', source: 'FBA fees reimbursement policy, weight and dimensions, GGL7U4JFSDXUTQAJ: 90 days from the charge' },
  other: { fromDays: 0, untilDays: 90, status: 'open', source: 'fallback for an unknown ClaimType' },
  returns: { fromDays: 60, untilDays: 120, status: 'confirmed', source: 'Customer return claims, G9N934L7Y4SFWPJ4 (60-120 days after the refund or replacement)' },
  // removal units lost in transit: within 75 days of the removal shipment's creation (counted from the order's request date, which can only
  // end early); detectRemovals lists a claim only 15 days after the order's last update ("after the last confirmed movement")
  removals: { fromDays: 15, untilDays: 75, status: 'confirmed', source: 'Removal claims, G9ZB3H4DP4H72U6R (15 days after last movement, 75 days from shipment creation)' },
  // GGL7U4JFSDXUTQAJ's 90 days covers FBA fees and says it "does not apply to other fee reimbursements": nothing on Amazon's pages names storage
  storage: { fromDays: 0, untilDays: 90, status: 'open', source: 'no storage-specific deadline on Amazon\'s pages: the 90 days of the FBA fee policy (GGL7U4JFSDXUTQAJ)' },
  // units the seller reports as arrived damaged or wrongly graded (RemovalProblems): the day is the day received (spec US-10)
  removal_damaged: { fromDays: 0, untilDays: 60, status: 'confirmed', source: 'Removal claims, G9ZB3H4DP4H72U6R: damaged units, within 60 days after delivery' },
  removal_grading: { fromDays: 0, untilDays: 60, status: 'confirmed', source: 'Removal claims, G9ZB3H4DP4H72U6R: grading errors, within 60 days after delivery' },
};

const AU_NOTICE = 'Amazon.com.au claim windows announcement (effective 15 Oct 2025)';
/** The Australian rules (spec section 4). Never filled in from the US set: a kind without an Australian source is 'open'. */
const AU: RuleSet = {
  shipments: { fromDays: 14, untilDays: 180, status: 'confirmed', source: 'AU Shipments to Amazon, GEYPWTSQRTXXXMVB: 6 months from verified delivery; opens at "eligible for investigation" (not in the API): the 14-day start is a fallback' },
  lost: { fromDays: 7, untilDays: 60, status: 'confirmed', source: `${AU_NOTICE}: 60 days from the reported date; the 7-day wait is Refunzo's` },
  damaged: { fromDays: 0, untilDays: 60, status: 'confirmed', source: `${AU_NOTICE}: 60 days from the reported date` },
  disposed: { fromDays: 0, untilDays: 60, status: 'secondary', confidence: DISPOSAL_CONFIDENCE, source: `${AU_NOTICE}: 60 days; eligibility from policy summaries` },
  missing: { fromDays: 0, untilDays: 60, status: 'confirmed', source: `${AU_NOTICE}: 60 days from the reported date` },
  // 90 days from the original reimbursement, which is the payment Refunzo counts from
  underpaid: { fromDays: 0, untilDays: 90, status: 'confirmed', source: 'AU FBA inventory reimbursement policy, G200213130: re-evaluation within 90 days of the original reimbursement' },
  fee: { fromDays: 0, untilDays: 90, status: 'confirmed', source: 'AU Seller Central GGL7U4JFSDXUTQAJ: fulfilment fee overcharges, 90 days from the charge' },
  other: { fromDays: 0, untilDays: 90, status: 'open', source: 'fallback for an unknown ClaimType' },
  returns: { fromDays: 45, untilDays: 105, status: 'confirmed', source: `${AU_NOTICE} and the AU policy page: 45-105 days after the refund or replacement` },
  removals: { fromDays: 15, untilDays: 135, status: 'confirmed', source: `${AU_NOTICE}: removal lost, 15-135 days from shipment creation` },
  storage: { fromDays: 0, untilDays: 90, status: 'open', source: 'no storage-specific deadline on Amazon\'s AU pages: the 90 days of the fee policy (GGL7U4JFSDXUTQAJ)' },
  // spec AU-4 / AU-5: damaged counts from the delivery (day received), grading from the removal date (the order's request date)
  removal_damaged: { fromDays: 0, untilDays: 120, status: 'confirmed', source: `${AU_NOTICE}: removal damaged, 0-120 days from delivery` },
  removal_grading: { fromDays: 0, untilDays: 120, status: 'confirmed', source: `${AU_NOTICE}: removal grading, 0-120 days from the removal date` },
};

/** The marketplaces with their own rules (Region as stored on the rows). */
export const RULE_SETS: Record<'USA' | 'AUS', RuleSet> = { USA: US, AUS: AU };
const OTHER_TYPES: OtherClaimType[] = ['returns', 'removals', 'storage', 'removal_damaged', 'removal_grading'];
export const OTHER_CLAIM_TYPES = OTHER_TYPES;

const setOf = (region: string | null | undefined): { set: RuleSet; own: boolean; key: string } => {
  const key = (region ?? '').trim().toUpperCase();
  const own = (RULE_SETS as Record<string, RuleSet>)[key];
  return own ? { set: own, own: true, key } : { set: US, own: false, key };
};

/**
 * The rule of a kind in a marketplace. USA and AUS have their own sets; any other marketplace gets the US numbers marked 'open' (the user's
 * decision, 24 Dec 2026: the US rules, unconfirmed). A row without a region is treated as US.
 */
export function ruleFor(kind: RuleKind, region: string | null | undefined): MarketRule {
  const { set, own, key } = setOf(region);
  const r = set[kind] ?? set.other;
  if (own || key === '') return { ...r, verified: r.status === 'confirmed' };
  return { ...r, status: 'open', verified: false, source: `${r.source} (US rule, not confirmed for ${key})` };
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
export function windowFor(kind: RuleKind, region: string | null | undefined, eventDate: Date | null | undefined): ClaimWindow | null {
  if (!eventDate || Number.isNaN(eventDate.getTime())) return null;
  const r = ruleFor(kind, region);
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
export function stampClaim<T extends ClaimColumns>(row: T, kind: RuleKind, eventDate: Date | null, today: Date): T {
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

/** `day + n days` for a rule field, per marketplace: AUS rows take the Australian set, every other row the US numbers. */
function offsetSql(kind: ClaimKind, day: SQL, pick: (r: WindowRule) => number | null | undefined): SQL {
  const at = (n: number | null | undefined): SQL => (n === null || n === undefined ? sql`NULL` : sql`DATE_ADD(DATE(${day}), INTERVAL ${sql.raw(String(n))} DAY)`);
  const forSet = (set: RuleSet): SQL => {
    if (kind !== 'other') return at(pick(set[kind]));
    const whens = OTHER_TYPES.map((t) => sql`WHEN ClaimType = ${t} THEN ${at(pick(set[t]))}`); // one table, a window per ClaimType
    return sql`(CASE ${sql.join(whens, sql` `)} ELSE ${at(pick(set.other))} END)`;
  };
  return sql`(CASE WHEN UPPER(TRIM(Region)) = 'AUS' THEN ${forSet(AU)} ELSE ${forSet(US)} END)`;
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
  const from = offsetSql(kind, day, (r) => r.fromDays);
  // inbound: a team member who saw "Eligible for investigation" in Seller Central (EligibleCheckedOn, migration 022) opens the claim that
  // day, even before the 14-day fallback; MySQL sets the columns left to right, so ClaimStatus below sees this ClaimableFrom
  const claimableFrom = kind === 'shipments'
    ? sql`(CASE WHEN EligibleCheckedOn IS NULL THEN ${from} ELSE LEAST(COALESCE(${from}, DATE(EligibleCheckedOn)), DATE(EligibleCheckedOn)) END)`
    : from;
  return sql`UPDATE ${sql.raw(`\`${table}\``)} SET
      ClaimableFrom = ${claimableFrom},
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

/** What a list says about the rule behind a row: its status (Confirmed / Secondary / Estimate / Unconfirmed) and any warning (spec section 5). */
export function ruleOfRow(kind: ClaimKind, region: string | null | undefined, claimType?: string | null): { rule: string; ruleNote: string } {
  const k: RuleKind = kind === 'other' ? ((OTHER_TYPES as string[]).includes(claimType ?? '') ? (claimType as OtherClaimType) : 'other') : kind;
  const r = ruleFor(k, region);
  return { rule: RULE_STATUS_LABEL[r.status], ruleNote: r.confidence ?? '' };
}

/** Whole days from `today` to the last day to file (negative once it has passed); null without a deadline. */
export function daysLeft(claimableUntil: Date | null | undefined, today: Date): number | null {
  if (!claimableUntil) return null;
  return Math.round((dayOf(claimableUntil).getTime() - dayOf(today).getTime()) / DAY_MS);
}

/** ruleOfRow's label in SQL: AUS rows the Australian set, USA (or blank) rows the US set, any other marketplace Unconfirmed. */
export function ruleLabelSql(kind: ClaimKind): SQL {
  const label = (r: WindowRule) => sql`${RULE_STATUS_LABEL[r.status]}`;
  const forSet = (set: RuleSet): SQL => {
    if (kind !== 'other') return label(set[kind]);
    const whens = OTHER_TYPES.map((t) => sql`WHEN ClaimType = ${t} THEN ${label(set[t])}`);
    return sql`(CASE ${sql.join(whens, sql` `)} ELSE ${label(set.other)} END)`;
  };
  return sql`(CASE WHEN UPPER(TRIM(COALESCE(Region, ''))) = 'AUS' THEN ${forSet(AU)}
    WHEN UPPER(TRIM(COALESCE(Region, ''))) IN ('USA', '') THEN ${forSet(US)} ELSE ${RULE_STATUS_LABEL.open} END)`;
}

/** daysLeft in SQL. */
export function daysLeftSql(today: Date): SQL {
  return sql`DATEDIFF(DATE(ClaimableUntil), DATE(${ymd(today)}))`;
}

/**
 * The claim columns every claim list carries: Claim Status (its words), Claim By (the last day to file, or null), Days Left, Rule (how sure
 * the rule is) and Valued At (what a unit is worth by). ruleNote is the rule's warning, shown with it (disposals: likely denied).
 */
export function claimListFields(
  e: { claimStatus: string | null; claimableUntil: Date | null; valuationBasis?: string | null; region?: string | null; claimType?: string | null },
  kind: ClaimKind, today: Date,
): { claimStatus: string; claimableUntil: Date | null; daysLeft: number | null; rule: string; ruleNote: string; valuation: string } {
  return {
    claimStatus: claimStatusLabel(e.claimStatus), claimableUntil: e.claimableUntil, daysLeft: daysLeft(e.claimableUntil, today),
    ...ruleOfRow(kind, e.region, e.claimType), valuation: valuationLabel(e.valuationBasis),
  };
}
