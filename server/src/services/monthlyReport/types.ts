/**
 * The monthly client report: everything the PDF and the e-mail show, gathered once by MonthlyReportRepository.buildMonthlyReport.
 * Money is never added across currencies: every amount is a list of { currency, amount }, one entry per currency, largest first.
 */

export interface Money {
  currency: string;
  amount: number;
}

/** The eight kinds of claim, in the order the portal lists them (CasesGridViewModel.caseType). */
export const CLAIM_TYPES = [
  { key: 'shipments', type: 1, label: 'Inbound shipments' },
  { key: 'lost', type: 2, label: 'Lost inventory' },
  { key: 'damaged', type: 3, label: 'Damaged inventory' },
  { key: 'disposed', type: 6, label: 'Disposed inventory' },
  { key: 'missing', type: 7, label: 'Missing inventory' },
  { key: 'underpaid', type: 4, label: 'Underpaid reimbursements' },
  { key: 'fee', type: 5, label: 'FBA fee overcharges' },
  { key: 'other', type: 8, label: 'Returns, removals and storage fees' },
] as const;
export type ClaimKey = (typeof CLAIM_TYPES)[number]['key'];

export interface ReportPeriod {
  /** First day of the month, 00:00 (naive, APP_TZ). */
  start: Date;
  /** First day of the next month, 00:00: the period is [start, end). */
  end: Date;
  /** "2026-11" */
  key: string;
  /** "November 2026" */
  label: string;
}

export interface MarketplaceStatus {
  personTokenId: string;
  sellerName: string;
  sellerPartnerId: string;
  region: string;
  /** "Amazon.com", or the region code when the region is unknown */
  marketplace: string;
  currency: string;
  connectedOn: Date | null;
  /** 'ok' | 'reconnect' (the Amazon authorisation stopped working) | 'no_access' (Amazon refuses the reports) */
  health: 'ok' | 'reconnect' | 'no_access';
  lastRefresh: Date | null;
  listings: number;
  shipments: number;
}

export interface AmazonMonthRow {
  personTokenId: string;
  sellerName: string;
  marketplace: string;
  currency: string;
  /** null = Amazon's report for the month has not been stored yet */
  amount: number | null;
  units: number | null;
}

export interface WorkByType {
  key: ClaimKey;
  label: string;
  /** cases our team filed for the first time this month */
  opened: number;
  /** cases resolved this month */
  resolved: number;
  /** distinct cases our team saved at least once this month (opened, updated or resolved) */
  worked: number;
  /** amount recorded on the cases resolved this month */
  recovered: Money[];
}

export interface PipelineByType {
  key: ClaimKey;
  label: string;
  /** filed, waiting on Amazon (status Open or Pending) */
  openCount: number;
  openExpected: Money[];
  /** found by the audit, not claimed yet */
  unfiledCount: number;
  unfiledExpected: Money[];
  /** found by the audit this month */
  newCount: number;
  newExpected: Money[];
}

export interface CaseRow {
  caseId: string;
  type: string;
  marketplace: string;
  status: string;
  currency: string;
  expected: number;
  reimbursed: number;
  lastUpdated: Date;
}

export interface MonthlyReportData {
  person: { id: string; name: string; email: string };
  period: ReportPeriod;
  generatedOn: Date;
  /** the currency most of the client's marketplaces use: the one the tiles and the chart are in */
  mainCurrency: string;
  marketplaces: MarketplaceStatus[];
  amazon: {
    rows: AmazonMonthRow[];
    totals: Money[];
    units: number;
    /** marketplaces whose report for the month is not in yet */
    pending: number;
  };
  work: {
    byType: WorkByType[];
    opened: number;
    resolved: number;
    worked: number;
    recovered: Money[];
    tickets: { opened: number; closed: number };
  };
  pipeline: {
    byType: PipelineByType[];
    openCount: number;
    openExpected: Money[];
    unfiledCount: number;
    unfiledExpected: Money[];
    newCount: number;
    newExpected: Money[];
  };
  lifetime: {
    /** every amount our team has recorded on a case */
    recovered: Money[];
    casesFiled: number;
    casesResolved: number;
    /** reimbursed / expected over the resolved cases in the main currency, as a whole percentage; null when nothing is resolved yet */
    recoveryRate: number | null;
  };
  /** Amazon's monthly figure for the last six months, main currency only; null = no report for that month */
  trend: { currency: string; months: { label: string; value: number | null }[] };
  cases: { rows: CaseRow[]; total: number };
}

/** Rows of the case table in the PDF; the rest are on the portal's Cases page. */
export const MAX_CASE_ROWS = 40;
