import session from 'express-session';
import type { Redis } from 'ioredis';

/**
 * express-session store on ioredis: one JSON value per session id with a sliding idle timeout (AddSession(): IdleTimeout 20 minutes, extended on every
 * request that touches the session). connect-redis 11 only speaks the node-redis API, so this is the small adapter ioredis needs.
 */
export class IoRedisSessionStore extends session.Store {
  constructor(private readonly redis: Redis, private readonly ttlSeconds = 20 * 60, private readonly prefix = 'refunds:sess:') {
    super();
  }
  get(sid: string, cb: (err: unknown, session?: session.SessionData | null) => void): void {
    this.redis.get(this.prefix + sid).then((v) => cb(null, v ? (JSON.parse(v) as session.SessionData) : null), (e: unknown) => cb(e));
  }
  set(sid: string, sess: session.SessionData, cb?: (err?: unknown) => void): void {
    this.redis.set(this.prefix + sid, JSON.stringify(sess), 'EX', this.ttlSeconds).then(() => cb?.(), (e: unknown) => cb?.(e));
  }
  override touch(sid: string, _sess: session.SessionData, cb?: () => void): void {
    this.redis.expire(this.prefix + sid, this.ttlSeconds).then(() => cb?.(), () => cb?.());
  }
  destroy(sid: string, cb?: (err?: unknown) => void): void {
    this.redis.del(this.prefix + sid).then(() => cb?.(), (e: unknown) => cb?.(e));
  }
}
