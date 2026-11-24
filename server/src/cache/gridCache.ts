/**
 * The 30-minute Redis cache of a list's rows (the shaped rows as the browser has always received them, gzip-compressed JSON), for the lists whose tables the daily import
 * rewrites. It is never "deleted" and re-filled by hand; instead every cache KEY contains version counters of the tables the list is built from:
 *
 *   refunds:gv:<table>:<personId>   bumped by every write that touches one of that person's rows
 *   refunds:gv:<table>:?            bumped when a written row carries no person
 *   refunds:gv:<table>:*            bumped by every write of that table (lists that span persons, i.e. the back office)
 *   refunds:gv:epoch                bumped by `npm run cache:flush`
 *
 * A write (see writeObserver.ts) bumps BEFORE its transaction starts and again AFTER it ends. A key built from the old counters is simply never asked for again (the TTL
 * removes it), so no entry can survive a write; and because the counters move on both sides of the commit, a reader that computed its rows in the middle of a write can only
 * store them under a key nobody will ask for afterwards. If Redis is slow or down every call degrades to "compute live" - the cache can only ever change speed, not data.
 */
import { gunzip, gzip } from 'node:zlib';
import { promisify } from 'node:util';
import type { Redis } from 'ioredis';
import type { WriteObserver } from './writeObserver.js';

const gz = promisify(gzip);
const gunz = promisify(gunzip);

export const CACHE_TTL_SECONDS = 30 * 60;
const CALL_TIMEOUT_MS = 400;
const EPOCH = 'refunds:gv:epoch';

/** What a cached list depends on: a table, counted per person (customer lists) or as a whole (back-office lists). */
export interface Dependency { table: string; per: 'person' | 'global' }

/** The storage under the cache: plain commands only, so a memory fake can stand in for Redis. */
export interface CacheStore {
  get(key: string): Promise<Buffer | null>;
  set(key: string, value: Buffer, ttlSeconds: number): Promise<void>;
  /** counters as text ('0' for a counter that does not exist yet) */
  counters(keys: string[]): Promise<string[]>;
  /** add 1 to every counter */
  bump(keys: string[]): Promise<void>;
}

function withTimeout<R>(p: Promise<R>, what: string): Promise<R> {
  return new Promise<R>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`cache ${what} timed out`)), CALL_TIMEOUT_MS);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e as Error); });
  });
}

export class RedisCacheStore implements CacheStore {
  constructor(private readonly redis: Redis) {}
  get(key: string) { return withTimeout(this.redis.getBuffer(key), 'get'); }
  async set(key: string, value: Buffer, ttlSeconds: number) { await withTimeout(this.redis.set(key, value, 'EX', ttlSeconds), 'set'); }
  async counters(keys: string[]) {
    const v = await withTimeout(this.redis.mget(...keys), 'mget');
    return v.map((x) => x ?? '0');
  }
  async bump(keys: string[]) {
    const p = this.redis.pipeline();
    for (const k of keys) p.incr(k);
    await withTimeout(p.exec(), 'bump');
  }
}

/** In-memory stand-in (tests, local runs without Redis). */
export class MemoryCacheStore implements CacheStore {
  readonly data = new Map<string, Buffer>();
  readonly count = new Map<string, number>();
  /** every call, in order, for tests: ['bump', keys] ... */
  readonly log: [string, string[]][] = [];
  fail = false;
  async get(key: string) { if (this.fail) throw new Error('down'); return this.data.get(key) ?? null; }
  async set(key: string, value: Buffer) { if (this.fail) throw new Error('down'); this.data.set(key, value); }
  async counters(keys: string[]) { if (this.fail) throw new Error('down'); return keys.map((k) => String(this.count.get(k) ?? 0)); }
  async bump(keys: string[]) { if (this.fail) throw new Error('down'); this.log.push(['bump', keys]); for (const k of keys) this.count.set(k, (this.count.get(k) ?? 0) + 1); }
}

export interface CacheStats { hits: number; misses: number; errors: number }

export class GridCache implements WriteObserver {
  readonly stats: CacheStats = { hits: 0, misses: 0, errors: 0 };
  /** parsed arrays of recent keys (the key carries the versions, so this is as safe as Redis itself and saves parsing a big JSON on every page click) */
  private readonly lru = new Map<string, unknown[]>();
  constructor(private readonly store: CacheStore, private readonly opts: { ttlSeconds?: number; lruSize?: number; onError?: (e: unknown) => void } = {}) {}

  // ------------------------------------------------------------ invalidation (WriteObserver)
  private keysOf(table: string, people: string[], unknown: boolean): string[] {
    const keys = [`refunds:gv:${table}:*`];
    for (const p of people) keys.push(`refunds:gv:${table}:${p}`);
    if (unknown) keys.push(`refunds:gv:${table}:?`);
    return keys;
  }
  before(table: string, people: string[], unknown: boolean) { return this.store.bump(this.keysOf(table, people, unknown)); }
  after(table: string, people: string[], unknown: boolean) { return this.store.bump(this.keysOf(table, people, unknown)); }
  /** invalidate everything (`npm run cache:flush`, after a direct SQL edit) */
  flush() { return this.store.bump([EPOCH]); }

  // ------------------------------------------------------------ reads
  /** The counter keys a list built from `deps` for `owner` (a person id, or a back-office scope signature) depends on. */
  versionKeys(deps: readonly Dependency[], owner: string): string[] {
    const keys = [EPOCH];
    for (const d of deps) {
      if (d.per === 'global') keys.push(`refunds:gv:${d.table}:*`);
      else keys.push(`refunds:gv:${d.table}:${owner.toLowerCase()}`, `refunds:gv:${d.table}:?`);
    }
    return keys;
  }

  /**
   * The rows of list `grid` for `owner`: from the cache when an entry with the CURRENT counters exists, otherwise `compute()` (the real, live computation) and stored.
   * Any cache trouble falls back to `compute()`.
   */
  async rows<T>(grid: string, owner: string, deps: readonly Dependency[], compute: () => Promise<T[]>): Promise<T[]> {
    let key: string;
    try {
      const versions = await this.store.counters(this.versionKeys(deps, owner));
      key = `refunds:grid:${grid}:${owner.toLowerCase()}:${versions.join('.')}`;
    } catch (e) { return this.degrade(e, compute); }

    const parsed = this.lru.get(key);
    if (parsed) { this.lru.delete(key); this.lru.set(key, parsed); this.stats.hits++; return parsed as T[]; }
    try {
      const hit = await this.store.get(key);
      if (hit) {
        const rows = JSON.parse((await gunz(hit)).toString('utf8')) as T[];
        this.remember(key, rows);
        this.stats.hits++;
        return rows;
      }
    } catch (e) { return this.degrade(e, compute); }

    this.stats.misses++;
    const rows = await compute();
    try {
      await this.store.set(key, await gz(Buffer.from(JSON.stringify(rows), 'utf8')), this.opts.ttlSeconds ?? CACHE_TTL_SECONDS);
      this.remember(key, rows);
    } catch (e) { this.stats.errors++; this.opts.onError?.(e); }
    return rows;
  }

  private remember(key: string, rows: unknown[]): void {
    this.lru.set(key, rows);
    const max = this.opts.lruSize ?? 20;
    while (this.lru.size > max) this.lru.delete(this.lru.keys().next().value as string);
  }
  private async degrade<T>(e: unknown, compute: () => Promise<T[]>): Promise<T[]> {
    this.stats.errors++;
    this.opts.onError?.(e);
    return compute();
  }
}
