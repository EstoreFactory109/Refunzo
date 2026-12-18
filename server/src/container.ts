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
import { Queue } from 'bullmq';
import { createEsfPlatform } from './esf/platform.js';
import { RedisEsfStore, RedisSharedDocumentStore } from './esf/store.js';
import { QUEUE_SCHEDULER } from './queues/index.js';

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
  // eStore Factory (src/esf): only when ESF_BASE_URL is set
  const esfPlatform = createEsfPlatform(env);
  let scheduler: Queue | null = null;
  const esf = esfPlatform ? {
    platform: esfPlatform,
    store: new RedisEsfStore(redis),
    shared: new RedisSharedDocumentStore(redis),
    sharedOrders: env.ESF_SHARED_ORDERS,
    sharedFees: env.ESF_SHARED_FEES,
    // the worker's new-client poll (src/workers/jobs.ts) picks up tokens stored in the last day and starts their first fetch
    kickNewClients: async () => {
      scheduler ??= new Queue(QUEUE_SCHEDULER, { connection: redis, prefix: 'refunds' });
      await scheduler.add('new-client-poll', {}, { jobId: `esf-new-client-${Date.now()}`, removeOnComplete: true, removeOnFail: 50 });
    },
  } : undefined;
  const deps: AppDeps = { env, repos, email, otp: new RedisOtpStore(redis), limiter: new RedisRateLimiter(redis), lwa: new HttpLwaClient(), lwaCredentials, stripe, now: nowNaive, cache, esf };
  const limiter = deps.limiter;
  const adminDeps: AdminDeps = { env, repos, admin, email, otp: deps.otp, limiter, now: nowNaive, cache, esf: esfPlatform ? { platform: esfPlatform, adminPersonId: env.ESF_ADMIN_PERSON_ID } : null };
  return { env, pool, db, repos, redis, cache, email, deps, adminDeps, images, lwaCredentials, stripe, close: async () => { await scheduler?.close(); await redis.quit(); await pool.end(); } };
}
export type Container = Awaited<ReturnType<typeof buildContainer>>;
