import type { Redis } from 'ioredis';
import { HttpError } from './httpError.js';

/** Fixed-window counters (fixes PARITY-QUIRK 23: OTP / e-mail / login endpoints had no limits). */
export interface RateLimiter {
  /** Counts one hit; true while the count in the current window is within `limit`. */
  hit(key: string, limit: number, windowMs: number): Promise<boolean>;
}

export class MemoryRateLimiter implements RateLimiter {
  private readonly counts = new Map<string, { n: number; until: number }>();
  constructor(private readonly nowMs: () => number = Date.now) {}
  async hit(key: string, limit: number, windowMs: number): Promise<boolean> {
    const now = this.nowMs();
    const c = this.counts.get(key);
    if (!c || c.until <= now) { this.counts.set(key, { n: 1, until: now + windowMs }); return 1 <= limit; }
    c.n++;
    return c.n <= limit;
  }
}

export class RedisRateLimiter implements RateLimiter {
  constructor(private readonly redis: Redis, private readonly prefix = 'refunds:rl:') {}
  async hit(key: string, limit: number, windowMs: number): Promise<boolean> {
    const k = this.prefix + key;
    const n = await this.redis.incr(k);
    if (n === 1) await this.redis.pexpire(k, windowMs);
    return n <= limit;
  }
}

/** The limits per endpoint family. Keys combine the client IP and, where there is one, the e-mail (lower-cased). */
export const LIMITS = {
  sendEmail: { limit: 5, windowMs: 60 * 60_000 },     // OTP / reset mails per e-mail per hour
  sendEmailIp: { limit: 20, windowMs: 60 * 60_000 },  // ... per IP per hour
  login: { limit: 10, windowMs: 15 * 60_000 },        // login attempts per e-mail + IP per 15 minutes
  otpCheck: { limit: 20, windowMs: 60 * 60_000 },     // OTP checks per IP per hour (each OTP also dies after 5 wrong tries)
} as const;

export async function enforce(limiter: RateLimiter, key: string, rule: { limit: number; windowMs: number }): Promise<void> {
  if (!(await limiter.hit(key, rule.limit, rule.windowMs))) throw new HttpError(429, 'Too Many Requests');
}
