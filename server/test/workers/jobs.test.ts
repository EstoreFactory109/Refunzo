import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Redis } from 'ioredis';
import { newClientPoll, weeklyStatus, regionFor, type JobDeps, type JobState } from '../../src/workers/jobs.js';
import { EmailService } from '../../src/services/emailService.js';
import { EmailCommon, type OutgoingEmail } from '../../src/integrations/ses.js';
import { loadEnv } from '../../src/config/env.js';
import { InvalidOperationError } from '../../src/db/errors.js';
import { newPersonCreditCards, newPersonTokens, newPersons } from '../../src/db/schema/entities.js';
import { newAmazonRegionViewModel } from '../../src/models/viewModels.js';
import { createQueues, dispatch, maintenance, registerSchedulers, startWorkers, QUEUE_SCHEDULER, STAGE_QUEUES, RedisJobState } from '../../src/queues/index.js';
import type { EngineDeps } from '../../src/workers/fetchEngine.js';
import { TokenCache } from '../../src/workers/tokenCache.js';
import { Pacer } from '../../src/workers/pacer.js';
import { TEST_MYSQL_URL } from '../db/testDb.js';
import { createKit, U, at, uid, type Kit } from '../repositories/kit.js';

const env = loadEnv({
  DB_HOST: 'x', DB_USER: 'x', DB_PASSWORD: '', DB_NAME: 'x', REDIS_URL: 'redis://x', SESSION_SECRET: 's', AES_KEY: 'k'.repeat(24), AES_IV: 'i'.repeat(16), IS_EMAIL_SEND: 'true',
  EMAIL_TOGGLE_SendClientWeeklySummaryEmail: 'true', EMAIL_TOGGLE_SendWeeklyEmailForNonAmazonClients: 'true', EMAIL_TOGGLE_SendWeeklyEmailForNonCCClients: 'true',
  EMAIL_TOGGLE_SendAdminWeeklyIsInErrorTokenSummaryEmail: 'true', EMAIL_TOGGLE_SendAdminWeeklyDoneProcessTokenSummaryEmail: 'true', EMAIL_TOGGLE_SendAdminWeeklyNoSellerDetailsSummaryEmail: 'true',
  EMAIL_TOGGLE_SendEmailAfterDataArrived: 'true',
});

class MemState implements JobState {
  sets = new Map<string, Set<string>>();
  async has(k: string, m: string) { return this.sets.get(k)?.has(m) ?? false; }
  async add(k: string, m: string) { (this.sets.get(k) ?? this.sets.set(k, new Set()).get(k)!).add(m); }
  async members(k: string) { return [...(this.sets.get(k) ?? [])]; }
  async remove(k: string, m: string) { this.sets.get(k)?.delete(m); }
}

describe.skipIf(!TEST_MYSQL_URL)('scheduler jobs (real MySQL)', () => {
  let k: Kit;
  beforeAll(async () => { k = await createKit(); });
  afterAll(async () => { await k?.t.drop(); });
  beforeEach(() => k.reset());

  const raw = async (sql: string, args: unknown[] = []) => ((await k.t.pool.query(sql, args)) as any)[0] as any[];
  function make() {
    const sent: OutgoingEmail[] = [];
    const logs: string[] = [];
    const lwaCalls: unknown[] = [];
    const common = new EmailCommon({ send: async (m) => { sent.push(m); } }, env);
    const deps: JobDeps = {
      repos: k.repos, email: new EmailService({ repos: k.repos, env, common }), state: new MemState(),
      lwa: { getAccessToken: async (c) => { lwaCalls.push(c); if ((c.refreshToken ?? '') === 'BAD') throw new Error('invalid_grant'); return { accessToken: 'AT', refreshToken: 'RT2' }; } },
      lwaCredentials: { clientId: 'c', clientSecret: 's' },
      today: () => new Date(Date.UTC(2026, 2, 4)), sleep: async () => undefined, log: (m) => logs.push(m),
    };
    return { deps, sent, logs, lwaCalls };
  }
  const person = async (n: number, over = {}) => { const p = newPersons({ id: U(100 + n), name: `Person ${n}`, email: `p${n}@example.com`, password: Buffer.from('x'), isClient: 1, ...over }); await k.repos.persons.insert(p, U(0)); return p; };
  const token = async (n: number, personId: string, over = {}) => {
    const t = newPersonTokens({ id: U(200 + n), personId, region: 'USA', refreshToken: 'RT', sellerPartnerId: `SP${n}`, sellerName: `Seller ${n}`, ...over });
    await k.repos.personTokens.insert(t, personId);
    return t;
  };
  const age = (id: string, days: number) => raw('UPDATE PersonTokens SET CreatedOn = DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? DAY) WHERE Id = ?', [days, id]);

  it('regionFor matches the region case-insensitively and falls back to an empty model', () => {
    const regions = [newAmazonRegionViewModel({ region: 'USA', marketPlaceId: 'M' })];
    expect(regionFor(regions, newPersonTokens({ region: 'usa' })).marketPlaceId).toBe('M');
    expect(regionFor(regions, newPersonTokens({ region: 'XXX' })).marketPlaceId).toBe('');
  });

  it('new-client poll gives each new token its own run of stage tasks once per day, and mails the person once that work is finished', async () => {
    const p = await person(1);
    const t1 = await token(1, p.id), t2 = await token(2, p.id);
    await age(t1.id, 0); await age(t2.id, 0); // GetNewClientTokens compares with the DATABASE clock
    const h = make();
    expect(await newClientPoll(h.deps)).toEqual({ started: 2, emailed: 0 }); // work queued, nothing finished yet
    expect((await raw(`SELECT DISTINCT PersonTokenId t FROM FetchTasks WHERE RunDate = '2026-03-04' ORDER BY t`)).map((r) => r.t)).toEqual([t1.id.toLowerCase(), t2.id.toLowerCase()]);
    expect(await newClientPoll(h.deps)).toEqual({ started: 0, emailed: 0 }); // already started today; still running

    await k.t.pool.query(`UPDATE FetchTasks SET Status = 'done' WHERE PersonTokenId = ?`, [t1.id.toLowerCase()]);
    expect(await newClientPoll(h.deps)).toEqual({ started: 0, emailed: 1 }); // first token finished: one mail for the person
    await k.t.pool.query(`UPDATE FetchTasks SET Status = 'failed'`);
    expect(await newClientPoll(h.deps)).toEqual({ started: 0, emailed: 0 }); // second token finished too: the person already got the mail
    expect(h.sent.map((m) => m.subject)).toEqual(['eStore Factory - Your data has arrived!']);
  });

  it('new-client poll leaves a person waiting for SellerQI\'s first fetch for a later poll', async () => {
    const p = await person(1);
    const t1 = await token(1, p.id);
    await age(t1.id, 0);
    const h = make();
    let waiting = true;
    h.deps.firstFetchWaiting = async (personId) => waiting && personId.toLowerCase() === p.id.toLowerCase();
    expect(await newClientPoll(h.deps)).toEqual({ started: 0, emailed: 0 });
    expect(await raw(`SELECT 1 FROM FetchTasks WHERE PersonTokenId = ?`, [t1.id.toLowerCase()])).toEqual([]);
    expect(h.logs.some((l) => l.includes('waits for SellerQI'))).toBe(true);
    waiting = false;
    expect(await newClientPoll(h.deps)).toEqual({ started: 1, emailed: 0 });
  });

  it('data-only people (central fetch) are fetched but get no weekly or reminder mail', async () => {
    const p = await person(1, { dataOnly: true });
    const t = await token(1, p.id);
    await age(t.id, 5);
    await person(2, { dataOnly: true }); // no token: no "connect Amazon" reminder either
    expect((await k.repos.personTokens.getAllTokensWithoutError()).map((x) => x.id.toLowerCase())).toContain(t.id.toLowerCase());
    const h = make();
    await weeklyStatus(h.deps);
    expect(h.sent.filter((m) => m.toAddresses.some((a) => a.endsWith('@example.com')))).toEqual([]);
    expect(h.sent.map((m) => m.subject)).not.toContain('Refunzo - Pending Amazon Account Integration');
    expect(h.sent.map((m) => m.subject)).not.toContain('[UPDATE] Weekly Work Update - Refunzo');
  });

  it('weekly status now runs every block: the error-token query no longer throws (fix #42 #55)', async () => {
    const p = await person(1);
    const t = await token(1, p.id);
    await age(t.id, 5);
    await person(2); // no token at all: gets the non-Amazon reminder now that the job gets that far
    const h = make();
    await weeklyStatus(h.deps);
    expect(h.sent.map((m) => m.subject)).toEqual(['[UPDATE] Weekly Work Update - eStore Factory', 'eStore Factory Weekly Update - Subscribers without account connection', 'eStore Factory - Pending Amazon Account Integration']);
    expect(h.sent[0]!.html).toContain('Person 1');
  });

  it('weekly status, every block (with the always-failing query stubbed out): summaries, error-token recovery, no-seller, no-Amazon and no-card reminders', async () => {
    const p1 = await person(1), p2 = await person(2), p3 = await person(3);
    const good = await token(1, p1.id), failing = await token(2, p2.id, { isInError: true, refreshToken: 'BAD', sellerName: 'Bad Seller' }), recover = await token(3, p1.id, { isInError: true, sellerName: 'Recover' });
    for (const t of [good, failing, recover]) await age(t.id, 5);
    await k.repos.personCreditCards.insert(newPersonCreditCards({ id: uid(), personId: p1.id, last4Digits: '4242' }), p1.id); // p1 has a real card
    await k.repos.personCreditCards.insert(newPersonCreditCards({ id: uid(), personId: p2.id, last4Digits: ' ' }), p2.id); // p2 has a token and a blank placeholder card
    vi.spyOn(k.repos.personTokens, 'getAllErrorTokensForEmail').mockResolvedValue([]);
    const h = make();
    await weeklyStatus(h.deps);
    const subjects = h.sent.map((m) => m.subject);
    expect(subjects[0]).toBe('[UPDATE] Weekly Work Update - eStore Factory'); // only `good` is error-free
    expect(subjects).toContain('eStore Factory Weekly Update - Error in account integration');
    expect(subjects.filter((s) => s === "Seller's isInError Weekly Work Update - eStore Factory")).toHaveLength(2); // failed list + completed list
    expect(h.sent.find((m) => m.html.includes('failed while process'))!.html).toContain('Bad Seller');
    expect(h.sent.find((m) => m.html.includes('completed while process'))!.html).toContain('Recover');
    expect(h.lwaCalls).toHaveLength(2);
    // the recovered token was stored again with the new tokens and its error flag reset
    const rec = (await raw('SELECT * FROM PersonTokens WHERE Id = ?', [recover.id]))[0];
    expect(rec).toMatchObject({ IsInError: 0, RefreshToken: 'RT2', LastAccessToken: 'AT' });
    expect((await raw('SELECT IsInError e FROM PersonTokens WHERE Id = ?', [failing.id]))[0].e).toBe(1);
    expect(subjects).toContain('eStore Factory Weekly Update - Subscribers without account connection'); // person 3 has no token: listed with null seller details
    expect(subjects.filter((s) => s === 'eStore Factory - Pending Amazon Account Integration')).toHaveLength(1); // person 3
    expect(subjects.filter((s) => s === 'eStore Factory - Seller Central Account Connected')).toHaveLength(1); // only p2: a token plus a blank card row
    vi.restoreAllMocks();
    void p3;
  });
});

describe.skipIf(!TEST_MYSQL_URL)('BullMQ wiring (real MySQL + local Redis)', () => {
  let k: Kit;
  let redis: Redis;
  const prefix = `refunds-test-${Date.now()}`;
  beforeAll(async () => { k = await createKit(); redis = new Redis('redis://localhost:6379', { maxRetriesPerRequest: null }); });
  afterAll(async () => {
    const keys = await redis?.keys(`${prefix}:*`);
    if (keys?.length) await redis.del(...keys);
    for (const key of [...await redis.keys('refunds:token:*'), ...await redis.keys('refunds:lock:lwa:*')]) await redis.del(key);
    await redis?.quit();
    await k?.t.drop();
  });
  beforeEach(() => k.reset());

  const raw = async (sql: string, args: unknown[] = []) => ((await k.t.pool.query(sql, args)) as any)[0] as any[];
  const engineDeps = (logs: string[]): EngineDeps => ({
    repos: k.repos, spapi: { callWithStatus: async () => ({ status: 200, data: {} }) as never },
    tokens: new TokenCache({ redis, lwa: { getAccessToken: async () => { throw new Error('LWA down'); } }, lwaCredentials: { clientId: 'c', clientSecret: 's' }, repos: k.repos }),
    pacer: new Pacer(redis, {}), redis, http: { getBytes: async () => Buffer.alloc(0) }, newSellerNameMethod: true,
    now: () => k.clock.now, today: () => new Date(Date.UTC(2026, 2, 4)), sleep: async () => undefined, log: (m) => logs.push(m),
    firstCollectDelayMs: 1000, collectRetryMs: 1000, reportGiveUpMs: 86_400_000, unitsSoldChunk: 200,
    regions: async () => [newAmazonRegionViewModel({ region: 'USA', apiEndpoint: 'https://sp.example' })],
    plan: { windowHours: { api: 14, reportRequest: 1, reportCollect: 9 }, maxConcurrency: { api: 4, reportRequest: 4, reportCollect: 2 },
      fallbackSeconds: { api: 600, reportRequest: 2, reportCollect: 30 }, workerCount: 1, safety: 0.8, probeEveryDays: 7 },
  });

  it('registers the schedulers (and drops the old daily fan-out)', async () => {
    const q = createQueues({ host: 'localhost', port: 6379 }, prefix);
    try {
      await q.scheduler.upsertJobScheduler('daily-fanout', { pattern: '0 0 * * *' }, { name: 'daily-fanout' });
      await registerSchedulers(q, 'UTC');
      await registerSchedulers(q, 'UTC'); // idempotent
      const by = Object.fromEntries((await q.scheduler.getJobSchedulers()).map((s) => [s.key, s]));
      expect(Object.keys(by).sort()).toEqual(['daily-plan', 'dispatch', 'maintenance', 'monthly-report', 'new-client-poll', 'weekly-status']);
      expect(by['monthly-report']).toMatchObject({ pattern: '0 8 6 * *', tz: 'UTC' }); // the default: the 6th at 08:00
      await registerSchedulers(q, 'Asia/Kolkata', { monthlyReportCron: '30 9 7 * *' });
      expect((await q.scheduler.getJobSchedulers()).find((s) => s.key === 'monthly-report')).toMatchObject({ pattern: '30 9 7 * *', tz: 'Asia/Kolkata' });
      expect(by['daily-plan']).toMatchObject({ pattern: '0 0 * * *', tz: 'UTC' });
      expect(by['weekly-status']).toMatchObject({ pattern: '0 0 * * 1' });
      expect(by['new-client-poll']).toMatchObject({ every: 1_800_000 });
      expect(by['dispatch']).toMatchObject({ every: 60_000 });
      expect(QUEUE_SCHEDULER).toBe('refunds-scheduler');
      expect(Object.values(STAGE_QUEUES)).toEqual(['refunds-api', 'refunds-report-request', 'refunds-report-collect']);
    } finally { await q.close(); }
  });

  it('shipments tasks go to the front of the api queue, ahead of waiting shipmentItems (they unblock the report requests)', async () => {
    const pre = prefix + '-order';
    const q = createQueues({ host: 'localhost', port: 6379 }, pre);
    const run = '2026-03-04';
    const id = async (seller: string, stage: string, chunk = '') => (await raw('SELECT Id FROM FetchTasks WHERE PersonTokenId = ? AND Stage = ? AND Chunk = ?', [seller, stage, chunk]))[0].Id as string;
    try {
      // seller A: shipments finished, three shipmentItems waiting in the queue
      await k.repos.fetch.addTasks([{ runDate: run, personTokenId: 'a', personId: 'p', stage: 'shipments' }, ...['1', '2', '3'].map((c) => ({ runDate: run, personTokenId: 'a', personId: 'p', stage: 'shipmentItems', chunk: c }))]);
      await raw(`UPDATE FetchTasks SET Status = 'done' WHERE Stage = 'shipments'`);
      expect(await dispatch(q, engineDeps([]))).toBe(3);
      // seller B: a shipments task queued before this rule existed, at the back of the line
      await k.repos.fetch.addTasks([{ runDate: run, personTokenId: 'b', personId: 'p', stage: 'shipments' }]);
      const legacy = await id('b', 'shipments');
      await raw(`UPDATE FetchTasks SET Status = 'queued' WHERE Id = ?`, [legacy]);
      await q.stages.api.add('shipments', { taskId: legacy }, { jobId: legacy });
      // seller C: a shipments task dispatched now
      await k.repos.fetch.addTasks([{ runDate: run, personTokenId: 'c', personId: 'p', stage: 'shipments' }]);
      expect(await dispatch(q, engineDeps([]))).toBe(1);
      // maintenance moves B forward too
      await maintenance(q, engineDeps([]));

      const order: string[] = [];
      const { Worker } = await import('bullmq');
      const w = new Worker(STAGE_QUEUES.api, async (job) => { order.push(job.data.taskId); }, { connection: { host: 'localhost', port: 6379 }, prefix: pre, concurrency: 1 });
      for (let i = 0; i < 100 && order.length < 5; i++) await new Promise((r) => setTimeout(r, 50));
      await w.close();
      expect(order.slice(0, 2).sort()).toEqual([legacy, await id('c', 'shipments')].sort());
      expect(order.slice(2)).toEqual([await id('a', 'shipmentItems', '1'), await id('a', 'shipmentItems', '2'), await id('a', 'shipmentItems', '3')]);
    } finally { await q.close(); }
  });

  it('end to end through BullMQ: daily-plan creates the tasks, dispatch queues them, the stage workers run them', async () => {
    const person = newPersons({ id: U(310), name: 'P', email: 'x@y.z', password: Buffer.from('x'), isClient: 1 });
    await k.repos.persons.insert(person, U(0));
    const t = newPersonTokens({ id: U(311), personId: person.id, region: 'USA', refreshToken: 'RT', sellerPartnerId: 'SPY', sellerName: 'Named', createdBy: person.id });
    await k.repos.personTokens.insert(t, person.id);
    await k.t.pool.query('UPDATE PersonTokens SET CreatedOn = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 5 DAY)');
    const logs: string[] = [];
    const q = createQueues({ host: 'localhost', port: 6379 }, prefix + '-e2e');
    const jobsDeps: JobDeps = {
      repos: k.repos, email: new EmailService({ repos: k.repos, env, common: new EmailCommon({ send: async () => undefined }, env) }), state: new RedisJobState(redis),
      lwa: { getAccessToken: async () => ({ accessToken: 'a', refreshToken: 'r' }) }, lwaCredentials: { clientId: 'c', clientSecret: 's' },
      today: () => new Date(Date.UTC(2026, 2, 4)), sleep: async () => undefined, log: (m) => logs.push(m),
    };
    const w = startWorkers({ connection: { host: 'localhost', port: 6379 }, prefix: prefix + '-e2e', queues: q, jobs: jobsDeps, engine: engineDeps(logs), concurrency: { api: 2, reportRequest: 2, reportCollect: 1 } });
    try {
      const { QueueEvents } = await import('bullmq');
      const events = new QueueEvents('refunds-scheduler', { connection: { host: 'localhost', port: 6379 }, prefix: prefix + '-e2e' });
      await events.waitUntilReady();
      try {
        await (await q.scheduler.add('daily-plan', {}, { jobId: 'test-plan' })).waitUntilFinished(events, 20_000);
        expect(w.stages.api.concurrency).toBe(1); // 1 seller: the formula asks for one slot per group
        await (await q.scheduler.add('dispatch', {}, { jobId: 'test-dispatch' })).waitUntilFinished(events, 20_000);
      } finally { await events.close(); }
      // the first task (shipments) renews the token, the fake LWA refuses: token in error, the seller's remaining work skipped
      for (let i = 0; i < 100 && (await k.repos.fetch.openCount('2026-03-04')) > 0; i++) await new Promise((r) => setTimeout(r, 100));
      expect(await k.repos.fetch.openCount('2026-03-04')).toBe(0);
      expect((await raw('SELECT IsInError e FROM PersonTokens'))[0].e).toBe(1);
      expect((await raw(`SELECT DISTINCT Status s FROM FetchTasks`)).map((r) => r.s)).toEqual(['skipped']);
    } finally {
      await w.close();
      await q.close();
    }
  }, 40_000);
});
