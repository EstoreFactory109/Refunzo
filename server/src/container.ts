import { Redis } from 'ioredis';
import { createPasswordCrypto } from './common/encryption.js';
import { setTimeZone } from './common/dates.js';
import { getEnv, type Env } from './config/env.js';
import { createDb, createPool } from './db/connection.js';
import { Repositories } from './repositories/index.js';
import { EmailCommon, createSesTransport } from './integrations/ses.js';
import { FsImageStore } from './integrations/fsImageStore.js';
import { HttpLwaClient, loadLwaCredentials } from './integrations/lwa.js';
import { createStripeApi } from './integrations/stripeGateway.js';
import { EmailService } from './services/emailService.js';
import { RedisOtpStore } from './services/otpStore.js';
import { RedisRateLimiter } from './http/rateLimit.js';
import { nowNaive } from './common/dates.js';
import type { AppDeps } from './http/deps.js';
import type { AdminDeps } from './admin/deps.js';
import { AdminRepositories } from './admin/repositories/index.js';
import { GridCache, RedisCacheStore } from './cache/gridCache.js';
import { setWriteObserver } from './cache/writeObserver.js';

/** Wires every real dependency from the environment (the only place that does). */
export async function buildContainer(env: Env = getEnv()) {
  setTimeZone(env.APP_TZ);
  const pool = createPool(env);
  const db = createDb(pool);
  // AES only for passwords not re-hashed yet (fix #21)
  const crypto = env.AES_KEY && env.AES_IV ? createPasswordCrypto(env.AES_KEY, env.AES_IV) : undefined;
  const stripe = createStripeApi(env.STRIPE_SECRET_KEY);
  const images = new FsImageStore(env.FILE_STORAGE_ROOT);
  const repoDeps = { db, crypto, stripe, images };
  const repos = new Repositories(repoDeps);
  const admin = new AdminRepositories(repoDeps, repos);
  const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
  // every write of this process (API or worker) moves the cache's table counters (src/cache/gridCache.ts)
  const cache = new GridCache(new RedisCacheStore(redis), { onError: (e) => console.error('grid cache:', (e as Error).message) });
  setWriteObserver(cache);
  const email = new EmailService({ repos, env, common: new EmailCommon(createSesTransport(env), env) });
  const lwaCredentials = await loadLwaCredentials(env);
  const deps: AppDeps = { env, repos, email, otp: new RedisOtpStore(redis), limiter: new RedisRateLimiter(redis), lwa: new HttpLwaClient(), lwaCredentials, stripe, now: nowNaive, cache };
  const limiter = deps.limiter;
  const adminDeps: AdminDeps = { env, repos, admin, email, otp: deps.otp, limiter, now: nowNaive, cache };
  return { env, pool, db, repos, redis, cache, email, deps, adminDeps, images, lwaCredentials, stripe, close: async () => { await redis.quit(); await pool.end(); } };
}
export type Container = Awaited<ReturnType<typeof buildContainer>>;
