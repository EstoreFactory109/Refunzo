import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Redis } from 'ioredis';
import { newPersonTokens } from '../../src/db/schema/entities.js';
import { TokenCache, TokenRevokedError } from '../../src/workers/tokenCache.js';
import { Pacer } from '../../src/workers/pacer.js';
import { TEST_MYSQL_URL } from '../db/testDb.js';
import { createKit, U, type Kit } from '../repositories/kit.js';

const P = U(1), TOK = U(10);

describe.skipIf(!TEST_MYSQL_URL)('stage fetch foundations (real MySQL + Redis db 14)', () => {
  let k: Kit;
  const redis = new Redis('redis://localhost:6379/14');
  beforeAll(async () => { k = await createKit(); });
  afterAll(async () => { await k?.t.drop(); await redis.flushdb(); redis.disconnect(); });
  beforeEach(async () => { await k.reset(); await redis.flushdb(); });
  const raw = async (q: string) => ((await k.t.pool.query(q)) as any)[0] as any[];

  describe('FetchRepository', () => {
    const base = { runDate: '2026-03-04', personTokenId: TOK, personId: P };

    it('adding the same work twice creates it once', async () => {
      expect(await k.repos.fetch.addTasks([{ ...base, stage: 'shipments' }, { ...base, stage: 'unitsSold', chunk: '0', payload: ['A1', 'A2'] }])).toBe(2);
      expect(await k.repos.fetch.addTasks([{ ...base, stage: 'shipments' }])).toBe(0);
      const tasks = await k.repos.fetch.tasksOfSeller('2026-03-04', TOK);
      expect(tasks.map((t) => t.stage).sort()).toEqual(['shipments', 'unitsSold']);
      expect(tasks.find((t) => t.stage === 'unitsSold')!.payload).toEqual(['A1', 'A2']);
    });

    it('a task is claimed by one worker only, then finished', async () => {
      await k.repos.fetch.addTasks([{ ...base, stage: 'shipments' }]);
      const [t] = await k.repos.fetch.duePending(10);
      await k.repos.fetch.markQueued([t!.id]);
      expect(await k.repos.fetch.claim(t!.id)).toBe(true);
      expect(await k.repos.fetch.claim(t!.id)).toBe(false);
      await k.repos.fetch.finish(t!.id, 'done');
      expect((await k.repos.fetch.getTask(t!.id))!).toMatchObject({ status: 'done', attempts: 1 });
      expect(await k.repos.fetch.openCount('2026-03-04')).toBe(0);
    });

    it('a rescheduled task waits for its time; waiting for Amazon does not count as an attempt', async () => {
      await k.repos.fetch.addTasks([{ ...base, stage: 'collectReport:FEES' }]);
      const [t] = await k.repos.fetch.duePending(10);
      await k.repos.fetch.markQueued([t!.id]);
      await k.repos.fetch.claim(t!.id);
      await k.repos.fetch.reschedule(t!.id, new Date(k.clock.now.getTime() + 3_600_000), { countAttempt: false });
      expect(await k.repos.fetch.duePending(10)).toEqual([]);
      expect((await k.repos.fetch.getTask(t!.id))!.attempts).toBe(0);
      k.clock.now = new Date(k.clock.now.getTime() + 3_600_001);
      expect((await k.repos.fetch.duePending(10)).map((x) => x.id)).toEqual([t!.id]);
    });

    it('open work keeps a seller out of the next plan; skipping closes it', async () => {
      await k.repos.fetch.addTasks([{ ...base, stage: 'shipments' }, { ...base, stage: 'sellerName' }]);
      expect([...(await k.repos.fetch.sellersWithOpenWork())]).toEqual([TOK.toLowerCase()]);
      expect(await k.repos.fetch.skipOpenTasksOfSeller(TOK, 'token revoked')).toBe(2);
      expect((await k.repos.fetch.sellersWithOpenWork()).size).toBe(0);
    });

    it('a task stuck in running goes back to pending, or fails after the last attempt', async () => {
      await k.repos.fetch.addTasks([{ ...base, stage: 'shipments' }, { ...base, stage: 'sellerName' }]);
      const tasks = await k.repos.fetch.duePending(10);
      await k.repos.fetch.markQueued(tasks.map((t) => t.id));
      for (const t of tasks) await k.repos.fetch.claim(t.id);
      await k.t.pool.query(`UPDATE FetchTasks SET Attempts = 3 WHERE Stage = 'sellerName'`);
      k.clock.now = new Date(k.clock.now.getTime() + 7_200_000);
      expect(await k.repos.fetch.recoverStale(new Date(k.clock.now.getTime() - 3_600_000), 3)).toBe(2);
      expect((await raw(`SELECT Stage, Status FROM FetchTasks ORDER BY Stage`)).map((r) => `${r.Stage}:${r.Status}`)).toEqual(['sellerName:failed', 'shipments:pending']);
    });

    it('stage durations feed the batch formula', async () => {
      await k.repos.fetch.addTasks([{ ...base, stage: 'shipments' }]);
      await k.t.pool.query(`UPDATE FetchTasks SET Status='done', StartedAt='2026-03-04 10:00:00', FinishedAt='2026-03-04 10:02:00'`);
      expect((await k.repos.fetch.stageSeconds('2026-02-25')).shipments).toEqual({ avg: 120, p90: 120, n: 1 });
    });

    it('report requests and seller access', async () => {
      const r = await k.repos.fetch.ensureReport('2026-03-04', TOK, 'FEES');
      await k.repos.fetch.reportRequested(r.id, 'R1', null);
      expect(await k.repos.fetch.getReport('2026-03-04', TOK, 'FEES')).toMatchObject({ reportId: 'R1', processingStatus: 'IN_QUEUE', attempts: 1 });
      await k.repos.fetch.markNoAccess(TOK, '403 on shipments and reports');
      await k.repos.fetch.markNoAccess(TOK, 'again');
      expect((await k.repos.fetch.noAccessSellers()).map((s) => s.personTokenId)).toEqual([TOK.toLowerCase()]);
      await k.repos.fetch.markAccessOk(TOK);
      expect(await k.repos.fetch.noAccessSellers()).toEqual([]);
    });
  });

  describe('TokenCache', () => {
    const token = () => newPersonTokens({ id: TOK, personId: P, region: 'USA', refreshToken: 'RT', lastAccessToken: 'OLD', sellerPartnerId: 'SP1', createdBy: P });

    it('two tasks asking at once cause ONE renewal, and both get the same token', async () => {
      await k.repos.personTokens.insert(token(), P);
      let calls = 0;
      const lwa = { getAccessToken: async () => { calls++; await new Promise((r) => setTimeout(r, 50)); return { accessToken: `AT${calls}`, refreshToken: 'RT' }; } };
      const cache = new TokenCache({ redis, lwa, lwaCredentials: { clientId: 'c', clientSecret: 's' }, repos: k.repos, sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 20))) });
      expect(await Promise.all([cache.accessToken(token()), cache.accessToken(token())])).toEqual(['AT1', 'AT1']);
      expect(calls).toBe(1);
      expect((await raw(`SELECT LastAccessToken a FROM PersonTokens`))[0].a).toBe('AT1');
      expect(await cache.accessToken(token())).toBe('AT1'); // cached
    });

    it('a failed renewal marks the token in error once and stops every waiting task', async () => {
      await k.repos.personTokens.insert(token(), P);
      let calls = 0;
      const lwa = { getAccessToken: async () => { calls++; throw new Error('Unsuccessful LWA token exchange'); } };
      const cache = new TokenCache({ redis, lwa, lwaCredentials: { clientId: 'c', clientSecret: 's' }, repos: k.repos });
      await expect(cache.accessToken(token())).rejects.toBeInstanceOf(TokenRevokedError);
      await expect(cache.accessToken(token())).rejects.toBeInstanceOf(TokenRevokedError);
      expect(calls).toBe(1);
      expect((await raw(`SELECT IsInError e FROM PersonTokens`))[0].e).toBe(1);
    });

    it('renews a token with the client that made it: SellerQI\'s original client for sellerqi-old, Refunzo\'s otherwise', async () => {
      await k.repos.personTokens.insert(newPersonTokens({ ...token(), credentialSet: 'sellerqi-old' }), P);
      expect((await raw(`SELECT CredentialSet s FROM PersonTokens`))[0].s).toBe('sellerqi-old');
      const used: string[] = [];
      const lwa = { getAccessToken: async (c: { clientId: string; clientSecret: string }) => { used.push(`${c.clientId}/${c.clientSecret}`); return { accessToken: 'AT', refreshToken: 'RT' }; } };
      const creds = { clientId: 'c', clientSecret: 's', sellerQiOld: { clientId: 'sqi', clientSecret: 'sqi-s' } };
      const stored = (await k.repos.personTokens.getTokenById(TOK))!;
      expect(stored.credentialSet).toBe('sellerqi-old');
      await new TokenCache({ redis, lwa, lwaCredentials: creds, repos: k.repos }).accessToken(stored);
      expect(used).toEqual(['sqi/sqi-s']);

      // without SellerQI's client the token cannot be renewed: it fails like a refused one, never with Refunzo's client
      await redis.flushall();
      await expect(new TokenCache({ redis, lwa, lwaCredentials: { clientId: 'c', clientSecret: 's' }, repos: k.repos }).accessToken(stored)).rejects.toBeInstanceOf(TokenRevokedError);
      expect(used).toEqual(['sqi/sqi-s']);
    });
  });

  describe('Pacer', () => {
    it('after the burst, calls of one seller are spaced at the allowed rate; another seller does not wait', async () => {
      let now = 1_000_000;
      const waits: number[] = [];
      const pacer = new Pacer(redis, { orderMetrics: { perSecond: 0.5, burst: 2 } }, { now: () => now, sleep: async (ms) => { waits.push(ms); now += ms; } });
      for (let i = 0; i < 4; i++) await pacer.wait('SP1', 'orderMetrics');
      expect(waits).toEqual([2000, 2000]);
      await pacer.wait('SP2', 'orderMetrics');
      expect(waits).toHaveLength(2);
      await pacer.wait('SP1', 'unpaced');
      expect(waits).toHaveLength(2);
    });
  });
});
