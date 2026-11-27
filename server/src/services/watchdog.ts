import { statfs } from 'node:fs/promises';
import type { Redis } from 'ioredis';

/** Set by the worker (at most once a minute) whenever it logs: a frozen worker stops logging. */
export const HEARTBEAT_KEY = 'refunds:heartbeat:worker';
const TOKEN_QUEUE = 'refunds:refunds-token';
const SILENT_MS = 60 * 60_000;
const MIN_FREE_BYTES = 1024 ** 3;
const REPEAT_SECONDS = 6 * 3600;

export interface WatchdogDeps {
  redis: Redis;
  sendAlert: (subject: string, body: string) => Promise<void>;
  /** eligible sellers of a daily run: a waiting line longer than this is more than a day behind */
  eligibleSellers: () => Promise<number>;
  /** a folder on the server disk (the image / report store) */
  storageRoot: string;
  now?: () => number;
  log?: (m: string) => void;
}

/** Runs in the API process: a frozen worker cannot report on itself. Each alert kind is sent at most once per 6 hours. */
export async function checkOnce(d: WatchdogDeps): Promise<string[]> {
  const now = (d.now ?? Date.now)();
  const found: [kind: string, subject: string, body: string][] = [];

  const [wait, active, failedDay] = await Promise.all([
    d.redis.llen(`${TOKEN_QUEUE}:wait`),
    d.redis.llen(`${TOKEN_QUEUE}:active`),
    d.redis.zcount(`${TOKEN_QUEUE}:failed`, now - 86_400_000, '+inf'),
  ]);

  const beat = Number(await d.redis.get(HEARTBEAT_KEY)) || 0;
  if (wait + active > 0 && now - beat > SILENT_MS) {
    const since = beat ? `${Math.round((now - beat) / 60_000)} minutes` : 'ever (no heartbeat recorded)';
    found.push(['silent', 'worker is silent', `The worker has not logged anything for ${since}, while ${active} sellers are running and ${wait} are waiting. Check: docker compose ps; docker compose logs --since 30m worker`]);
  }

  try {
    const s = await statfs(d.storageRoot);
    const free = s.bavail * s.bsize;
    if (free < MIN_FREE_BYTES) found.push(['disk', 'server disk almost full', `Only ${(free / 1024 ** 2).toFixed(0)} MB free on the server disk. When it is full the worker freezes. Check: df -h /`]);
  } catch (e) {
    d.log?.(`watchdog: cannot read disk space of ${d.storageRoot}: ${(e as Error).message}`);
  }

  const eligible = await d.eligibleSellers();
  if (eligible > 0 && wait > eligible) found.push(['backlog', 'fetch queue more than a day behind', `${wait} seller runs are waiting, more than the ${eligible} sellers of one daily run: the worker is not keeping up.`]);

  if (failedDay > 0) found.push(['failed', `${failedDay} seller runs failed in the last 24 hours`, `Check the worker log for "failed:" lines: docker compose logs --since 24h worker | grep "failed:"`]);

  const sent: string[] = [];
  for (const [kind, subject, body] of found) {
    if ((await d.redis.set(`refunds:alert:${kind}`, String(now), 'EX', REPEAT_SECONDS, 'NX')) !== 'OK') continue;
    await d.sendAlert(subject, body);
    d.log?.(`watchdog alert: ${subject}`);
    sent.push(kind);
  }
  return sent;
}

export function startWatchdog(d: WatchdogDeps, everyMs = 10 * 60_000): () => void {
  const run = () => { checkOnce(d).catch((e) => d.log?.(`watchdog failed: ${(e as Error).message}`)); };
  const timer = setInterval(run, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}

/** For the worker's log function: records the heartbeat at most once a minute, never blocking or throwing. */
export function heartbeat(redis: Redis): () => void {
  let last = 0;
  return () => {
    const now = Date.now();
    if (now - last < 60_000) return;
    last = now;
    redis.set(HEARTBEAT_KEY, String(now)).catch(() => undefined);
  };
}
