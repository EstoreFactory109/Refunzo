/**
 * BullMQ wiring for the former Windows service.
 *   queue refunds-token     one job per seller run (processToken): concurrency 5, at most one job STARTED every 15 s (the original started a token every
 *                           15 s in batches of 5), attempts 1 (the original never retried)
 *   queue refunds-scheduler three repeatable jobs: daily-fanout (midnight), new-client-poll (every 30 min), weekly-status (Monday midnight)
 * Queue and job names use '-' because BullMQ forbids ':' in them.
 */
import { Queue, QueueEvents, Worker, type ConnectionOptions, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import type { PersonTokens } from '../db/schema/entities.js';
import type { JobDeps, JobState, QueuedToken } from '../workers/jobs.js';
import { dailyFanout, newClientPoll, regionFor, weeklyStatus } from '../workers/jobs.js';
import { processToken, type PipelineDeps } from '../workers/tokenPipeline.js';

export const QUEUE_TOKEN = 'refunds-token';
export const QUEUE_SCHEDULER = 'refunds-scheduler';
export const TOKEN_START_INTERVAL_MS = 15_000;
export const TOKEN_CONCURRENCY = 5;
export const NEW_CLIENT_POLL_MS = 30 * 60_000;
export const DAILY_CRON = '0 0 * * *';
export const WEEKLY_CRON = '0 0 * * 1';

export interface TokenJobData { tokenId: string }

export class RedisJobState implements JobState {
  constructor(private readonly redis: Redis, private readonly prefix = 'refunds:state:') {}
  async has(key: string, member: string): Promise<boolean> { return (await this.redis.sismember(this.prefix + key, member)) === 1; }
  async add(key: string, member: string, ttlSeconds?: number): Promise<void> {
    await this.redis.sadd(this.prefix + key, member);
    if (ttlSeconds) await this.redis.expire(this.prefix + key, ttlSeconds, 'NX');
  }
}

export interface Queues {
  token: Queue<TokenJobData>;
  scheduler: Queue;
  tokenEvents: QueueEvents;
  close(): Promise<void>;
}

export function createQueues(connection: ConnectionOptions, prefix = 'refunds'): Queues {
  const token = new Queue<TokenJobData>(QUEUE_TOKEN, { connection, prefix, defaultJobOptions: { attempts: 1, removeOnComplete: { age: 86400, count: 1000 }, removeOnFail: { age: 7 * 86400 } } });
  const scheduler = new Queue(QUEUE_SCHEDULER, { connection, prefix, defaultJobOptions: { attempts: 1, removeOnComplete: { count: 100 }, removeOnFail: { count: 100 } } });
  const tokenEvents = new QueueEvents(QUEUE_TOKEN, { connection, prefix });
  return { token, scheduler, tokenEvents, close: async () => { await tokenEvents.close(); await token.close(); await scheduler.close(); } };
}

/** upsertJobScheduler keeps exactly one repeatable definition per id across restarts. */
export async function registerSchedulers(q: Queues, tz: string): Promise<void> {
  await q.scheduler.upsertJobScheduler('daily-fanout', { pattern: DAILY_CRON, tz }, { name: 'daily-fanout' });
  // the original slept 30 minutes BEFORE its first search, so the first run is 30 minutes after start-up
  await q.scheduler.upsertJobScheduler('new-client-poll', { every: NEW_CLIENT_POLL_MS, startDate: new Date(Date.now() + NEW_CLIENT_POLL_MS) }, { name: 'new-client-poll' });
  await q.scheduler.upsertJobScheduler('weekly-status', { pattern: WEEKLY_CRON, tz }, { name: 'weekly-status' });
}

/** The service also ran its daily pass the moment it started. */
export async function enqueueBootFanout(q: Queues, today: Date): Promise<void> {
  await q.scheduler.add('daily-fanout', {}, { jobId: `boot-${today.toISOString().slice(0, 10)}` });
}

/** The weekly thread ran at once when the service started on a Monday. */
export async function enqueueBootWeekly(q: Queues, today: Date): Promise<boolean> {
  if (today.getUTCDay() !== 1) return false;
  await q.scheduler.add('weekly-status', {}, { jobId: `boot-weekly-${today.toISOString().slice(0, 10)}` });
  return true;
}

export function tokenEnqueuer(q: Queues, today: () => Date): JobDeps['enqueueToken'] {
  return async (token: PersonTokens, kind): Promise<QueuedToken> => {
    const jobId = `${kind === 'daily' ? 'token' : 'newclient'}-${token.id.toLowerCase()}-${today().toISOString().slice(0, 10)}`;
    const job = await q.token.add('process-token', { tokenId: token.id }, { jobId });
    return { done: job.waitUntilFinished(q.tokenEvents).then(() => undefined) };
  };
}

const LOCK_TTL_MS = 6 * 3_600_000;
const RELEASE = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end`;

/**
 * One seller run. A Redis lock per token keeps the daily and the new-client runs of the same token from overlapping (the original could run both
 * at once, PARITY-QUIRK 30); a run that finds the lock taken is skipped.
 */
export async function runTokenJob(job: Pick<Job<TokenJobData>, 'data' | 'id'>, redis: Redis, deps: Omit<PipelineDeps, never>, loadRegions: () => ReturnType<JobDeps['repos']['amazonRegions']['getAllRegions']>): Promise<'done' | 'skipped' | 'missing'> {
  const token = await deps.repos.personTokens.getTokenById(job.data.tokenId);
  if (!token) return 'missing';
  const key = `refunds:lock:token:${token.id.toLowerCase()}`;
  const owner = `${job.id}`;
  if ((await redis.set(key, owner, 'PX', LOCK_TTL_MS, 'NX')) !== 'OK') {
    deps.log(`Token ${token.sellerPartnerId} is already being processed, skipping ${job.id}`);
    return 'skipped';
  }
  try {
    await processToken(token, regionFor(await loadRegions(), token), deps);
    return 'done';
  } finally {
    await redis.eval(RELEASE, 1, key, owner);
  }
}

export interface WorkerOptions {
  connection: ConnectionOptions;
  prefix?: string;
  redis: Redis;
  pipeline: PipelineDeps;
  jobs: JobDeps;
}

export function startWorkers(o: WorkerOptions): { close(): Promise<void>; token: Worker<TokenJobData>; scheduler: Worker } {
  const prefix = o.prefix ?? 'refunds';
  const token = new Worker<TokenJobData>(QUEUE_TOKEN, (job) => runTokenJob(job, o.redis, o.pipeline, () => o.pipeline.repos.amazonRegions.getAllRegions()), {
    connection: o.connection, prefix, concurrency: TOKEN_CONCURRENCY, limiter: { max: 1, duration: TOKEN_START_INTERVAL_MS }, lockDuration: 10 * 60_000,
  });
  const scheduler = new Worker(QUEUE_SCHEDULER, async (job) => {
    switch (job.name) {
      case 'daily-fanout': return dailyFanout(o.jobs);
      case 'new-client-poll': return newClientPoll(o.jobs);
      case 'weekly-status': return weeklyStatus(o.jobs);
      default: throw new Error(`Unknown scheduler job ${job.name}`);
    }
  }, { connection: o.connection, prefix, concurrency: 3, lockDuration: 10 * 60_000 });
  for (const w of [token, scheduler]) w.on('failed', (job, err) => o.jobs.log(`Job ${job?.name} ${job?.id} failed: ${err.message}`));
  return { token, scheduler, close: async () => { await token.close(); await scheduler.close(); } };
}
