import { afterAll, describe, expect, it } from 'vitest';
import { Redis } from 'ioredis';
import { IoRedisSessionStore } from '../../src/http/redisSessionStore.js';

describe('IoRedisSessionStore (local Redis)', () => {
  const redis = new Redis('redis://localhost:6379');
  const prefix = `test:sess:${Date.now()}:`;
  afterAll(async () => { for (const k of await redis.keys(prefix + '*')) await redis.del(k); await redis.quit(); });
  const call = <T>(fn: (cb: (err: unknown, v?: T) => void) => void) => new Promise<T | undefined>((res, rej) => fn((e, v) => (e ? rej(e) : res(v))));

  it('stores, reads, touches (sliding TTL) and destroys a session', async () => {
    const store = new IoRedisSessionStore(redis, 100, prefix);
    await call((cb) => store.set('abc', { cookie: {}, values: { PersonId: 'p1' } } as never, cb));
    expect(await call((cb) => store.get('abc', cb))).toMatchObject({ values: { PersonId: 'p1' } });
    expect(await redis.ttl(prefix + 'abc')).toBeGreaterThan(90);
    await redis.expire(prefix + 'abc', 5);
    await call((cb) => store.touch('abc', {} as never, cb as never));
    expect(await redis.ttl(prefix + 'abc')).toBeGreaterThan(90);
    await call((cb) => store.destroy('abc', cb));
    expect(await call((cb) => store.get('abc', cb))).toBeNull();
  });
});
