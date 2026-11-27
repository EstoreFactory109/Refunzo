import type { Redis } from 'ioredis';

/** Token bucket in Redis: returns 0 and takes a token, or the ms to wait for the next one. */
const TAKE = `
local d = redis.call('HMGET', KEYS[1], 't', 'ts')
local rate, burst, now = tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3])
local t, ts = tonumber(d[1]), tonumber(d[2])
if t == nil then t = burst; ts = now end
t = math.min(burst, t + math.max(0, now - ts) * rate / 1000)
local wait = 0
if t >= 1 then t = t - 1 else wait = math.ceil((1 - t) * 1000 / rate) end
redis.call('HSET', KEYS[1], 't', tostring(t), 'ts', tostring(now))
redis.call('PEXPIRE', KEYS[1], 3600000)
return wait`;

export interface Pace { perSecond: number; burst: number }

/**
 * Amazon's limits are per seller and per operation, so every task of one seller (several unitsSold chunks on several workers) shares one bucket,
 * while different sellers never wait for each other.
 */
export class Pacer {
  constructor(private readonly redis: Redis, private readonly paces: Record<string, Pace>, private readonly opts: { now?: () => number; sleep?: (ms: number) => Promise<void> } = {}) {}

  async wait(sellerPartnerId: string, operation: string): Promise<void> {
    const pace = this.paces[operation];
    if (!pace) return;
    const sleep = this.opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    for (;;) {
      const ms = Number(await this.redis.eval(TAKE, 1, `refunds:pace:${sellerPartnerId}:${operation}`, pace.perSecond, pace.burst, (this.opts.now ?? Date.now)()));
      if (ms <= 0) return;
      await sleep(ms);
    }
  }
}
