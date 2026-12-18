import { sql, type SQL } from 'drizzle-orm';
import { nowNaive, toMySqlDateTime } from '../common/dates.js';
import { newGuid } from '../common/guid.js';
import { dbDate, dbNum, rawRows, type RepoDeps } from './support.js';

export type TaskStatus = 'pending' | 'queued' | 'running' | 'done' | 'failed' | 'skipped';
export const OPEN_STATUSES: TaskStatus[] = ['pending', 'queued', 'running'];

export interface FetchTask {
  id: string;
  runDate: string;
  personTokenId: string;
  personId: string;
  stage: string;
  chunk: string;
  payload: unknown;
  status: TaskStatus;
  attempts: number;
  notBefore: Date | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  error: string | null;
}

export interface NewTask {
  runDate: string;
  personTokenId: string;
  personId: string;
  stage: string;
  chunk?: string;
  payload?: unknown;
  notBefore?: Date | null;
}

export interface ReportRequest {
  id: string;
  runDate: string;
  personTokenId: string;
  reportType: string;
  reportId: string | null;
  processingStatus: string | null;
  documentId: string | null;
  attempts: number;
  requestedAt: Date | null;
}

const ymd = (v: unknown): string => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
const nd = (v: unknown): Date | null => (v === null || v === undefined ? null : dbDate(v));
const json = (v: unknown): unknown => (v === null || v === undefined ? null : typeof v === 'string' ? JSON.parse(v) : v);

const toTask = (r: Record<string, unknown>): FetchTask => ({
  id: String(r.Id), runDate: ymd(r.RunDate), personTokenId: String(r.PersonTokenId), personId: String(r.PersonId), stage: String(r.Stage), chunk: String(r.Chunk ?? ''),
  payload: json(r.Payload), status: r.Status as TaskStatus, attempts: dbNum(r.Attempts), notBefore: nd(r.NotBefore), startedAt: nd(r.StartedAt), finishedAt: nd(r.FinishedAt),
  error: (r.Error as string | null) ?? null,
});
const toReport = (r: Record<string, unknown>): ReportRequest => ({
  id: String(r.Id), runDate: ymd(r.RunDate), personTokenId: String(r.PersonTokenId), reportType: String(r.ReportType), reportId: (r.ReportId as string | null) ?? null,
  processingStatus: (r.ProcessingStatus as string | null) ?? null, documentId: (r.DocumentId as string | null) ?? null, attempts: dbNum(r.Attempts), requestedAt: nd(r.RequestedAt),
});

/** Status of the stage-by-stage fetch (sql/migrations/004_fetch_status.sql). Plain SQL: these tables have no C# model behind them. */
export class FetchRepository {
  constructor(private readonly deps: RepoDeps) {}

  private now(): string { return toMySqlDateTime((this.deps.now ?? nowNaive)()); }
  private rows<T = Record<string, unknown>>(q: SQL) { return rawRows<T>(this.deps.db, q); }
  private async affected(q: SQL): Promise<number> {
    const res = (await this.deps.db.execute(q)) as unknown;
    const head = (Array.isArray(res) ? res[0] : res) as { affectedRows?: number };
    return head.affectedRows ?? 0;
  }

  // ---------------------------------------------------------------- runs
  async startRun(runDate: string, plan: unknown): Promise<void> {
    await this.affected(sql`INSERT INTO FetchRuns (RunDate, PlanJson, StartedAt) VALUES (${runDate}, ${JSON.stringify(plan)}, ${this.now()})
      ON DUPLICATE KEY UPDATE PlanJson = VALUES(PlanJson)`);
  }
  // ---------------------------------------------------------------- SalesDaily (sql/migrations/006_sales_daily.sql)
  /** Days of [from, to] already fetched for this connection (they have the Asin = '' marker row). */
  async salesFetchedDays(personTokenId: string, from: string, to: string): Promise<Set<string>> {
    return new Set((await this.rows(sql`SELECT Day FROM SalesDaily WHERE PersonTokenId = ${personTokenId.toLowerCase()} AND Asin = '' AND Day BETWEEN ${from} AND ${to}`)).map((r) => ymd(r.Day)));
  }
  /**
   * Replaces the days `everyDay` (all within [from, to]) of this connection: the units per day and ASIN, plus a marker row for every
   * one of those days carrying when its numbers were fetched (`fetchedAt`: the shared file's time, else now). Days of [from, to] not in
   * `everyDay` are left as they are.
   */
  async salesReplaceDays(personTokenId: string, from: string, to: string, days: Map<string, Map<string, number>>, everyDay: string[], fetchedAt?: Date): Promise<void> {
    const id = personTokenId.toLowerCase();
    const wanted = new Set(everyDay.filter((d) => d >= from && d <= to));
    if (wanted.size === 0) return;
    const at = fetchedAt ?? this.deps.now?.() ?? new Date();
    const rows: SQL[] = [...wanted].map((d) => sql`(${id}, ${d}, '', 0, ${at})`);
    for (const [d, perAsin] of days) if (wanted.has(d)) for (const [asin, units] of perAsin) rows.push(sql`(${id}, ${d}, ${asin}, ${units}, NULL)`);
    const list = [...wanted];
    await this.deps.db.transaction(async (tx) => {
      for (let i = 0; i < list.length; i += 500) {
        await tx.execute(sql`DELETE FROM SalesDaily WHERE PersonTokenId = ${id} AND Day IN (${sql.join(list.slice(i, i + 500).map((d) => sql`${d}`), sql`, `)})`);
      }
      for (let i = 0; i < rows.length; i += 1000) await tx.execute(sql`INSERT INTO SalesDaily (PersonTokenId, Day, Asin, Units, FetchedAt) VALUES ${sql.join(rows.slice(i, i + 1000), sql`, `)}`);
    });
  }
  /** When each fetched day of [from, to] was fetched (null = before FetchedAt existed). */
  async salesFetchedAt(personTokenId: string, from: string, to: string): Promise<Map<string, Date | null>> {
    const rows = await this.rows<{ Day: unknown; FetchedAt: unknown }>(sql`SELECT Day, FetchedAt FROM SalesDaily
      WHERE PersonTokenId = ${personTokenId.toLowerCase()} AND Asin = '' AND Day BETWEEN ${from} AND ${to}`);
    return new Map(rows.map((r) => [ymd(r.Day as Date), r.FetchedAt ? new Date(r.FetchedAt as string | Date) : null]));
  }
  /** Units per ASIN of this connection from `from` (included) to `to` (excluded). */
  async salesTotals(personTokenId: string, from: string, to: string): Promise<Map<string, number>> {
    const rows = await this.rows<{ Asin: string; u: unknown }>(sql`SELECT Asin, SUM(Units) AS u FROM SalesDaily
      WHERE PersonTokenId = ${personTokenId.toLowerCase()} AND Asin <> '' AND Day >= ${from} AND Day < ${to} GROUP BY Asin`);
    return new Map(rows.map((r) => [String(r.Asin), dbNum(r.u)]));
  }
  /** Units of this connection in [from, to] (included): the "did it sell recently" check of an empty report. */
  /** Units per day and ASIN stored for [from, to] (both included). */
  async salesByDay(personTokenId: string, from: string, to: string): Promise<Map<string, Map<string, number>>> {
    const out = new Map<string, Map<string, number>>();
    const rows = await this.rows<{ Day: unknown; Asin: string; Units: unknown }>(sql`SELECT Day, Asin, Units FROM SalesDaily
      WHERE PersonTokenId = ${personTokenId.toLowerCase()} AND Asin <> '' AND Day BETWEEN ${from} AND ${to}`);
    for (const r of rows) {
      const day = ymd(r.Day as Date);
      const m = out.get(day) ?? out.set(day, new Map()).get(day)!;
      m.set(String(r.Asin), (m.get(String(r.Asin)) ?? 0) + dbNum(r.Units));
    }
    return out;
  }
  async salesUnits(personTokenId: string, from: string, to: string): Promise<number> {
    return dbNum((await this.rows<{ u: unknown }>(sql`SELECT COALESCE(SUM(Units), 0) AS u FROM SalesDaily WHERE PersonTokenId = ${personTokenId.toLowerCase()} AND Day BETWEEN ${from} AND ${to}`))[0]?.u);
  }
  async salesDeleteBefore(personTokenId: string, day: string): Promise<number> {
    return this.affected(sql`DELETE FROM SalesDaily WHERE PersonTokenId = ${personTokenId.toLowerCase()} AND Day < ${day}`);
  }

  /** false when the run was already closed (another worker process got there first). */
  async finishRun(runDate: string, summary: unknown): Promise<boolean> {
    return (await this.affected(sql`UPDATE FetchRuns SET SummaryJson = ${JSON.stringify(summary)}, FinishedAt = ${this.now()} WHERE RunDate = ${runDate} AND FinishedAt IS NULL`)) === 1;
  }
  async getRun(runDate: string): Promise<{ plan: unknown; summary: unknown; finishedAt: Date | null } | null> {
    const r = (await this.rows(sql`SELECT PlanJson, SummaryJson, FinishedAt FROM FetchRuns WHERE RunDate = ${runDate}`))[0];
    return r ? { plan: json(r.PlanJson), summary: json(r.SummaryJson), finishedAt: nd(r.FinishedAt) } : null;
  }
  async unfinishedRuns(): Promise<string[]> {
    return (await this.rows(sql`SELECT RunDate FROM FetchRuns WHERE FinishedAt IS NULL ORDER BY RunDate`)).map((r) => ymd(r.RunDate));
  }

  // ---------------------------------------------------------------- tasks
  /** INSERT IGNORE on (RunDate, PersonTokenId, Stage, Chunk): creating the same work twice is harmless. Returns the rows actually added. */
  async addTasks(tasks: NewTask[]): Promise<number> {
    let added = 0;
    for (let i = 0; i < tasks.length; i += 500) {
      const values = tasks.slice(i, i + 500).map((t) => sql`(${newGuid()}, ${t.runDate}, ${t.personTokenId.toLowerCase()}, ${t.personId.toLowerCase()}, ${t.stage}, ${t.chunk ?? ''},
        ${t.payload === undefined || t.payload === null ? null : JSON.stringify(t.payload)}, ${t.notBefore ? toMySqlDateTime(t.notBefore) : null})`);
      added += await this.affected(sql`INSERT IGNORE INTO FetchTasks (Id, RunDate, PersonTokenId, PersonId, Stage, Chunk, Payload, NotBefore) VALUES ${sql.join(values, sql`, `)}`);
    }
    return added;
  }
  async getTask(id: string): Promise<FetchTask | null> {
    const r = (await this.rows(sql`SELECT * FROM FetchTasks WHERE Id = ${id}`))[0];
    return r ? toTask(r) : null;
  }
  async updatePayload(id: string, payload: unknown): Promise<void> {
    await this.affected(sql`UPDATE FetchTasks SET Payload = ${JSON.stringify(payload)} WHERE Id = ${id}`);
  }
  async tasksOfSeller(runDate: string, personTokenId: string): Promise<FetchTask[]> {
    return (await this.rows(sql`SELECT * FROM FetchTasks WHERE RunDate = ${runDate} AND PersonTokenId = ${personTokenId.toLowerCase()}`)).map(toTask);
  }
  /**
   * Pending tasks whose time has come, at most `perStage` of EACH stage (oldest run first). A plain LIMIT over all stages let thousands of
   * tasks that wait for others (backendFees, lostCleanup, later report types sort first) fill the window, so the always-ready `shipments`
   * tasks were never even looked at and nothing ever started. Without Payload: the dispatcher only needs the keys.
   */
  async duePending(perStage: number): Promise<FetchTask[]> {
    return (await this.rows(sql`SELECT Id, RunDate, PersonTokenId, PersonId, Stage, Chunk, NULL AS Payload, Status, Attempts, NotBefore, StartedAt, FinishedAt, NULL AS Error FROM (
        SELECT Id, RunDate, PersonTokenId, PersonId, Stage, Chunk, Status, Attempts, NotBefore, StartedAt, FinishedAt,
               ROW_NUMBER() OVER (PARTITION BY Stage ORDER BY RunDate, Id) AS rn
        FROM FetchTasks WHERE Status = 'pending' AND (NotBefore IS NULL OR NotBefore <= ${this.now()})
      ) due WHERE rn <= ${perStage}`)).map(toTask);
  }
  /** Every task of the given sellers' runs, keys and status only (the dispatcher's dependency check). */
  async tasksOfRuns(keys: { runDate: string; personTokenId: string }[]): Promise<FetchTask[]> {
    if (keys.length === 0) return [];
    const out: FetchTask[] = [];
    for (let i = 0; i < keys.length; i += 300) {
      const cond = sql.join(keys.slice(i, i + 300).map((k) => sql`(RunDate = ${k.runDate} AND PersonTokenId = ${k.personTokenId.toLowerCase()})`), sql` OR `);
      out.push(...(await this.rows(sql`SELECT Id, RunDate, PersonTokenId, PersonId, Stage, Chunk, NULL AS Payload, Status, Attempts, NotBefore, StartedAt, FinishedAt, Error
        FROM FetchTasks WHERE ${cond}`)).map(toTask));
    }
    return out;
  }
  async markQueued(ids: string[]): Promise<void> {
    for (let i = 0; i < ids.length; i += 500) {
      await this.affected(sql`UPDATE FetchTasks SET Status = 'queued' WHERE Status = 'pending' AND Id IN (${sql.join(ids.slice(i, i + 500).map((x) => sql`${x}`), sql`, `)})`);
    }
  }
  /** queued -> running; false when another worker took it first (or it was skipped meanwhile). */
  async claim(id: string): Promise<boolean> {
    return (await this.affected(sql`UPDATE FetchTasks SET Status = 'running', StartedAt = ${this.now()}, FinishedAt = NULL, Attempts = Attempts + 1 WHERE Id = ${id} AND Status = 'queued'`)) === 1;
  }
  /** A task left running by a worker that died: claimed again (counts as a try). */
  async takeOver(id: string): Promise<boolean> {
    return (await this.affected(sql`UPDATE FetchTasks SET StartedAt = ${this.now()}, FinishedAt = NULL, Attempts = Attempts + 1 WHERE Id = ${id} AND Status = 'running'`)) === 1;
  }
  async finish(id: string, status: 'done' | 'failed' | 'skipped', error?: string): Promise<void> {
    await this.affected(sql`UPDATE FetchTasks SET Status = ${status}, FinishedAt = ${this.now()}, Error = ${error ? error.slice(0, 4000) : null} WHERE Id = ${id}`);
  }
  /** Back to pending, to run again from `notBefore`. countAttempt=false undoes the claim's increment (waiting for Amazon is not a failed try). */
  async reschedule(id: string, notBefore: Date, opts: { countAttempt: boolean; error?: string }): Promise<void> {
    await this.affected(sql`UPDATE FetchTasks SET Status = 'pending', NotBefore = ${toMySqlDateTime(notBefore)}, StartedAt = NULL,
      Attempts = Attempts - ${opts.countAttempt ? 0 : 1}, Error = ${opts.error ? opts.error.slice(0, 4000) : null} WHERE Id = ${id}`);
  }
  /** Every not-yet-running task of a seller (any run) -> skipped. */
  async skipOpenTasksOfSeller(personTokenId: string, reason: string): Promise<number> {
    return this.affected(sql`UPDATE FetchTasks SET Status = 'skipped', FinishedAt = ${this.now()}, Error = ${reason}
      WHERE PersonTokenId = ${personTokenId.toLowerCase()} AND Status IN ('pending', 'queued')`);
  }
  /** Sellers that still have work open from any run: the planner leaves them out so nobody is fetched twice at once. */
  async sellersWithOpenWork(): Promise<Set<string>> {
    return new Set((await this.rows(sql`SELECT DISTINCT PersonTokenId FROM FetchTasks WHERE Status IN ('pending', 'queued', 'running')`)).map((r) => String(r.PersonTokenId)));
  }
  /** Tasks stuck in running/queued (a killed worker): back to pending, or failed after maxAttempts. */
  async recoverStale(olderThan: Date, maxAttempts: number): Promise<number> {
    const cut = toMySqlDateTime(olderThan);
    const failed = await this.affected(sql`UPDATE FetchTasks SET Status = 'failed', FinishedAt = ${this.now()}, Error = 'stopped responding (worker restarted?)'
      WHERE Status = 'running' AND StartedAt < ${cut} AND Attempts >= ${maxAttempts}`);
    const retried = await this.affected(sql`UPDATE FetchTasks SET Status = 'pending', StartedAt = NULL WHERE Status = 'running' AND StartedAt < ${cut}`);
    return failed + retried;
  }
  /** queued tasks the queue no longer knows (Redis lost them): back to pending. */
  async requeueQueued(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.affected(sql`UPDATE FetchTasks SET Status = 'pending' WHERE Status = 'queued' AND Id IN (${sql.join(ids.map((x) => sql`${x}`), sql`, `)})`);
  }
  async queuedIds(): Promise<string[]> {
    return (await this.queuedTasks()).map((t) => t.id);
  }
  async queuedTasks(): Promise<{ id: string; stage: string }[]> {
    return (await this.rows(sql`SELECT Id, Stage FROM FetchTasks WHERE Status = 'queued'`)).map((r) => ({ id: String(r.Id), stage: String(r.Stage) }));
  }
  /** Seconds a finished task of each stage took, averaged over the recent runs (the T of the batch formula). */
  async stageSeconds(sinceRunDate: string): Promise<Record<string, { avg: number; p90: number; n: number }>> {
    const rows = await this.rows<{ Stage: string; s: unknown }>(sql`SELECT Stage, TIMESTAMPDIFF(SECOND, StartedAt, FinishedAt) AS s FROM FetchTasks
      WHERE Status = 'done' AND RunDate >= ${sinceRunDate} AND StartedAt IS NOT NULL AND FinishedAt IS NOT NULL`);
    const by = new Map<string, number[]>();
    for (const r of rows) { const a = by.get(r.Stage) ?? []; a.push(dbNum(r.s)); by.set(r.Stage, a); }
    const out: Record<string, { avg: number; p90: number; n: number }> = {};
    for (const [stage, a] of by) {
      a.sort((x, y) => x - y);
      out[stage] = { avg: a.reduce((s, x) => s + x, 0) / a.length, p90: a[Math.min(a.length - 1, Math.floor(a.length * 0.9))]!, n: a.length };
    }
    return out;
  }
  /** Work seconds per seller in each stage group over recent runs: the T of the batch formula (only measured groups are returned). */
  async groupSecondsPerSeller(sinceRunDate: string): Promise<Record<string, { seconds: number; sellers: number }>> {
    const rows = await this.rows<{ g: string; s: unknown; n: unknown }>(sql`SELECT
        CASE WHEN Stage LIKE 'requestReport:%' THEN 'reportRequest' WHEN Stage LIKE 'collectReport:%' THEN 'reportCollect' ELSE 'api' END AS g,
        SUM(TIMESTAMPDIFF(SECOND, StartedAt, FinishedAt)) AS s, COUNT(DISTINCT RunDate, PersonTokenId) AS n
      FROM FetchTasks WHERE Status = 'done' AND RunDate >= ${sinceRunDate} AND StartedAt IS NOT NULL AND FinishedAt IS NOT NULL GROUP BY g`);
    return Object.fromEntries(rows.map((r) => [r.g, { seconds: dbNum(r.s), sellers: dbNum(r.n) }]));
  }
  /**
   * The seller's first fetch: the earliest run that has tasks for this token, with its task counts (eStore Factory keeps "Open tool"
   * locked until it is finished). null = no task yet.
   */
  async firstRunOfToken(personTokenId: string): Promise<{ runDate: string; total: number; open: number; done: number } | null> {
    const tok = personTokenId.toLowerCase();
    const r = (await this.rows<{ RunDate: unknown; total: unknown; open: unknown; done: unknown }>(sql`
      SELECT t.RunDate, COUNT(*) AS total, SUM(t.Status IN ('pending', 'queued', 'running')) AS open, SUM(t.Status = 'done') AS done
      FROM FetchTasks t WHERE t.PersonTokenId = ${tok}
        AND t.RunDate = (SELECT MIN(f.RunDate) FROM FetchTasks f WHERE f.PersonTokenId = ${tok})
      GROUP BY t.RunDate`))[0];
    return r ? { runDate: ymd(r.RunDate), total: dbNum(r.total), open: dbNum(r.open), done: dbNum(r.done) } : null;
  }
  async counts(runDate: string): Promise<{ stage: string; status: TaskStatus; n: number }[]> {
    return (await this.rows<{ Stage: string; Status: TaskStatus; n: unknown }>(sql`SELECT Stage, Status, COUNT(*) AS n FROM FetchTasks WHERE RunDate = ${runDate} GROUP BY Stage, Status`))
      .map((r) => ({ stage: r.Stage, status: r.Status, n: dbNum(r.n) }));
  }
  async openCount(runDate: string): Promise<number> {
    return dbNum((await this.rows(sql`SELECT COUNT(*) AS n FROM FetchTasks WHERE RunDate = ${runDate} AND Status IN ('pending', 'queued', 'running')`))[0]!.n);
  }
  async failedTasks(runDate: string): Promise<FetchTask[]> {
    return (await this.rows(sql`SELECT * FROM FetchTasks WHERE RunDate = ${runDate} AND Status = 'failed' ORDER BY Stage`)).map(toTask);
  }

  // ---------------------------------------------------------------- reports
  async ensureReport(runDate: string, personTokenId: string, reportType: string): Promise<ReportRequest> {
    await this.affected(sql`INSERT IGNORE INTO ReportRequests (Id, RunDate, PersonTokenId, ReportType) VALUES (${newGuid()}, ${runDate}, ${personTokenId.toLowerCase()}, ${reportType})`);
    return (await this.getReport(runDate, personTokenId, reportType))!;
  }
  async getReport(runDate: string, personTokenId: string, reportType: string): Promise<ReportRequest | null> {
    const r = (await this.rows(sql`SELECT * FROM ReportRequests WHERE RunDate = ${runDate} AND PersonTokenId = ${personTokenId.toLowerCase()} AND ReportType = ${reportType}`))[0];
    return r ? toReport(r) : null;
  }
  async reportRequested(id: string, reportId: string | null, error: string | null): Promise<void> {
    await this.affected(sql`UPDATE ReportRequests SET ReportId = ${reportId}, ProcessingStatus = ${reportId ? 'IN_QUEUE' : null}, DocumentId = NULL, RequestedAt = ${this.now()},
      Attempts = Attempts + 1, Error = ${error} WHERE Id = ${id}`);
  }
  async reportChecked(id: string, processingStatus: string | null, documentId: string | null): Promise<void> {
    await this.affected(sql`UPDATE ReportRequests SET ProcessingStatus = ${processingStatus}, DocumentId = ${documentId}, LastCheckedAt = ${this.now()} WHERE Id = ${id}`);
  }
  async reportStored(id: string, error: string | null): Promise<void> {
    await this.affected(sql`UPDATE ReportRequests SET StoredAt = ${error ? null : this.now()}, Error = ${error} WHERE Id = ${id}`);
  }
  /** Reports given up on (failed too often) in a run: the daily email's review list. */
  async reportsNeedingReview(runDate: string): Promise<(ReportRequest & { error: string | null })[]> {
    return (await this.rows(sql`SELECT * FROM ReportRequests WHERE RunDate = ${runDate} AND StoredAt IS NULL AND Error IS NOT NULL`))
      .map((r) => ({ ...toReport(r), error: (r.Error as string | null) ?? null }));
  }

  // ---------------------------------------------------------------- seller access
  async noAccessSellers(): Promise<{ personTokenId: string; since: Date; lastCheckedAt: Date; note: string | null }[]> {
    return (await this.rows(sql`SELECT * FROM SellerAccess WHERE Status = 'no_access'`))
      .map((r) => ({ personTokenId: String(r.PersonTokenId), since: dbDate(r.Since), lastCheckedAt: dbDate(r.LastCheckedAt), note: (r.Note as string | null) ?? null }));
  }
  async markNoAccess(personTokenId: string, note: string): Promise<void> {
    const now = this.now();
    await this.affected(sql`INSERT INTO SellerAccess (PersonTokenId, Status, Since, LastCheckedAt, Refusals, Note) VALUES (${personTokenId.toLowerCase()}, 'no_access', ${now}, ${now}, 1, ${note})
      ON DUPLICATE KEY UPDATE Since = IF(Status = 'no_access', Since, VALUES(Since)), Status = 'no_access', LastCheckedAt = VALUES(LastCheckedAt), Refusals = Refusals + 1, Note = VALUES(Note)`);
  }
  async markAccessOk(personTokenId: string): Promise<void> {
    await this.affected(sql`UPDATE SellerAccess SET Status = 'ok', LastCheckedAt = ${this.now()}, Refusals = 0 WHERE PersonTokenId = ${personTokenId.toLowerCase()}`);
  }
  async touchAccessCheck(personTokenId: string): Promise<void> {
    await this.affected(sql`UPDATE SellerAccess SET LastCheckedAt = ${this.now()}, Refusals = Refusals + 1 WHERE PersonTokenId = ${personTokenId.toLowerCase()}`);
  }
}
