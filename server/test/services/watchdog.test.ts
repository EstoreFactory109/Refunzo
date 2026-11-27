import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { tmpdir } from 'node:os';
import { Redis } from 'ioredis';
import { HEARTBEAT_KEY, checkOnce, type WatchdogDeps } from '../../src/services/watchdog.js';

describe('watchdog (real Redis, database 15)', () => {
  const redis = new Redis('redis://localhost:6379/15');
  const NOW = 1_800_000_000_000;
  let alerts: string[] = [];
  const deps = (over: Partial<WatchdogDeps> = {}): WatchdogDeps => ({
    redis, sendAlert: async (s) => { alerts.push(s); }, previousRunsOpen: async () => [], storageRoot: tmpdir(), now: () => NOW, ...over,
  });
  beforeEach(async () => { await redis.flushdb(); alerts = []; });
  afterAll(async () => { await redis.flushdb(); redis.disconnect(); });

  it('stays quiet when the worker is beating and nothing is wrong', async () => {
    await redis.set(HEARTBEAT_KEY, String(NOW - 5 * 60_000));
    await redis.rpush('refunds:refunds-api:wait', 'j1');
    expect(await checkOnce(deps())).toEqual([]);
  });

  it('alerts when jobs are queued but the worker has not logged for over an hour, and only once per 6 hours', async () => {
    await redis.set(HEARTBEAT_KEY, String(NOW - 61 * 60_000));
    await redis.rpush('refunds:refunds-report-collect:active', 'j1');
    expect(await checkOnce(deps())).toEqual(['silent']);
    expect(alerts[0]).toBe('worker is silent');
    expect(await checkOnce(deps())).toEqual([]);
  });

  it('a silent worker with an empty queue is not an alert (nothing to do)', async () => {
    expect(await checkOnce(deps())).toEqual([]);
  });

  it('alerts when an earlier day\'s run still has open work (the fetch is behind)', async () => {
    await redis.set(HEARTBEAT_KEY, String(NOW));
    expect(await checkOnce(deps({ previousRunsOpen: async () => [{ runDate: '2026-03-03', open: 0 }] }))).toEqual([]);
    expect(await checkOnce(deps({ previousRunsOpen: async () => [{ runDate: '2026-03-03', open: 42 }] }))).toEqual(['backlog']);
    expect(alerts).toEqual(['daily fetch is behind']);
  });

  it('a disk that cannot be read is logged, not thrown', async () => {
    const logs: string[] = [];
    expect(await checkOnce(deps({ storageRoot: '/no/such/folder', log: (m) => logs.push(m) }))).toEqual([]);
    expect(logs.some((l) => l.includes('cannot read disk space'))).toBe(true);
  });
});
