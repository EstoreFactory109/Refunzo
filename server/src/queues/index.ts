/**
 * BullMQ wiring of the stage-by-stage fetch (src/workers/fetchEngine.ts) and the scheduler jobs of the former Windows service.
 *   refunds-scheduler       repeatable jobs: daily-plan (midnight), dispatch (every minute), maintenance (every 15 min),
 *                           new-client-poll (every 30 min), weekly-status (Monday midnight), monthly-report (MONTHLY_REPORT_CRON)
 *   refunds-api             stage tasks: seller name, shipments, shipment items, units sold, cleanup, backend fees
 *   refunds-report-request  stage tasks: ask Amazon for a report
 *   refunds-report-collect  stage tasks: look at a report, download and store it when built
 * The status of every task lives in MySQL (FetchTasks): a job only carries the task id, so a lost or repeated job is harmless.
 * Queue and job names use '-' because BullMQ forbids ':' in them.
 */
import { Queue, Worker, type ConnectionOptions, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import { GROUPS, currentSlots, executeTask, finishRuns, planDay, readyTasks, type DayPlan, type EngineDeps } from '../workers/fetchEngine.js';
import type { JobDeps, JobState } from '../workers/jobs.js';
import { monthlyReport, newClientPoll, weeklyStatus } from '../workers/jobs.js';
import { MAX_ATTEMPTS, groupOf, runDateOf, type StageGroup } from '../workers/stages.js';

export const QUEUE_SCHEDULER = 'refunds-scheduler';
export const STAGE_QUEUES: Record<StageGroup, string> = { api: 'refunds-api', reportRequest: 'refunds-report-request', reportCollect: 'refunds-report-collect' };
export const NEW_CLIENT_POLL_MS = 30 * 60_000;
export const DISPATCH_EVERY_MS = 60_000;
export const MAINTENANCE_EVERY_MS = 15 * 60_000;
export const DAILY_CRON = '0 0 * * *';
export const WEEKLY_CRON = '0 0 * * 1';
/** the 6th at 08:00 (MONTHLY_REPORT_CRON) */
export const MONTHLY_REPORT_CRON = '0 8 6 * *';
/** eStore Factory commission usage (src/esf/usage.ts) */
export const ESF_USAGE_EVERY_MS = 15 * 60_000;
/** a task "running" this long belongs to a worker that died: it is retried */
const STALE_MS = 3 * 3_600_000;

export interface TaskJobData { taskId: string }

export class RedisJobState implements JobState {
  constructor(private readonly redis: Redis, private readonly prefix = 'refunds:state:') {}
  async has(key: string, member: string): Promise<boolean> { return (await this.redis.sismember(this.prefix + key, member)) === 1; }
  async add(key: string, member: string, ttlSeconds?: number): Promise<void> {
    await this.redis.sadd(this.prefix + key, member);
    if (ttlSeconds) await this.redis.expire(this.prefix + key, ttlSeconds, 'NX');
  }
  async members(key: string): Promise<string[]> { return this.redis.smembers(this.prefix + key); }
  async remove(key: string, member: string): Promise<void> { await this.redis.srem(this.prefix + key, member); }
}

export interface Queues {
  scheduler: Queue;
  stages: Record<StageGroup, Queue<TaskJobData>>;
  close(): Promise<void>;
}

export function createQueues(connection: ConnectionOptions, prefix = 'refunds'): Queues {
  const scheduler = new Queue(QUEUE_SCHEDULER, { connection, prefix, defaultJobOptions: { attempts: 1, removeOnComplete: { count: 100 }, removeOnFail: { count: 100 } } });
  // removed on completion: the same task id may be queued again later (a report that was not built yet)
  const stage = (name: string) => new Queue<TaskJobData>(name, { connection, prefix, defaultJobOptions: { attempts: 1, removeOnComplete: true, removeOnFail: true } });
  const stages = { api: stage(STAGE_QUEUES.api), reportRequest: stage(STAGE_QUEUES.reportRequest), reportCollect: stage(STAGE_QUEUES.reportCollect) };
  return { scheduler, stages, close: async () => { for (const q of [scheduler, ...Object.values(stages)]) await q.close(); } };
}

/** upsertJobScheduler keeps exactly one repeatable definition per id across restarts. */
export async function registerSchedulers(q: Queues, tz: string, o: { esfUsage?: boolean; monthlyReportCron?: string } = {}): Promise<void> {
  await q.scheduler.removeJobScheduler('daily-fanout'); // the per-seller pipeline it fed is gone
  await q.scheduler.upsertJobScheduler('daily-plan', { pattern: DAILY_CRON, tz }, { name: 'daily-plan' });
  await q.scheduler.upsertJobScheduler('dispatch', { every: DISPATCH_EVERY_MS }, { name: 'dispatch' });
  await q.scheduler.upsertJobScheduler('maintenance', { every: MAINTENANCE_EVERY_MS }, { name: 'maintenance' });
  // the original slept 30 minutes BEFORE its first search, so the first run is 30 minutes after start-up
  await q.scheduler.upsertJobScheduler('new-client-poll', { every: NEW_CLIENT_POLL_MS, startDate: new Date(Date.now() + NEW_CLIENT_POLL_MS) }, { name: 'new-client-poll' });
  await q.scheduler.upsertJobScheduler('weekly-status', { pattern: WEEKLY_CRON, tz }, { name: 'weekly-status' });
  // the monthly client report; whether it actually sends is up to EMAIL_TOGGLE_SendClientMonthlyReportEmail
  await q.scheduler.upsertJobScheduler('monthly-report', { pattern: o.monthlyReportCron ?? MONTHLY_REPORT_CRON, tz }, { name: 'monthly-report' });
  if (o.esfUsage) await q.scheduler.upsertJobScheduler('esf-usage-push', { every: ESF_USAGE_EVERY_MS }, { name: 'esf-usage-push' });
  else await q.scheduler.removeJobScheduler('esf-usage-push');
}

/** Plan the day at start-up too (planDay does nothing when today is already planned), and tidy up after an unclean stop. */
export async function enqueueBootJobs(q: Queues, today: Date): Promise<void> {
  const day = runDateOf(today);
  await q.scheduler.add('maintenance', {}, { jobId: `boot-maintenance-${Date.now()}` });
  await q.scheduler.add('daily-plan', {}, { jobId: `boot-plan-${day}` });
  if (today.getUTCDay() === 1) await q.scheduler.add('weekly-status', {}, { jobId: `boot-weekly-${day}` }); // the weekly thread ran at once on a Monday start
}

/**
 * Stages that go to the FRONT of their queue: a seller's report requests wait for its shipments task, and each finished
 * shipments task adds dozens of shipmentItems behind it; first-in-first-out would hold the report requests back for hours.
 */
export const URGENT_STAGES = ['shipments', 'sellerName'];

/** Ready tasks -> their stage queue. The job id is the task id, so a task is never queued twice at the same time. */
export async function dispatch(q: Queues, engine: EngineDeps): Promise<number> {
  const ready = await readyTasks(engine);
  if (ready.length === 0) return 0;
  await engine.repos.fetch.markQueued(ready.map((t) => t.id));
  for (const g of GROUPS) {
    const jobs = ready.filter((t) => groupOf(t.stage) === g)
      .map((t) => ({ name: t.stage.replace(':', '-'), data: { taskId: t.id }, opts: { jobId: t.id, ...(URGENT_STAGES.includes(t.stage) ? { lifo: true } : {}) } }));
    if (jobs.length) await q.stages[g].addBulk(jobs);
  }
  return ready.length;
}

/** Tasks of dead workers back to pending, queued tasks Redis lost back to pending, finished runs closed (summary + email). */
export async function maintenance(q: Queues, engine: EngineDeps): Promise<{ recovered: number; requeued: number; finished: string[] }> {
  const recovered = await engine.repos.fetch.recoverStale(new Date(engine.now().getTime() - STALE_MS), MAX_ATTEMPTS);
  const lost: string[] = [];
  let promoted = 0;
  for (const { id, stage } of await engine.repos.fetch.queuedTasks()) {
    let job: Job | undefined;
    for (const g of GROUPS) if ((job = await q.stages[g].getJob(id))) break;
    if (!job) { lost.push(id); continue; }
    // urgent tasks queued behind others (before the lifo rule existed, or by a re-queue) move to the front
    if (URGENT_STAGES.includes(stage) && (await job.getState()) === 'waiting') {
      try { await job.changePriority({ lifo: true }); promoted++; } catch { /* started meanwhile */ }
    }
  }
  await engine.repos.fetch.requeueQueued(lost);
  const finished = await finishRuns(engine);
  if (recovered || lost.length || promoted) engine.log(`Fetch maintenance: ${recovered} stuck tasks recovered, ${lost.length} lost queued tasks re-queued, ${promoted} urgent tasks moved to the front`);
  return { recovered, requeued: lost.length, finished };
}

export interface WorkerOptions {
  connection: ConnectionOptions;
  prefix?: string;
  queues: Queues;
  jobs: JobDeps;
  engine: EngineDeps;
  /** concurrency until the day's plan says otherwise */
  concurrency: Record<StageGroup, number>;
  /** eStore Factory commission usage push; absent = the job does nothing */
  esfUsage?: () => Promise<unknown>;
}

export function startWorkers(o: WorkerOptions): { close(): Promise<void>; stages: Record<StageGroup, Worker<TaskJobData>>; scheduler: Worker; applyPlan(plan: DayPlan): void } {
  const prefix = o.prefix ?? 'refunds';
  const stageWorker = (g: StageGroup) => new Worker<TaskJobData>(STAGE_QUEUES[g], (job) => executeTask(job.data.taskId, o.engine, { redelivered: job.stalledCounter > 0 }), {
    connection: o.connection, prefix, concurrency: o.concurrency[g], lockDuration: 10 * 60_000,
  });
  const stages = { api: stageWorker('api'), reportRequest: stageWorker('reportRequest'), reportCollect: stageWorker('reportCollect') };
  const applyPlan = (plan: DayPlan) => {
    for (const g of GROUPS) if (plan.groups[g]) stages[g].concurrency = plan.groups[g].perWorker;
    o.engine.log(`Fetch concurrency: ${GROUPS.map((g) => `${g} ${stages[g].concurrency}`).join(', ')}`);
  };
  /** Slots for all open work (any run), never below today's plan; logged only when they change. */
  const rebalance = async () => {
    const slots = await currentSlots(o.engine);
    if (GROUPS.every((g) => stages[g].concurrency === slots[g])) return;
    for (const g of GROUPS) stages[g].concurrency = slots[g];
    o.engine.log(`Fetch concurrency for all open work: ${GROUPS.map((g) => `${g} ${slots[g]}`).join(', ')}`);
  };
  const scheduler = new Worker(QUEUE_SCHEDULER, async (job) => {
    switch (job.name) {
      case 'daily-plan': { const plan = await planDay(o.engine); if (plan) { applyPlan(plan); await rebalance(); } return plan?.sellers ?? 0; }
      case 'dispatch': return dispatch(o.queues, o.engine);
      case 'maintenance': { const r = await maintenance(o.queues, o.engine); await rebalance(); return r; }
      case 'new-client-poll': return newClientPoll(o.jobs);
      case 'weekly-status': return weeklyStatus(o.jobs);
      case 'monthly-report': return monthlyReport(o.jobs);
      case 'esf-usage-push': return o.esfUsage ? o.esfUsage() : 0;
      default: throw new Error(`Unknown scheduler job ${job.name}`);
    }
  }, { connection: o.connection, prefix, concurrency: 3, lockDuration: 10 * 60_000 });
  for (const w of [...Object.values(stages), scheduler]) w.on('failed', (job, err) => o.engine.log(`Job ${job?.name} ${job?.id} failed: ${err.message}`));

  // a restart mid-day gets the slots for the open work straight away
  void rebalance().catch((e) => o.engine.log(`Fetch concurrency check failed: ${(e as Error).message}`));
  return { stages, scheduler, applyPlan, close: async () => { for (const w of [...Object.values(stages), scheduler]) await w.close(); } };
}
