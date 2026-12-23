import { and, eq, sql, type SQL } from 'drizzle-orm';
import { guidEq, newGuid } from '../common/guid.js';
import { isNullOrWhiteSpace, listAt, splitString, dotnetTrim } from '../common/dotnetString.js';
import { convertToDouble } from '../common/dotnetParse.js';
import { addDays, addMonths, formatMMMCommaYyyy, timeSpanDays, todayNaive, toMySqlDateTime } from '../common/dates.js';
import { roundAwayFromZero, roundHalfEven, truncToInt } from '../common/dotnetMath.js';
import { CommonRepository } from '../db/commonRepository.js';
import { ZERO_GUID } from '../db/csharpDefaults.js';
import { reports } from '../db/schema/tables.js';
import { tableMeta } from '../db/schema/meta.js';
import { newReports, type PersonTokens, type Reports } from '../db/schema/entities.js';
import {
  newCasesGridViewModel, newClientEmailCasesSummary, newDashboardDataViewModel, newReportsGridViewModel,
  type CasesGridViewModel, type ClientEmailCasesSummary, type DashboardDataRequestModel, type DashboardDataViewModel, type ReportsGridViewModel,
} from '../models/viewModels.js';
import { dbDate, dbNum, rawRows, type RepoDeps } from './support.js';
import { allTableFigures } from './dashboardFigures.js';
import { claimInWindow } from './claimDates.js';
import { NEW_LINE, splitLines } from './importSupport.js';
import type { Repositories } from './index.js';

const T = {
  shipments: tableMeta.backendShipments.table,
  lost: tableMeta.backendLostInventory.table,
  damaged: tableMeta.backendDamagedInventory.table,
  disposed: tableMeta.backendDisposedInventory.table,
  missing: tableMeta.backendMissingInventory.table,
  underpaid: tableMeta.backendUnderpaid.table,
  fee: tableMeta.backendFees.table,
} as const;
type TableKey = keyof typeof T;
const id = (name: string): SQL => sql.raw(`\`${name}\``); // table names are the trusted constants above
/** string.IsNullOrWhiteSpace(x) == false as EF translates it (`x IS NOT NULL AND x <> N''`); RTRIM makes MySQL ignore trailing spaces like SQL Server (PARITY-QUIRK 44). */
const notBlank = (col: string): SQL => sql.raw(`(${col} IS NOT NULL AND RTRIM(${col}) <> '')`);

/** The per-section table order of the C# sums: floating point addition is not associative, so the order is part of the contract. */
const ORDER_MAIN: TableKey[] = ['shipments', 'lost', 'damaged', 'disposed', 'missing', 'underpaid', 'fee'];
const ORDER_CASES_AND_MONTHS: TableKey[] = ['shipments', 'lost', 'damaged', 'missing', 'disposed', 'underpaid', 'fee'];

/** ReportsDatabase */
export class ReportsRepository extends CommonRepository<Reports> {
  constructor(private readonly deps: RepoDeps, private readonly repos: Repositories) {
    super(deps.db, reports, tableMeta.reports, { now: deps.now });
  }

  /** `(StartDate - startDate).Days` and `(EndDate - endDate).Days` must both be 0, i.e. less than a whole day apart in either direction. */
  async checkIfReportExists(reportName: string, startDate: Date, endDate: Date, token: PersonTokens): Promise<boolean> {
    const rows = await this.get((r) => r.isActive === true && r.reportName.toLowerCase() === reportName.toLowerCase()
      && timeSpanDays(r.startDate, startDate) < 1 && timeSpanDays(r.startDate, startDate) > -1
      && timeSpanDays(r.endDate, endDate) < 1 && timeSpanDays(r.endDate, endDate) > -1
      && guidEq(r.personId, token.personId) && guidEq(r.personTokenId, token.id),
    and(eq(reports.personTokenId, token.id.toLowerCase()), eq(reports.isActive, true)));
    return rows.length > 0;
  }

  /**
   * FBA reimbursements report: keeps only the rows whose case id belongs to one of this token's cases (union over the seven Backend tables, an
   * in-memory ordinal `Contains`), stores them as a CSV file and records the totals. The CSV is written before the row is inserted and the file is
   * never cleaned up on failure. PARITY-QUIRK(16): `ReportData` holds the relative path (forward slash), and the API later returns the path text
   * itself as the "report data" (see GetReportsData).
   */
  /**
   * eStore Factory commission (src/esf/usage.ts): the monthly 'FBA Reimbursements' rows of people eStore Factory bills (Persons.SfUserId
   * set), created since `since`. TotalReimbursedAmount already counts only the cases Refunzo filed.
   */
  async reimbursementReportsForEsf(since: Date): Promise<{ id: string; region: string; startDate: Date; amount: number; sfUserId: string }[]> {
    const rows = await rawRows<{ Id: string; Region: string; StartDate: Date | string; Amount: number | string | null; SfUserId: string }>(this.deps.db, sql`
      SELECT r.Id, r.Region, r.StartDate, r.TotalReimbursedAmount AS Amount, p.SfUserId
      FROM Reports r INNER JOIN Persons p ON p.Id = r.PersonId
      WHERE r.ReportName = 'FBA Reimbursements' AND r.IsActive = 1 AND p.SfUserId IS NOT NULL AND r.CreatedOn >= ${toMySqlDateTime(since)}
        AND (p.SfLinkedAt IS NULL OR r.CreatedOn >= p.SfLinkedAt) AND p.DataOnly = 0
      ORDER BY r.CreatedOn, r.Id`);
    return rows.map((r) => ({ id: r.Id.toLowerCase(), region: r.Region, startDate: dbDate(r.StartDate), amount: Number(r.Amount ?? 0), sfUserId: r.SfUserId }));
  }

  async storeFBAReimbursementsReportData(tabData: string, startDate: Date, endDate: Date, token: PersonTokens): Promise<void> {
    let dbTabData = '';
    const tabLines = splitLines(tabData);
    if (tabLines.length === 0) return;
    dbTabData = dbTabData + tabLines[0] + NEW_LINE;
    const headers = splitString(tabLines[0]!, '\t', true);
    const caseIdIndex = headers.indexOf('case-id');
    const amountIndex = headers.indexOf('amount-total');
    const itemIndex = headers.indexOf('quantity-reimbursed-total');
    if (caseIdIndex === -1 || amountIndex === -1 || itemIndex === -1) throw new Error('Missing required columns in the tab data.');
    // A person who was data-only (central fetch) is billed only from the day they started Refunzo: a reimbursement Amazon approved
    // before it (or with no readable approval date) is left out of the report, its total and the commission.
    const dateIndex = headers.indexOf('approval-date');
    const endedRows = await rawRows<{ DataOnlyEndedAt: Date | string | null }>(this.deps.db,
      sql`SELECT DataOnlyEndedAt FROM Persons WHERE Id = ${token.personId.toLowerCase()} LIMIT 1`);
    const billFrom = endedRows[0]?.DataOnlyEndedAt ? dbDate(endedRows[0].DataOnlyEndedAt).getTime() : null;
    const beforeBilling = (cells: string[]): boolean => {
      if (billFrom === null) return false;
      const approved = dateIndex === -1 ? NaN : Date.parse(dotnetTrim(listAt(cells, dateIndex)));
      return !(approved >= billFrom);
    };

    const tok = token.id.toLowerCase();
    const union = sql.join(ORDER_MAIN.map((k) => sql`SELECT CaseId FROM ${id(T[k])} WHERE IsActive = 1 AND PersonTokenId = ${tok}`), sql` UNION `);
    const caseIds = (await rawRows<{ CaseId: string | null }>(this.deps.db, union)).map((r) => r.CaseId);

    let finalAmount = 0.0, finalItems = 0.0;
    for (let count = 1; count < tabLines.length; count++) {
      const tData = splitString(tabLines[count]!, '\t');
      const cas = listAt(tData, caseIdIndex);
      const amountCell = dotnetTrim(listAt(tData, amountIndex));
      const amount = !isNullOrWhiteSpace(amountCell) ? convertToDouble(amountCell) : 0;
      const itemCell = dotnetTrim(listAt(tData, itemIndex));
      const item = !isNullOrWhiteSpace(itemCell) ? convertToDouble(itemCell) : 0;
      if (!isNullOrWhiteSpace(cas) && caseIds.includes(cas) && !beforeBilling(tData)) {
        finalAmount = finalAmount + amount;
        finalItems = finalItems + item;
        dbTabData = dbTabData + tabLines[count] + NEW_LINE;
      }
    }

    const fileName = newGuid().replaceAll('-', '') + '.csv';
    const images = this.deps.images;
    if (!images) throw new Error('No ImageStore configured');
    await images.writeText(fileName, dbTabData);

    await this.insert(newReports({
      id: newGuid(), personId: token.personId, region: token.region, personTokenId: token.id, reportName: 'FBA Reimbursements', startDate, endDate,
      totalReimbursedAmount: finalAmount, totalInventoryReimbursed: finalItems, reportData: 'imageupload/' + fileName,
    }), token.personId);
  }

  /**
   * The SQL is the EF Core 6 query (scripts/golden/efprobe); `Department` can never be NULL because EF wraps each part in COALESCE. EF emits no
   * ORDER BY: the report id stands in for heap order and the (stable) OrderByDescending(CreationDate) keeps it for ties (PARITY-QUIRK 36).
   */
  async getGridViewModel(personId: string): Promise<ReportsGridViewModel[]> {
    const rows = await rawRows<Record<string, unknown>>(this.deps.db, sql`
      SELECT r.Id, r.Region, r.ReportName,
             CONCAT(COALESCE(p.SellerName, ''), ' (', COALESCE(p.SellerPartnerId, ''), ')') AS Department,
             r.StartDate, r.EndDate, r.TotalReimbursedAmount, r.TotalInventoryReimbursed, r.CreatedOn, r.ReportData AS ReportLink
      FROM Reports r
      INNER JOIN PersonTokens p ON r.PersonTokenId = p.Id
      WHERE r.IsActive = 1 AND r.PersonId = ${personId.toLowerCase()}
      ORDER BY r.Id`);
    const nz = (v: unknown) => (v === null || v === undefined ? 0.0 : dbNum(v));
    return rows.map((r) => newReportsGridViewModel({
      reportsId: String(r.Id), region: r.Region as string, reportName: r.ReportName as string, department: String(r.Department), startDate: dbDate(r.StartDate),
      creationDate: dbDate(r.CreatedOn), totalAmount: roundAwayFromZero(nz(r.TotalReimbursedAmount), 2), totalItems: roundAwayFromZero(nz(r.TotalInventoryReimbursed), 2),
      reportLink: r.ReportLink as string,
    })).sort((a, b) => b.creationDate.getTime() - a.creationDate.getTime());
  }

  /** The stored CSV file of the report, or null when the report or its file is gone (fix #16: the original returned the bytes of the PATH text). */
  async getReportsData(reportsId: string): Promise<Buffer | null> {
    const model = (await this.get((t) => guidEq(t.id, reportsId) && t.isActive === true, eq(reports.id, reportsId.toLowerCase())))[0];
    if (!model?.reportData || !this.deps.images) return null;
    const fileName = model.reportData.split(/[\\/]/).pop()!;
    return this.deps.images.read(fileName);
  }

  /**
   * Seven queries concatenated (LINQ Union over objects with reference equality removes nothing), each in unspecified SQL order (the id stands in),
   * then the domain lookup and rounding. Case types: 1 inbound, 2 lost, 3 damaged, 4 underpaid, 5 fees, 6 disposed, 7 missing (fix #18: disposed / missing used 3 too).
   */
  async getGridViewModelsCases(personId: string): Promise<CasesGridViewModel[]> {
    const allRegions = await this.repos.amazonRegions.getAllRegions();
    const pid = personId.toLowerCase();
    const sources: { table: string; type: number; source: string; discrepancy: string }[] = [
      { table: T.shipments, type: 1, source: 'Inbound Missing', discrepancy: 'DiscrepancyQuantity' },
      { table: T.lost, type: 2, source: 'Lost Inventory', discrepancy: 'DiscrepancyUnits' },
      { table: T.damaged, type: 3, source: 'Damaged Inventory', discrepancy: 'DiscrepancyUnits' },
      { table: T.disposed, type: 6, source: 'Disposed Inventory', discrepancy: 'DiscrepancyUnits' }, // fix #18: own type (was 3)
      { table: T.missing, type: 7, source: 'Missing Inventory', discrepancy: 'DiscrepancyUnits' }, // fix #18: own type (was 3)
      { table: T.underpaid, type: 4, source: 'Underpaid Reimbursements', discrepancy: 'AmountPerUnitActual' },
      { table: T.fee, type: 5, source: 'Fees', discrepancy: 'DifferenceInFees' },
    ];
    // the seven tables at once; concatenated afterwards in the same source order as before
    const perSource = await Promise.all(sources.map((s) => rawRows<Record<string, unknown>>(this.deps.db, sql`
        SELECT Id, Region, PersonTokenId, COALESCE(CaseId, '') AS CaseId, COALESCE(${sql.raw(s.discrepancy)}, 0) AS Discrepancy,
               COALESCE(ExpectedAmount, 0) AS Expected, COALESCE(ReimbursedAmount, 0) AS Reimbursed, COALESCE(CaseStatus, '') AS CaseStatus, CaseLastSavedOn
        FROM ${id(s.table)}
        WHERE PersonId = ${pid} AND IsActive = 1 AND ${notBlank('CaseId')}
        ORDER BY Id`)));
    const all: CasesGridViewModel[] = [];
    for (const [i, s] of sources.entries()) {
      for (const r of perSource[i]!) {
        all.push(newCasesGridViewModel({
          id: String(r.Id), region: r.Region as string, personTokenId: String(r.PersonTokenId), caseUrlDomain: '', caseId: String(r.CaseId), caseType: s.type,
          caseSource: s.source, discrepancy: dbNum(r.Discrepancy), expected: dbNum(r.Expected), reimbursed: dbNum(r.Reimbursed), caseStatus: String(r.CaseStatus),
          lastUpdated: r.CaseLastSavedOn === null || r.CaseLastSavedOn === undefined ? null : dbDate(r.CaseLastSavedOn),
        }));
      }
    }
    return all.map((s) => newCasesGridViewModel({
      id: s.id, region: s.region, personTokenId: s.personTokenId,
      caseUrlDomain: allRegions.find((r) => r.region === s.region)?.sellerCentralUrl ?? '',
      caseId: s.caseId, caseType: s.caseType, caseSource: s.caseSource,
      discrepancy: roundAwayFromZero(s.discrepancy, 2), expected: roundAwayFromZero(s.expected, 2), reimbursed: roundAwayFromZero(s.reimbursed, 2),
      caseStatus: s.caseStatus, lastUpdated: s.lastUpdated,
    }));
  }

  // ------------------------------------------------------------------ e-mail summary helpers (each is one SQL aggregate, like the EF queries; the dashboard uses dashboardFigures.ts)

  /** `select s.ReimbursedAmount ?? 0.0).Sum()`. */
  private async sumReimbursed(table: string, scope: SQL): Promise<number> {
    const r = await rawRows<{ v: unknown }>(this.deps.db, sql`SELECT COALESCE(SUM(COALESCE(ReimbursedAmount, 0)), 0) AS v FROM ${id(table)} WHERE ${scope}`);
    return dbNum(r[0]!.v);
  }
  /** `select 1).Sum()`. */
  private async countRows(table: string, scope: SQL): Promise<number> {
    const r = await rawRows<{ v: unknown }>(this.deps.db, sql`SELECT COUNT(*) AS v FROM ${id(table)} WHERE ${scope}`);
    return dbNum(r[0]!.v);
  }

  /**
   * Dashboard. With a MerchantToken everything is limited to that token, otherwise to the person. Windows: ExpectedRefund uses the day each claim
   * happened, open balances always (claimDates.ts), every other
   * figure CaseLastSavedOn (rows without a case save time never count). Money is summed in the original table order and cast with
   * (int)Math.Round (banker's rounding). The chart has one point per calendar month between StartDate and EndDate (a month whose start month is
   * after the end month in the same year yields nothing).
   * The month series counts only saves between StartDate and EndDate (fix #19). `AverageSuccessRatio` = reimbursed ÷ expected in %
   * (fix #19). The per-month series is not rounded.
   */
  async getDashboardViewModel(personId: string, viewModel: DashboardDataRequestModel): Promise<DashboardDataViewModel> {
    const result = newDashboardDataViewModel();
    const pid = personId.toLowerCase();
    const merchant = !guidEq(viewModel.merchantToken, ZERO_GUID);
    const base = merchant
      ? sql`PersonId = ${pid} AND IsActive = 1 AND PersonTokenId = ${viewModel.merchantToken.toLowerCase()}`
      : sql`PersonId = ${pid} AND IsActive = 1`;
    const start = toMySqlDateTime(viewModel.startDate);
    const end = toMySqlDateTime(viewModel.endDate);
    // expected refund: the claims that happened inside the window, plus the open balances (claimDates.ts); was the day Refunzo created the row
    const created = (k: TableKey) => claimInWindow(k, start, end);
    const saved = sql`CaseLastSavedOn IS NOT NULL AND CaseLastSavedOn >= ${start} AND CaseLastSavedOn <= ${end}`;
    const f = await allTableFigures(this.deps.db, T, base, created, saved); // every table at once (was 28 + 7 x months queries in a row)
    let expectedSum = 0; // unrounded total of the expected amounts, for the success ratio
    const rounded = (k: TableKey) => {
      const v = f[k].expected ?? 0.0;
      expectedSum += v;
      return truncToInt(roundHalfEven(v));
    };

    const er = result.expectedRefund;
    er.shipments = rounded('shipments');
    er.lost = rounded('lost');
    er.damaged = rounded('damaged');
    er.disposed = rounded('disposed');
    er.missing = rounded('missing');
    er.underpaid = rounded('underpaid');
    er.fee = rounded('fee');
    er.total = er.shipments + er.lost + er.damaged + er.disposed + er.missing + er.underpaid + er.fee;

    // NOTE: the original text compares CaseStatus with `= N'Open'`, which ignores case and trailing spaces in SQL Server (tableFigures: RTRIM)
    result.openCases = 0;
    for (const k of ORDER_MAIN) result.openCases += f[k].open;

    let reimbursed = 0;
    let first = true;
    for (const k of ORDER_MAIN) {
      const v = f[k].reimbursed;
      reimbursed = first ? v : reimbursed + v;
      first = false;
    }
    // the box counts every reimbursement, whatever the window (QUIRKS 19, 2026-12-23); the success ratio below keeps the window
    let reimbursedAllTime = 0;
    for (const k of ORDER_MAIN) reimbursedAllTime += f[k].reimbursedAllTime;
    result.totalReimbursements = truncToInt(roundHalfEven(reimbursedAllTime));
    // fix #19: money recovered / money expected, as a whole percentage (0 when nothing is expected; the original never set it)
    result.averageSuccessRatio = expectedSum > 0 ? truncToInt(roundHalfEven((reimbursed / expectedSum) * 100)) : 0;

    result.totalCases = 0;
    for (const k of ORDER_CASES_AND_MONTHS) result.totalCases += f[k].withCase;

    const graph = new Map<string, { y: number; m: number; value: number }>();
    const sy = viewModel.startDate.getUTCFullYear(), ey = viewModel.endDate.getUTCFullYear();
    for (let y = sy; y <= ey; y++) {
      const mStart = y === sy ? viewModel.startDate.getUTCMonth() + 1 : 1;
      const mEnd = y === ey ? viewModel.endDate.getUTCMonth() + 1 : 12;
      for (let m = mStart; m <= mEnd; m++) {
        const key = `${y}-${m}`; // fix #19: within the chosen days too (the month sums only count saves inside the window)
        let cur = 0;
        let firstTable = true;
        for (const k of ORDER_CASES_AND_MONTHS) {
          const v = f[k].months.get(key) ?? 0;
          cur = firstTable ? v : cur + v;
          firstTable = false;
        }
        if (!graph.has(key)) graph.set(key, { y, m, value: cur });
      }
    }
    result.chartLables = [];
    result.chartDataPoints = [];
    for (const g of graph.values()) {
      result.chartLables.push(formatMMMCommaYyyy(new Date(Date.UTC(g.y, g.m - 1, 1))));
      result.chartDataPoints.push(g.value);
    }
    return result;
  }

  /** Weekly (0) / monthly (1) e-mail summary. `lastDate` is the app clock minus 7 days / 1 month (not truncated to midnight); any other type uses today. */
  async getClientEmailSummary(token: PersonTokens, typeWeekOrMonth: number): Promise<ClientEmailCasesSummary> {
    const result = newClientEmailCasesSummary();
    let lastDate = todayNaive();
    if (typeWeekOrMonth === 0) lastDate = addDays(this.nowFn(), -7);
    else if (typeWeekOrMonth === 1) lastDate = addMonths(this.nowFn(), -1);
    const base = sql`PersonId = ${token.personId.toLowerCase()} AND IsActive = 1 AND PersonTokenId = ${token.id.toLowerCase()}`;
    const since = sql`CaseLastSavedOn IS NOT NULL AND CaseLastSavedOn >= ${toMySqlDateTime(lastDate)}`;
    result.numberOfCasesOpened = 0;
    for (const k of ORDER_MAIN) result.numberOfCasesOpened += await this.countRows(T[k], sql`${base} AND RTRIM(CaseStatus) = 'Open' AND ${since}`);
    let amount = 0;
    let first = true;
    for (const k of ORDER_MAIN) {
      const v = await this.sumReimbursed(T[k], sql`${base} AND ${since}`);
      amount = first ? v : amount + v;
      first = false;
    }
    result.amountReimbursed = amount;
    return result;
  }
}
