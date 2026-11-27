import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { tmpdir } from 'node:os';
import { Redis } from 'ioredis';
import { HEARTBEAT_KEY, checkOnce, type WatchdogDeps } from '../../src/services/watchdog.js';

describe('watchdog (real Redis, database 15)', () => {
  const redis = new Redis('redis://localhost:6379/15');
  const NOW = 1_800_000_000_000;
  let alerts: string[] = [];
  const deps = (over: Partial<WatchdogDeps> = {}): WatchdogDeps => ({
    redis, sendAlert: async (s) => { alerts.push(s); }, eligibleSellers: async () => 754, storageRoot: tmpdir(), now: () => NOW, ...over,
  });
  beforeEach(async () => { await redis.flushdb(); alerts = []; });
  afterAll(async () => { await redis.flushdb(); redis.disconnect(); });

  it('stays quiet when the worker is beating and nothing is wrong', async () => {
    await redis.set(HEARTBEAT_KEY, String(NOW - 5 * 60_000));
    await redis.rpush('refunds:refunds-token:wait', 'j1');
    expect(await checkOnce(deps())).toEqual([]);
  });

  it('alerts when jobs are queued but the worker has not logged for over an hour, and only once per 6 hours', async () => {
    await redis.set(HEARTBEAT_KEY, String(NOW - 61 * 60_000));
    await redis.rpush('refunds:refunds-token:active', 'j1');
    expect(await checkOnce(deps())).toEqual(['silent']);
    expect(alerts[0]).toBe('worker is silent');
    expect(await checkOnce(deps())).toEqual([]);
  });

  it('a silent worker with an empty queue is not an alert (nothing to do)', async () => {
    expect(await checkOnce(deps())).toEqual([]);
  });

  it('alerts on a waiting line longer than one daily run, and on failed runs in the last day', async () => {
    await redis.set(HEARTBEAT_KEY, String(NOW));
    await redis.rpush('refunds:refunds-token:wait', ...Array.from({ length: 5 }, (_, i) => `j${i}`));
    await redis.zadd('refunds:refunds-token:failed', NOW - 3_600_000, 'f1', NOW - 3 * 86_400_000, 'old');
    expect(await checkOnce(deps({ eligibleSellers: async () => 3 }))).toEqual(['backlog', 'failed']);
    expect(alerts).toContain('1 seller runs failed in the last 24 hours');
  });

  it('a disk that cannot be read is logged, not thrown', async () => {
    const logs: string[] = [];
    expect(await checkOnce(deps({ storageRoot: '/no/such/folder', log: (m) => logs.push(m) }))).toEqual([]);
    expect(logs.some((l) => l.includes('cannot read disk space'))).toBe(true);
  });
});
