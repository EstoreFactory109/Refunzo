/**
 * Invalidates every cached list (customer and back office) at once. Use it after changing the database BY HAND (direct SQL, scripts/migrate-from-sqlserver.ts,
 * scripts/rehash-passwords.ts): writes made through the app or the worker invalidate by themselves.   npm run cache:flush
 */
import { Redis } from 'ioredis';
import { getEnv } from '../src/config/env.js';
import { GridCache, RedisCacheStore } from '../src/cache/gridCache.js';

const redis = new Redis(getEnv().REDIS_URL, { maxRetriesPerRequest: 1 });
await new GridCache(new RedisCacheStore(redis)).flush();
console.log('List cache flushed.');
await redis.quit();
