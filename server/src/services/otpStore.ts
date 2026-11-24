import type { Redis } from 'ioredis';

/**
 * One-time codes for e-mail verification and password reset.
 * Fixes PARITY-QUIRK 26 / 23: keys are per purpose and lower-cased e-mail (a verify code no longer resets a password, "A@b.c" and "a@b.c" are the same
 * address), and a code dies after MAX_ATTEMPTS wrong tries. A new request still overwrites the previous code; a successful check consumes it.
 */
export type OtpPurpose = 'verify' | 'reset' | 'admin-reset';
export const MAX_ATTEMPTS = 5;
const key = (purpose: OtpPurpose, email: string) => `${purpose}:${email.trim().toLowerCase()}`;

export interface OtpStore {
  store(purpose: OtpPurpose, email: string, otp: number, ttlMs: number): Promise<void>;
  validate(purpose: OtpPurpose, email: string, otp: number): Promise<boolean>;
}

export class MemoryOtpStore implements OtpStore {
  private readonly map = new Map<string, { otp: number; expiry: number; tries: number }>();
  constructor(private readonly nowMs: () => number = Date.now) {}
  async store(purpose: OtpPurpose, email: string, otp: number, ttlMs: number): Promise<void> {
    this.map.set(key(purpose, email), { otp, expiry: this.nowMs() + ttlMs, tries: 0 });
  }
  async validate(purpose: OtpPurpose, email: string, otp: number): Promise<boolean> {
    const k = key(purpose, email);
    const v = this.map.get(k);
    if (!v || v.expiry <= this.nowMs()) return false;
    if (v.otp === otp) { this.map.delete(k); return true; }
    if (++v.tries >= MAX_ATTEMPTS) this.map.delete(k);
    return false;
  }
}

/** Redis: hash {otp, tries} with a TTL; the check-and-consume runs as one Lua script. */
export class RedisOtpStore implements OtpStore {
  private static readonly VALIDATE = `
    local otp = redis.call('HGET', KEYS[1], 'otp')
    if not otp then return 0 end
    if otp == ARGV[1] then redis.call('DEL', KEYS[1]) return 1 end
    local tries = redis.call('HINCRBY', KEYS[1], 'tries', 1)
    if tries >= tonumber(ARGV[2]) then redis.call('DEL', KEYS[1]) end
    return 0`;
  constructor(private readonly redis: Redis, private readonly prefix = 'refunds:otp:') {}
  async store(purpose: OtpPurpose, email: string, otp: number, ttlMs: number): Promise<void> {
    const k = this.prefix + key(purpose, email);
    await this.redis.multi().del(k).hset(k, 'otp', String(otp), 'tries', '0').pexpire(k, ttlMs).exec();
  }
  async validate(purpose: OtpPurpose, email: string, otp: number): Promise<boolean> {
    return (await this.redis.eval(RedisOtpStore.VALIDATE, 1, this.prefix + key(purpose, email), String(otp), String(MAX_ATTEMPTS))) === 1;
  }
}
