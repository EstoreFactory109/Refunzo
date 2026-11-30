/**
 * The engine of the stage-by-stage fetch, free of BullMQ so it can be driven by tests:
 *   planDay        once a day: who is fetched, the day's tasks, and the concurrency per stage group (the batch formula)
 *   readyTasks     pending tasks whose time has come and whose dependencies are finished
 *   executeTask    claim one task, run its stage, record the outcome
 *   finishRuns     a run with no open task left gets its summary (and the daily email)
 */
import { addDays } from '../common/dates.js';
import type { AmazonRegionViewModel } from '../models/viewModels.js';
import type { FetchTask } from '../repositories/fetchRepository.js';
import { regionFor } from './jobs.js';
import { MAX_ATTEMPTS, REPORT_TYPES, dependenciesMet, groupOf, initialTasks, probeTask, runStage, runDateOf, type StageDeps, type StageGroup } from './stages.js';
import { TokenRevokedError } from './tokenCache.js';

export const GROUPS: StageGroup[] = ['api', 'reportRequest', 'reportCollect'];

export interface PlanConfig {
  /** hours each stage group is given per day (the W of the formula) */
  windowHours: Record<StageGroup, number>;
  /** never more than this many tasks of a group at once per worker */
  maxConcurrency: Record<StageGroup, number>;
  /** T used until enough runs have been measured: seconds of work per seller in each group */
  fallbackSeconds: Record<StageGroup, number>;
  /** K: worker processes taking tasks */
  workerCount: number;
  /** share of each window actually planned (room for retries) */
  safety: number;
  /** a no-access seller is probed again after this many days */
  probeEveryDays: number;
}

export interface GroupPlan { n: number; windowHours: number; tSeconds: number; tSource: 'measured' | 'fallback'; inFlight: number; perWorker: number; cap: number; needWorkers: number | null }
export interface DayPlan { runDate: string; sellers: number; skippedOpenWork: number; noAccess: number; probes: number; workerCount: number; groups: Record<StageGroup, GroupPlan> }

export interface EngineDeps extends StageDeps {
  regions: () => Promise<AmazonRegionViewModel[]>;
  plan: PlanConfig;
  sendOpsAlert?: (subject: string, body: string) => Promise<void>;
}

const RETRY_MS = 10 * 60_000;

/**
 * The user's batch formula, per stage group: perWorker = ceil( N / (W x K) x T ), W and T in hours, W reduced by the safety share.
 * When that exceeds the cap, the cap is used and `needWorkers` says how many workers the day would really need.
 */
export function computeGroupPlan(n: number, windowHours: number, tSeconds: number, workers: number, cap: number, safety: number, tSource: GroupPlan['tSource']): GroupPlan {
  const w = Math.max(windowHours * safety, 0.01);
  const inFlight = (n / w) * (tSeconds / 3600);
  const wanted = Math.max(1, Math.ceil(inFlight / Math.max(workers, 1)));
  return { n, windowHours, tSeconds: Math.round(tSeconds), tSource, inFlight: Math.round(inFlight * 10) / 10, perWorker: Math.min(wanted, cap), cap, needWorkers: wanted > cap ? Math.ceil(inFlight / cap) : null };
}

export async function planDay(d: EngineDeps): Promise<DayPlan | null> {
  const runDate = runDateOf(d.today());
  if (await d.repos.fetch.getRun(runDate)) return null; // already planned today (a restart re-runs the boot job)
  const tokens = await d.repos.personTokens.getAllTokensWithoutError();
  const open = await d.repos.fetch.sellersWithOpenWork();
  const noAccess = new Map((await d.repos.fetch.noAccessSellers()).map((s) => [s.personTokenId, s]));
  const probeBefore = addDays(d.now(), -d.plan.probeEveryDays).getTime();

  const eligible = tokens.filter((t) => !open.has(t.id.toLowerCase()) && !noAccess.has(t.id.toLowerCase()));
  const probes = tokens.filter((t) => !open.has(t.id.toLowerCase()) && (noAccess.get(t.id.toLowerCase())?.lastCheckedAt.getTime() ?? Infinity) < probeBefore);

  const busy = tokens.filter((t) => open.has(t.id.toLowerCase())).length;
  // the slots serve every open seller, also those still busy from an earlier run: sizing them for today's new sellers alone
  // left a few-seller day with 1 slot while hundreds of sellers' work from the day before was still waiting
  const groups = await slotPlan(d, eligible.length + busy);
  const plan: DayPlan = { runDate, sellers: eligible.length, skippedOpenWork: busy, noAccess: noAccess.size, probes: probes.length, workerCount: d.plan.workerCount, groups };

  await d.repos.fetch.startRun(runDate, plan);
  await d.repos.fetch.addTasks([...eligible.flatMap((t) => initialTasks(t, runDate)), ...probes.map((t) => probeTask(t, runDate))]);
  d.log(`Fetch plan ${runDate}: ${plan.sellers} sellers (${plan.skippedOpenWork} still busy from an earlier run, ${plan.noAccess} without access, ${plan.probes} probed); `
    + GROUPS.map((g) => `${g} ${groups[g].perWorker}/worker (T ${groups[g].tSeconds}s ${groups[g].tSource}${groups[g].needWorkers ? `, needs ${groups[g].needWorkers} workers` : ''})`).join(', '));
  return plan;
}

/** The batch formula for each stage group, for `n` sellers with work to do; T from the last 7 days once 20 sellers are measured. */
export async function slotPlan(d: EngineDeps, n: number): Promise<Record<StageGroup, GroupPlan>> {
  const measured = await d.repos.fetch.groupSecondsPerSeller(runDateOf(addDays(d.today(), -7)));
  const groups = {} as Record<StageGroup, GroupPlan>;
  for (const g of GROUPS) {
    const m = measured[g];
    const useMeasured = m !== undefined && m.sellers >= 20;
    groups[g] = computeGroupPlan(n, d.plan.windowHours[g], useMeasured ? m.seconds / m.sellers : d.plan.fallbackSeconds[g], d.plan.workerCount,
      d.plan.maxConcurrency[g], d.plan.safety, useMeasured ? 'measured' : 'fallback');
  }
  return groups;
}

/**
 * Slots per group right now: the larger of today's plan and the formula for every seller that still has open work (any run).
 * Re-checked every maintenance round, so a backlog from an earlier day never runs on a small day's slots.
 */
export async function currentSlots(d: EngineDeps): Promise<Record<StageGroup, number>> {
  const live = await slotPlan(d, (await d.repos.fetch.sellersWithOpenWork()).size);
  const planned = ((await d.repos.fetch.getRun(runDateOf(d.today())))?.plan as DayPlan | undefined)?.groups;
  return Object.fromEntries(GROUPS.map((g) => [g, Math.max(live[g].perWorker, planned?.[g]?.perWorker ?? 1)])) as Record<StageGroup, number>;
}

/** Order inside one batch: report requests by type (FEES for everyone first), everything else by run then stage. */
const rank = (t: FetchTask) => {
  const i = t.stage.startsWith('requestReport:') ? REPORT_TYPES.indexOf(t.stage.slice(14) as (typeof REPORT_TYPES)[number]) : -1;
  return `${t.runDate}|${i >= 0 ? i : 9}|${t.stage}`;
};

export async function readyTasks(d: EngineDeps, perStage = 1000): Promise<FetchTask[]> {
  const due = await d.repos.fetch.duePending(perStage);
  if (due.length === 0) return [];
  const keys = [...new Map(due.map((t) => [`${t.runDate}|${t.personTokenId}`, { runDate: t.runDate, personTokenId: t.personTokenId }])).values()];
  const all = await d.repos.fetch.tasksOfRuns(keys);
  const bySeller = new Map<string, FetchTask[]>();
  for (const t of all) { const k = `${t.runDate}|${t.personTokenId}`; bySeller.set(k, [...(bySeller.get(k) ?? []), t]); }
  // Amazon gives each seller one sales-number line (1 call / 2 s): a second chunk of the same seller would only hold a slot while it waits
  const salesBusy = new Set(all.filter((t) => t.stage === 'unitsSold' && (t.status === 'queued' || t.status === 'running')).map((t) => t.personTokenId));
  return due.filter((t) => dependenciesMet(t, bySeller.get(`${t.runDate}|${t.personTokenId}`) ?? [])).sort((a, b) => rank(a).localeCompare(rank(b)))
    .filter((t) => {
      if (t.stage !== 'unitsSold') return true;
      if (salesBusy.has(t.personTokenId)) return false;
      salesBusy.add(t.personTokenId);
      return true;
    });
}

/**
 * `redelivered`: BullMQ handed this job out again because the worker running it died (a deploy or a crash: its lock ran out).
 * The task is then still marked running; it is taken over at once instead of waiting for the 3-hour stale-task sweep.
 */
export async function executeTask(taskId: string, d: EngineDeps, opts: { redelivered?: boolean } = {}): Promise<string> {
  const f = d.repos.fetch;
  if (!(await f.claim(taskId))) {
    if (!opts.redelivered || !(await f.takeOver(taskId))) return 'not claimable';
    d.log(`Fetch task ${taskId}: taken over from a worker that stopped`);
  }
  const task = (await f.getTask(taskId))!;
  const token = await d.repos.personTokens.getTokenById(task.personTokenId);
  if (!token || !token.isActive) { await f.finish(task.id, 'skipped', 'seller removed'); return 'skipped'; }
  if (token.isInError) { await f.finish(task.id, 'skipped', 'token in error'); return 'skipped'; }
  const region = regionFor(await d.regions(), token);
  if (!region.apiEndpoint) { // a blank or unknown region has no Amazon address to call: say so once (daily email) and stop the seller
    const reason = `no Amazon region for this seller (Region "${token.region ?? ''}"): fix PersonTokens.Region`;
    await f.finish(task.id, 'failed', reason);
    await f.skipOpenTasksOfSeller(token.id, reason);
    d.log(`Fetch ${task.stage} ${token.sellerPartnerId}: ${reason}`);
    return 'stopSeller';
  }
  const who = `${task.stage}${task.chunk ? `[${task.chunk}]` : ''} ${token.sellerName ?? ''} - ${token.sellerPartnerId}`;
  const started = Date.now();
  try {
    const out = await runStage({ task, token, region }, d);
    if ('spawn' in out && out.spawn?.length) await f.addTasks(out.spawn); // children first: a finished parent always has its children recorded
    switch (out.kind) {
      case 'done': await f.finish(task.id, 'done', out.note); break;
      case 'later': await f.reschedule(task.id, out.at, { countAttempt: out.countAttempt, error: out.note }); break;
      case 'stopSeller':
        await f.finish(task.id, 'skipped', out.reason);
        await f.skipOpenTasksOfSeller(token.id, out.reason);
        break;
      case 'failed': await retryOrFail(task, out.error, d); break;
    }
    d.log(`Fetch ${who}: ${out.kind}${'note' in out && out.note ? ` (${out.note})` : ''} in ${Math.round((Date.now() - started) / 1000)}s`);
    return out.kind;
  } catch (e) {
    if (e instanceof TokenRevokedError) {
      await f.finish(task.id, 'skipped', e.message);
      await f.skipOpenTasksOfSeller(token.id, 'access token cannot be renewed');
      d.log(`Fetch ${who}: seller stopped, ${e.message}`);
      return 'stopSeller';
    }
    const msg = e instanceof Error ? `${e.message}\n${e.stack ?? ''}` : String(e);
    await retryOrFail(task, msg, d);
    d.log(`Fetch ${who}: error ${msg}`);
    return 'error';
  }
}

async function retryOrFail(task: FetchTask, error: string, d: EngineDeps) {
  if (task.attempts < MAX_ATTEMPTS) await d.repos.fetch.reschedule(task.id, new Date(d.now().getTime() + RETRY_MS * task.attempts), { countAttempt: true, error });
  else await d.repos.fetch.finish(task.id, 'failed', error);
}

/** Runs with no open task left: summary row + the daily email. */
export async function finishRuns(d: EngineDeps): Promise<string[]> {
  const finished: string[] = [];
  for (const runDate of await d.repos.fetch.unfinishedRuns()) {
    if ((await d.repos.fetch.openCount(runDate)) > 0) continue;
    const run = await d.repos.fetch.getRun(runDate);
    const counts = await d.repos.fetch.counts(runDate);
    const failed = await d.repos.fetch.failedTasks(runDate);
    const review = await d.repos.fetch.reportsNeedingReview(runDate);
    const noAccess = (await d.repos.fetch.noAccessSellers()).filter((s) => runDateOf(s.since) === runDate);
    const total = (status: string) => counts.filter((c) => c.status === status).reduce((s, c) => s + c.n, 0);
    const summary = { done: total('done'), failed: total('failed'), skipped: total('skipped'), failedTasks: failed.length, reportsToReview: review.length, newNoAccess: noAccess.length };
    if (!(await d.repos.fetch.finishRun(runDate, summary))) continue; // closed by another worker process: one email per day
    finished.push(runDate);
    const plan = run?.plan as DayPlan | undefined;
    const lines = [
      `Daily fetch ${runDate} finished.`,
      `Sellers planned: ${plan?.sellers ?? '?'} (still busy from an earlier run: ${plan?.skippedOpenWork ?? 0}; without access: ${plan?.noAccess ?? 0}).`,
      `Tasks: ${summary.done} done, ${summary.failed} failed, ${summary.skipped} skipped.`,
      ...GROUPS.filter((g) => plan?.groups[g]?.needWorkers).map((g) => `Capacity: the ${g} work would need ${plan!.groups[g].needWorkers} workers at the current cap.`),
      ...(noAccess.length ? ['', `Sellers newly marked "no access" (403 on shipments and reports; probed again weekly):`, ...noAccess.map((s) => `  ${s.note ?? s.personTokenId}`)] : []),
      ...(review.length ? ['', 'Reports needing a look:', ...review.map((r) => `  ${r.personTokenId} ${r.reportType}: ${r.error}`)] : []),
      ...(failed.length ? ['', 'Failed tasks (first 30):', ...failed.slice(0, 30).map((t) => `  ${t.personTokenId} ${t.stage}${t.chunk ? `[${t.chunk}]` : ''}: ${(t.error ?? '').split('\n')[0]}`)] : []),
    ];
    d.log(lines.join(' | '));
    await d.sendOpsAlert?.(`daily fetch ${runDate}: ${summary.done} done, ${summary.failed} failed`, lines.join('\n'));
  }
  return finished;
}
