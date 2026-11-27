import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Redis } from 'ioredis';
import { dailyFanout, newClientPoll, weeklyStatus, regionFor, type JobDeps, type JobState } from '../../src/workers/jobs.js';
import { EmailService } from '../../src/services/emailService.js';
import { EmailCommon, type OutgoingEmail } from '../../src/integrations/ses.js';
import { loadEnv } from '../../src/config/env.js';
import { InvalidOperationError } from '../../src/db/errors.js';
import { newPersonCreditCards, newPersonTokens, newPersons } from '../../src/db/schema/entities.js';
import { newAmazonRegionViewModel } from '../../src/models/viewModels.js';
import { createQueues, registerSchedulers, runTokenJob, startWorkers, QUEUE_SCHEDULER, tokenEnqueuer, RedisJobState } from '../../src/queues/index.js';
import type { PipelineDeps } from '../../src/workers/tokenPipeline.js';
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
}

describe.skipIf(!TEST_MYSQL_URL)('scheduler jobs (real MySQL)', () => {
  let k: Kit;
  beforeAll(async () => { k = await createKit(); });
  afterAll(async () => { await k?.t.drop(); });
  beforeEach(() => k.reset());

  const raw = async (sql: string, args: unknown[] = []) => ((await k.t.pool.query(sql, args)) as any)[0] as any[];
  function make() {
    const sent: OutgoingEmail[] = [];
    const queued: { id: string; kind: string }[] = [];
    const logs: string[] = [];
    const lwaCalls: unknown[] = [];
    const common = new EmailCommon({ send: async (m) => { sent.push(m); } }, env);
    const deps: JobDeps = {
      repos: k.repos, email: new EmailService({ repos: k.repos, env, common }), state: new MemState(),
      lwa: { getAccessToken: async (c) => { lwaCalls.push(c); if ((c.refreshToken ?? '') === 'BAD') throw new Error('invalid_grant'); return { accessToken: 'AT', refreshToken: 'RT2' }; } },
      lwaCredentials: { clientId: 'c', clientSecret: 's' },
      enqueueToken: async (t, kind) => { queued.push({ id: t.id, kind }); return { done: Promise.resolve() }; },
      today: () => new Date(Date.UTC(2026, 2, 4)), sleep: async () => undefined, log: (m) => logs.push(m),
    };
    return { deps, sent, queued, logs, lwaCalls };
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

  it('daily fan-out queues every active, error-free client token that is at least 2 days old', async () => {
    const p = await person(1), nonClient = await person(2, { isClient: 0 });
    const old = await token(1, p.id), young = await token(2, p.id), errored = await token(3, p.id, { isInError: true }), other = await token(4, nonClient.id);
    for (const t of [old, errored, other]) await age(t.id, 5);
    await age(young.id, 0);
    const h = make();
    expect(await dailyFanout(h.deps)).toBe(1);
    expect(h.queued).toEqual([{ id: old.id, kind: 'daily' }]);
  });

  it('new-client poll runs each new token once per day and mails the person once', async () => {
    const p = await person(1);
    const t1 = await token(1, p.id), t2 = await token(2, p.id);
    await age(t1.id, 0); await age(t2.id, 0); // GetNewClientTokens compares with the DATABASE clock
    const h = make();
    expect(await newClientPoll(h.deps)).toEqual({ started: 2, emailed: 1 }); // two tokens of one person: one mail
    expect(h.queued.map((q) => q.kind)).toEqual(['newclient', 'newclient']);
    expect(h.sent.map((m) => m.subject)).toEqual(['Refunzo - Your data has arrived!']);
    expect(await newClientPoll(h.deps)).toEqual({ started: 0, emailed: 0 }); // already processed today
    await age(t1.id, 5); // out of the "new" window
    void t2;
  });

  it('new-client poll: a failing token run does not block the mail', async () => {
    const p = await person(1);
    const t = await token(1, p.id);
    await age(t.id, 0);
    const h = make();
    h.deps.enqueueToken = async () => ({ done: Promise.reject(new Error('pipeline failed')) });
    expect(await newClientPoll(h.deps)).toEqual({ started: 1, emailed: 1 });
  });

  it('weekly status now runs every block: the error-token query no longer throws (fix #42 #55)', async () => {
    const p = await person(1);
    const t = await token(1, p.id);
    await age(t.id, 5);
    await person(2); // no token at all: gets the non-Amazon reminder now that the job gets that far
    const h = make();
    await weeklyStatus(h.deps);
    expect(h.sent.map((m) => m.subject)).toEqual(['[UPDATE] Weekly Work Update - Refunzo', 'Refunzo Weekly Update - Subscribers without account connection', 'Refunzo - Pending Amazon Account Integration']);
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
    expect(subjects[0]).toBe('[UPDATE] Weekly Work Update - Refunzo'); // only `good` is error-free
    expect(subjects).toContain('Refunzo Weekly Update - Error in account integration');
    expect(subjects.filter((s) => s === "Seller's isInError Weekly Work Update - Refunzo")).toHaveLength(2); // failed list + completed list
    expect(h.sent.find((m) => m.html.includes('failed while process'))!.html).toContain('Bad Seller');
    expect(h.sent.find((m) => m.html.includes('completed while process'))!.html).toContain('Recover');
    expect(h.lwaCalls).toHaveLength(2);
    // the recovered token was stored again with the new tokens and its error flag reset
    const rec = (await raw('SELECT * FROM PersonTokens WHERE Id = ?', [recover.id]))[0];
    expect(rec).toMatchObject({ IsInError: 0, RefreshToken: 'RT2', LastAccessToken: 'AT' });
    expect((await raw('SELECT IsInError e FROM PersonTokens WHERE Id = ?', [failing.id]))[0].e).toBe(1);
    expect(subjects).toContain('Refunzo Weekly Update - Subscribers without account connection'); // person 3 has no token: listed with null seller details
    expect(subjects.filter((s) => s === 'Refunzo - Pending Amazon Account Integration')).toHaveLength(1); // person 3
    expect(subjects.filter((s) => s === 'Refunzo - Seller Central Account Connected')).toHaveLength(1); // only p2: a token plus a blank card row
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
    for (const key of await redis.keys('refunds:lock:token:*')) await redis.del(key);
    await redis?.quit();
    await k?.t.drop();
  });
  beforeEach(() => k.reset());

  const raw = async (sql: string, args: unknown[] = []) => ((await k.t.pool.query(sql, args)) as any)[0] as any[];
  const pipelineDeps = (logs: string[]): PipelineDeps => ({
    repos: k.repos, spapi: { callWithStatus: async () => ({ status: 200, data: {} }) as never }, lwa: { getAccessToken: async () => { throw new Error('LWA down'); } }, lwaCredentials: { clientId: 'c', clientSecret: 's' },
    http: { getBytes: async () => Buffer.alloc(0) }, newSellerNameMethod: true, now: () => k.clock.now, today: () => new Date(Date.UTC(2026, 2, 4)),
    nowMs: () => k.clock.now.getTime(), sleep: async () => undefined, log: (m) => logs.push(m),
  });

  it('registers the three schedulers with the original cadence', async () => {
    const q = createQueues({ host: 'localhost', port: 6379 }, prefix);
    try {
      await registerSchedulers(q, 'UTC');
      await registerSchedulers(q, 'UTC'); // idempotent
      const list = await q.scheduler.getJobSchedulers();
      const by = Object.fromEntries(list.map((s) => [s.key, s]));
      expect(Object.keys(by).sort()).toEqual(['daily-fanout', 'new-client-poll', 'weekly-status']);
      expect(by['daily-fanout']).toMatchObject({ pattern: '0 0 * * *', tz: 'UTC' });
      expect(by['weekly-status']).toMatchObject({ pattern: '0 0 * * 1' });
      expect(by['new-client-poll']).toMatchObject({ every: 1_800_000 });
      expect(QUEUE_SCHEDULER).toBe('refunds-scheduler');
    } finally { await q.close(); }
  });

  it('a token job runs the pipeline under a Redis lock, a locked token is skipped, an unknown token is ignored', async () => {
    const person = newPersons({ id: U(300), name: 'P', email: 'x@y.z', password: Buffer.from('x'), isClient: 1 });
    await k.repos.persons.insert(person, U(0));
    const t = newPersonTokens({ id: U(301), personId: person.id, region: 'USA', refreshToken: 'RT', sellerPartnerId: 'SPX', sellerName: 'Named', createdBy: person.id });
    await k.repos.personTokens.insert(t, person.id);
    const logs: string[] = [];
    const deps = pipelineDeps(logs);
    const regions = async () => [newAmazonRegionViewModel({ region: 'USA' })];
    expect(await runTokenJob({ id: 'j1', data: { tokenId: t.id } }, redis, deps, regions)).toBe('done'); // LWA fails -> token marked in error
    expect((await raw('SELECT IsInError e FROM PersonTokens'))[0].e).toBe(1);
    expect(await redis.get(`refunds:lock:token:${t.id.toLowerCase()}`)).toBeNull(); // released
    await redis.set(`refunds:lock:token:${t.id.toLowerCase()}`, 'other', 'PX', 60_000);
    expect(await runTokenJob({ id: 'j2', data: { tokenId: t.id } }, redis, deps, regions)).toBe('skipped');
    expect(await redis.get(`refunds:lock:token:${t.id.toLowerCase()}`)).toBe('other'); // not released by the skipped job
    expect(await runTokenJob({ id: 'j3', data: { tokenId: U(999) } }, redis, deps, regions)).toBe('missing');
  });

  it('end to end: a queued token job and a scheduler job are consumed by the workers', async () => {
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
      enqueueToken: tokenEnqueuer(q, () => new Date(Date.UTC(2026, 2, 4))), today: () => new Date(Date.UTC(2026, 2, 4)), sleep: async () => undefined, log: (m) => logs.push(m),
    };
    const w = startWorkers({ connection: { host: 'localhost', port: 6379 }, prefix: prefix + '-e2e', redis, pipeline: pipelineDeps(logs), jobs: jobsDeps });
    try {
      const { QueueEvents } = await import('bullmq');
      const schedEvents = new QueueEvents('refunds-scheduler', { connection: { host: 'localhost', port: 6379 }, prefix: prefix + '-e2e' });
      await schedEvents.waitUntilReady();
      await q.tokenEvents.waitUntilReady();
      try {
        const job = await q.scheduler.add('daily-fanout', {}, { jobId: 'test-fanout' });
        await job.waitUntilFinished(schedEvents, 20_000);
      } finally { await schedEvents.close(); }
      const tokenJob = await q.token.getJob(`token-${t.id.toLowerCase()}-2026-03-04`);
      expect(tokenJob).toBeTruthy();
      await tokenJob!.waitUntilFinished(q.tokenEvents, 20_000);
      expect((await raw('SELECT IsInError e FROM PersonTokens'))[0].e).toBe(1); // the pipeline ran: its LWA fake fails, which marks the token
    } finally {
      await w.close();
      await q.close();
    }
  }, 40_000);
});
