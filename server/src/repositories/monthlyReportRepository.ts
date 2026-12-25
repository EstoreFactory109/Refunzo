import { NOT_EXPIRED_SQL } from '../claims/claimRules.js';
import { sql, type SQL } from 'drizzle-orm';
import { toMySqlDateTime } from '../common/dates.js';
import { tableMeta } from '../db/schema/meta.js';
import { CLAIM_TYPES, MAX_CASE_ROWS, type CaseRow, type ClaimKey, type MarketplaceStatus, type MonthlyReportData, type PipelineByType, type ReportPeriod, type WorkByType } from '../services/monthlyReport/types.js';
import { MoneyBag, amountIn, currencyOf, shortMonth } from '../services/monthlyReport/money.js';
import { dbBool, dbDate, dbNum, rawRows, type RepoDeps } from './support.js';
import type { Repositories } from './index.js';

const T: Record<ClaimKey, string> = {
  shipments: tableMeta.backendShipments.table,
  lost: tableMeta.backendLostInventory.table,
  damaged: tableMeta.backendDamagedInventory.table,
  disposed: tableMeta.backendDisposedInventory.table,
  missing: tableMeta.backendMissingInventory.table,
  underpaid: tableMeta.backendUnderpaid.table,
  fee: tableMeta.backendFees.table,
  other: tableMeta.backendOtherClaims.table,
};
const id = (name: string): SQL => sql.raw(`\`${name}\``); // the trusted table names above
/** BackendFees has no Currency column: its rows take their marketplace's currency (currencyOf). */
const currencyCol = (k: ClaimKey): SQL => sql.raw(k === 'fee' ? 'NULL' : 'Currency');
const FILED = sql.raw(`(CaseId IS NOT NULL AND RTRIM(CaseId) <> '')`);
const NOT_FILED = sql.raw(`(CaseId IS NULL OR RTRIM(CaseId) = '')`);
const OPEN = sql.raw(`RTRIM(CaseStatus) IN ('Open', 'Pending')`);
const RESOLVED = sql.raw(`RTRIM(CaseStatus) = 'Resolved'`);

/** What caseMessage() (src/admin/caseNotification.ts) wrote for an admin's case save. */
function eventOf(message: string | null): 'opened' | 'resolved' | 'updated' {
  const m = message ?? '';
  if (m.startsWith('A new case with this Id has been opened')) return 'opened';
  if (m.startsWith('A case with this Id is resolved')) return 'resolved';
  return 'updated';
}
const caseKey = (tokenId: string, caseId: string) => `${tokenId.toLowerCase()}|${caseId.trim()}`;

/**
 * The data of the monthly client report (src/services/monthlyReport): one client, one calendar month, all of their Amazon accounts.
 * Every money figure is kept per currency (MoneyBag); nothing is added across currencies.
 */
export class MonthlyReportRepository {
  constructor(private readonly deps: RepoDeps, private readonly repos: Repositories) {}

  private rows<R>(q: SQL): Promise<R[]> { return rawRows<R>(this.deps.db, q); }

  /** Who gets the report: active clients (IsClient = 1) with an e-mail address and at least one active Amazon account. */
  async recipients(): Promise<{ id: string; name: string; email: string }[]> {
    const rows = await this.rows<{ Id: string; Name: string; Email: string }>(sql`
      SELECT p.Id, p.Name, p.Email FROM Persons p
      WHERE p.IsActive = 1 AND p.IsClient = 1 AND p.DataOnly = 0 AND RTRIM(p.Email) <> ''
        AND EXISTS (SELECT 1 FROM PersonTokens t WHERE t.PersonId = p.Id AND t.IsActive = 1)
      ORDER BY p.Id`);
    return rows.map((r) => ({ id: r.Id.toLowerCase(), name: r.Name, email: r.Email.trim() }));
  }

  async buildMonthlyReport(personId: string, period: ReportPeriod, generatedOn: Date): Promise<MonthlyReportData | null> {
    const person = await this.repos.persons.getPersonById(personId);
    if (!person) return null;
    const pid = person.id.toLowerCase();
    const start = toMySqlDateTime(period.start), end = toMySqlDateTime(period.end);
    const inPeriod = (col: string) => sql`${sql.raw(col)} >= ${start} AND ${sql.raw(col)} < ${end}`;

    // ---- Amazon accounts and the state of their data
    const regions = await this.repos.amazonRegions.getAllRegions();
    const tokens = await this.rows<{ Id: string; Region: string; SellerPartnerId: string; SellerName: string | null; IsInError: unknown; CreatedOn: unknown }>(sql`
      SELECT Id, Region, SellerPartnerId, SellerName, IsInError, CreatedOn FROM PersonTokens
      WHERE PersonId = ${pid} AND IsActive = 1 ORDER BY CreatedOn, Id`);
    const tokenIds = tokens.map((t) => t.Id.toLowerCase());
    const perToken = async (q: (ids: SQL) => SQL): Promise<Map<string, Record<string, unknown>>> => {
      if (!tokenIds.length) return new Map();
      const ids = sql.join(tokenIds.map((t) => sql`${t}`), sql`, `);
      const rows = await this.rows<Record<string, unknown>>(q(ids));
      return new Map(rows.map((r) => [String(r.PersonTokenId).toLowerCase(), r]));
    };
    const noAccess = await perToken((ids) => sql`SELECT PersonTokenId FROM SellerAccess WHERE Status = 'no_access' AND PersonTokenId IN (${ids})`);
    const refreshed = await perToken((ids) => sql`SELECT PersonTokenId, MAX(FinishedAt) AS Last FROM FetchTasks WHERE Status = 'done' AND PersonTokenId IN (${ids}) GROUP BY PersonTokenId`);
    const listings = await perToken((ids) => sql`SELECT PersonTokenId, COUNT(*) AS N FROM ListingItems WHERE IsActive = 1 AND PersonTokenId IN (${ids}) GROUP BY PersonTokenId`);
    const shipments = await perToken((ids) => sql`SELECT PersonTokenId, COUNT(*) AS N FROM AllShipments WHERE IsActive = 1 AND PersonTokenId IN (${ids}) GROUP BY PersonTokenId`);

    const marketplaces: MarketplaceStatus[] = tokens.map((t) => {
      const tid = t.Id.toLowerCase();
      const region = regions.find((r) => r.region.toLowerCase() === t.Region.trim().toLowerCase());
      const last = refreshed.get(tid)?.Last;
      return {
        personTokenId: tid,
        sellerName: t.SellerName?.trim() || t.SellerPartnerId,
        sellerPartnerId: t.SellerPartnerId,
        region: t.Region,
        marketplace: region?.visibleName || t.Region,
        currency: currencyOf(t.Region, null),
        connectedOn: t.CreatedOn == null ? null : dbDate(t.CreatedOn),
        health: dbBool(t.IsInError) ? 'reconnect' : noAccess.has(tid) ? 'no_access' : 'ok',
        lastRefresh: last == null ? null : dbDate(last),
        listings: dbNum(listings.get(tid)?.N ?? 0),
        shipments: dbNum(shipments.get(tid)?.N ?? 0),
      };
    });
    const byToken = new Map(marketplaces.map((m) => [m.personTokenId, m]));

    // the currency most accounts use (the first account's on a tie): the tiles and the chart are in it
    const counts = new Map<string, number>();
    for (const m of marketplaces) if (m.currency) counts.set(m.currency, (counts.get(m.currency) ?? 0) + 1);
    const mainCurrency = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'USD';

    // ---- Amazon's monthly reimbursements report (ReportsRepository.storeFBAReimbursementsReportData): the month and the five before it
    const trendStart = new Date(Date.UTC(period.start.getUTCFullYear(), period.start.getUTCMonth() - 5, 1));
    const reports = await this.rows<{ PersonTokenId: string; StartDate: unknown; Amount: unknown; Units: unknown }>(sql`
      SELECT PersonTokenId, StartDate, TotalReimbursedAmount AS Amount, TotalInventoryReimbursed AS Units FROM Reports
      WHERE PersonId = ${pid} AND IsActive = 1 AND ReportName = 'FBA Reimbursements'
        AND StartDate >= ${toMySqlDateTime(trendStart)} AND StartDate < ${end}
      ORDER BY CreatedOn DESC, Id`);
    const monthOf = (d: Date) => `${d.getUTCFullYear()}-${d.getUTCMonth()}`;
    const report = new Map<string, { amount: number; units: number }>(); // token|month -> the newest report
    for (const r of reports) {
      const key = `${r.PersonTokenId.toLowerCase()}|${monthOf(dbDate(r.StartDate))}`;
      if (!report.has(key)) report.set(key, { amount: dbNum(r.Amount ?? 0), units: dbNum(r.Units ?? 0) });
    }
    const amazonRows = marketplaces.map((m) => {
      const r = report.get(`${m.personTokenId}|${monthOf(period.start)}`);
      return { personTokenId: m.personTokenId, sellerName: m.sellerName, marketplace: m.marketplace, currency: m.currency, amount: r ? r.amount : null, units: r ? r.units : null };
    });
    const amazonTotals = new MoneyBag();
    for (const r of amazonRows) if (r.amount !== null) amazonTotals.add(r.currency, r.amount);
    const trendMonths: { label: string; value: number | null }[] = [];
    for (let i = 0; i < 6; i++) {
      const d = new Date(Date.UTC(trendStart.getUTCFullYear(), trendStart.getUTCMonth() + i, 1));
      let value: number | null = null;
      for (const m of marketplaces) {
        if (m.currency !== mainCurrency) continue;
        const r = report.get(`${m.personTokenId}|${monthOf(d)}`);
        if (r) value = (value ?? 0) + r.amount;
      }
      trendMonths.push({ label: shortMonth(d), value: value === null ? null : Math.round(value * 100) / 100 });
    }

    // ---- the case tables: pipeline and lifetime figures, summed in SQL per marketplace and currency
    const pipeline: PipelineByType[] = [];
    const lifetimeRecovered = new MoneyBag();
    const resolvedExpected = new MoneyBag(), resolvedReimbursed = new MoneyBag();
    let casesFiled = 0, casesResolved = 0;
    const caseType = new Map<string, ClaimKey>(); // token|caseId -> table, for the notifications below
    const worked: (CaseRow & { key: ClaimKey; tokenId: string })[] = [];
    for (const c of CLAIM_TYPES) {
      const agg = await this.rows<Record<string, unknown>>(sql`
        SELECT Region, ${currencyCol(c.key)} AS Currency,
          SUM(CASE WHEN ${FILED} AND ${OPEN} THEN 1 ELSE 0 END) AS OpenCount,
          SUM(CASE WHEN ${FILED} AND ${OPEN} THEN COALESCE(ExpectedAmount, 0) ELSE 0 END) AS OpenExpected,
          SUM(CASE WHEN ${NOT_FILED} AND ${NOT_EXPIRED_SQL} AND ExpectedAmount > 0 THEN 1 ELSE 0 END) AS UnfiledCount,
          SUM(CASE WHEN ${NOT_FILED} AND ${NOT_EXPIRED_SQL} AND ExpectedAmount > 0 THEN ExpectedAmount ELSE 0 END) AS UnfiledExpected,
          SUM(CASE WHEN ${inPeriod('CreatedOn')} AND ${NOT_EXPIRED_SQL} AND ExpectedAmount > 0 THEN 1 ELSE 0 END) AS NewCount,
          SUM(CASE WHEN ${inPeriod('CreatedOn')} AND ${NOT_EXPIRED_SQL} AND ExpectedAmount > 0 THEN ExpectedAmount ELSE 0 END) AS NewExpected,
          SUM(CASE WHEN ${FILED} THEN 1 ELSE 0 END) AS Filed,
          SUM(CASE WHEN ${FILED} AND ${RESOLVED} THEN 1 ELSE 0 END) AS Resolved,
          SUM(CASE WHEN ${FILED} AND ${RESOLVED} THEN COALESCE(ExpectedAmount, 0) ELSE 0 END) AS ResolvedExpected,
          SUM(CASE WHEN ${FILED} AND ${RESOLVED} THEN COALESCE(ReimbursedAmount, 0) ELSE 0 END) AS ResolvedReimbursed,
          SUM(COALESCE(ReimbursedAmount, 0)) AS Reimbursed
        FROM ${id(T[c.key])} WHERE PersonId = ${pid} AND IsActive = 1
        GROUP BY ${sql.raw(c.key === 'fee' ? 'Region' : 'Region, Currency')}`);
      const open = new MoneyBag(), unfiled = new MoneyBag(), fresh = new MoneyBag();
      const p: PipelineByType = { key: c.key, label: c.label, openCount: 0, openExpected: [], unfiledCount: 0, unfiledExpected: [], newCount: 0, newExpected: [] };
      for (const r of agg) {
        const cur = currencyOf(r.Region as string, r.Currency as string | null);
        p.openCount += dbNum(r.OpenCount ?? 0); open.add(cur, dbNum(r.OpenExpected ?? 0));
        p.unfiledCount += dbNum(r.UnfiledCount ?? 0); unfiled.add(cur, dbNum(r.UnfiledExpected ?? 0));
        p.newCount += dbNum(r.NewCount ?? 0); fresh.add(cur, dbNum(r.NewExpected ?? 0));
        casesFiled += dbNum(r.Filed ?? 0);
        casesResolved += dbNum(r.Resolved ?? 0);
        resolvedExpected.add(cur, dbNum(r.ResolvedExpected ?? 0));
        resolvedReimbursed.add(cur, dbNum(r.ResolvedReimbursed ?? 0));
        lifetimeRecovered.add(cur, dbNum(r.Reimbursed ?? 0));
      }
      p.openExpected = open.list(); p.unfiledExpected = unfiled.list(); p.newExpected = fresh.list();
      pipeline.push(p);

      for (const r of await this.rows<{ PersonTokenId: string; CaseId: string }>(sql`
        SELECT PersonTokenId, CaseId FROM ${id(T[c.key])} WHERE PersonId = ${pid} AND IsActive = 1 AND ${FILED}`)) {
        caseType.set(caseKey(r.PersonTokenId, r.CaseId), c.key);
      }
      // cases saved by our team this month (an admin save sets CaseLastSavedOn)
      for (const r of await this.rows<Record<string, unknown>>(sql`
        SELECT PersonTokenId, Region, ${currencyCol(c.key)} AS Currency, CaseId, COALESCE(CaseStatus, '') AS CaseStatus,
               COALESCE(ExpectedAmount, 0) AS Expected, COALESCE(ReimbursedAmount, 0) AS Reimbursed, CaseLastSavedOn
        FROM ${id(T[c.key])}
        WHERE PersonId = ${pid} AND IsActive = 1 AND ${FILED} AND CaseLastSavedOn IS NOT NULL AND ${inPeriod('CaseLastSavedOn')}`)) {
        const tokenId = String(r.PersonTokenId).toLowerCase();
        worked.push({
          key: c.key, tokenId, caseId: String(r.CaseId).trim(), type: c.label, marketplace: byToken.get(tokenId)?.marketplace ?? String(r.Region),
          status: String(r.CaseStatus).trim(), currency: currencyOf(r.Region as string, r.Currency as string | null),
          expected: Math.round(dbNum(r.Expected) * 100) / 100, reimbursed: Math.round(dbNum(r.Reimbursed) * 100) / 100, lastUpdated: dbDate(r.CaseLastSavedOn),
        });
      }
    }

    // ---- work done by our team: the client notifications an admin case save writes (BackendPersonId set)
    const events = await this.rows<{ PersonTokenId: string; NotificationId: string; NotificationMessage: string | null; NotificationDate: unknown }>(sql`
      SELECT PersonTokenId, NotificationId, NotificationMessage, NotificationDate FROM Notifications
      WHERE PersonId = ${pid} AND IsActive = 1 AND BackendPersonId IS NOT NULL
        AND NotificationId IS NOT NULL AND RTRIM(NotificationId) <> '' AND NotificationDate < ${end}`);
    const firstOpened = new Map<string, Date>();
    const touched = new Map<ClaimKey, Set<string>>(CLAIM_TYPES.map((c) => [c.key, new Set<string>()]));
    for (const e of events) {
      const key = caseKey(e.PersonTokenId, e.NotificationId);
      const type = caseType.get(key);
      if (!type) continue; // the case id was changed or the row removed since
      const at = dbDate(e.NotificationDate);
      if (eventOf(e.NotificationMessage) === 'opened') {
        const prev = firstOpened.get(key);
        if (!prev || at < prev) firstOpened.set(key, at);
      }
      if (at >= period.start) touched.get(type)!.add(key);
    }
    for (const w of worked) touched.get(w.key)!.add(caseKey(w.tokenId, w.caseId));

    const workByType: WorkByType[] = CLAIM_TYPES.map((c) => {
      const resolvedRows = worked.filter((w) => w.key === c.key && w.status === 'Resolved');
      const recovered = new MoneyBag();
      for (const w of resolvedRows) recovered.add(w.currency, w.reimbursed);
      let opened = 0;
      for (const [key, at] of firstOpened) if (caseType.get(key) === c.key && at >= period.start && at < period.end) opened++;
      return { key: c.key, label: c.label, opened, resolved: resolvedRows.length, worked: touched.get(c.key)!.size, recovered: recovered.list() };
    });

    const tickets = (await this.rows<{ Opened: unknown; Closed: unknown }>(sql`
      SELECT SUM(CASE WHEN ${inPeriod('CreatedOn')} THEN 1 ELSE 0 END) AS Opened,
             SUM(CASE WHEN UPPER(RTRIM(Status)) = 'CLOSED' AND ${inPeriod('ModifiedOn')} THEN 1 ELSE 0 END) AS Closed
      FROM Tickets WHERE PersonId = ${pid} AND IsActive = 1`))[0];

    const sum = <K extends keyof PipelineByType>(k: K) => pipeline.reduce((a, p) => a + (p[k] as number), 0);
    const bag = (lists: { currency: string; amount: number }[][]) => new MoneyBag().addAll(lists.flat()).list();
    const expectedMain = amountIn(resolvedExpected.list(), mainCurrency);
    const cases = worked
      .sort((a, b) => b.lastUpdated.getTime() - a.lastUpdated.getTime() || a.caseId.localeCompare(b.caseId))
      .map(({ key: _k, tokenId: _t, ...row }) => row);

    return {
      person: { id: pid, name: person.name, email: (person.email ?? '').trim() },
      period,
      generatedOn,
      mainCurrency,
      marketplaces,
      amazon: {
        rows: amazonRows,
        totals: amazonTotals.list(),
        units: amazonRows.reduce((a, r) => a + (r.units ?? 0), 0),
        pending: amazonRows.filter((r) => r.amount === null).length,
      },
      work: {
        byType: workByType,
        opened: workByType.reduce((a, w) => a + w.opened, 0),
        resolved: workByType.reduce((a, w) => a + w.resolved, 0),
        worked: workByType.reduce((a, w) => a + w.worked, 0),
        recovered: bag(workByType.map((w) => w.recovered)),
        tickets: { opened: dbNum(tickets?.Opened ?? 0), closed: dbNum(tickets?.Closed ?? 0) },
      },
      pipeline: {
        byType: pipeline,
        openCount: sum('openCount'),
        openExpected: bag(pipeline.map((p) => p.openExpected)),
        unfiledCount: sum('unfiledCount'),
        unfiledExpected: bag(pipeline.map((p) => p.unfiledExpected)),
        newCount: sum('newCount'),
        newExpected: bag(pipeline.map((p) => p.newExpected)),
      },
      lifetime: {
        recovered: lifetimeRecovered.list(),
        casesFiled,
        casesResolved,
        recoveryRate: expectedMain > 0 ? Math.round((amountIn(resolvedReimbursed.list(), mainCurrency) / expectedMain) * 100) : null,
      },
      trend: { currency: mainCurrency, months: trendMonths },
      cases: { rows: cases.slice(0, MAX_CASE_ROWS), total: cases.length },
    };
  }
}
