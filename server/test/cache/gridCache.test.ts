import { afterEach, describe, expect, it, vi } from 'vitest';
import { GridCache, MemoryCacheStore, type Dependency } from '../../src/cache/gridCache.js';
import { observeWrite, setWriteObserver } from '../../src/cache/writeObserver.js';

const DEPS: Dependency[] = [{ table: 'AllShipments', per: 'person' }, { table: 'AmazonRegions', per: 'global' }];
const mk = (opts = {}) => { const store = new MemoryCacheStore(); return { store, cache: new GridCache(store, opts) }; };
afterEach(() => setWriteObserver(null));

describe('GridCache.rows', () => {
  it('computes once, then serves the same rows from the cache (gzip round trip through the store)', async () => {
    const { store, cache } = mk({ lruSize: 0 }); // no in-process copy: the second answer must come out of the store
    const compute = vi.fn(async () => [{ id: 1, d: '2026-03-04T10:00:00', n: 0.1, s: 'é%_\\' }, { id: 2, n: null }]);
    const a = await cache.rows('shipments', 'P1', DEPS, compute);
    const b = await cache.rows('shipments', 'P1', DEPS, compute);
    expect(compute).toHaveBeenCalledOnce();
    expect(b).toEqual(a);
    expect(cache.stats).toMatchObject({ hits: 1, misses: 1 });
    const stored = [...store.data.values()][0]!;
    expect(stored[0]).toBe(0x1f); expect(stored[1]).toBe(0x8b); // gzip magic: what sits in Redis is compressed
  });

  it('keeps people apart: the key carries the owner', async () => {
    const { cache } = mk();
    await cache.rows('g', 'P1', DEPS, async () => [1]);
    expect(await cache.rows('g', 'P2', DEPS, async () => [2])).toEqual([2]);
    expect(await cache.rows('g', 'p1', DEPS, async () => [99])).toEqual([1]); // ids are case-insensitive
  });

  it('a write to a dependency of that person moves the counters, so the old entry is never used again', async () => {
    const { cache } = mk();
    const compute = vi.fn(async () => [compute.mock.calls.length]);
    expect(await cache.rows('g', 'P1', DEPS, compute)).toEqual([1]);
    await cache.before('AllShipments', ['p1'], false);
    await cache.after('AllShipments', ['p1'], false);
    expect(await cache.rows('g', 'P1', DEPS, compute)).toEqual([2]);
    expect(await cache.rows('g', 'P1', DEPS, compute)).toEqual([2]);
    expect(compute).toHaveBeenCalledTimes(2);
  });

  it('writes by another person, or to a table the list does not use, do not disturb the entry', async () => {
    const { cache } = mk();
    const compute = vi.fn(async () => [1]);
    await cache.rows('g', 'P1', DEPS, compute);
    await cache.after('AllShipments', ['p2'], false);
    await cache.after('Tickets', ['p1'], false);
    await cache.rows('g', 'P1', DEPS, compute);
    expect(compute).toHaveBeenCalledOnce();
  });

  it('a person-less write ("?") invalidates every person; a global dependency is moved by ANY write of its table', async () => {
    const { cache } = mk();
    const compute = vi.fn(async () => [1]);
    await cache.rows('g', 'P1', DEPS, compute);
    await cache.after('AllShipments', [], true);
    await cache.rows('g', 'P1', DEPS, compute);
    expect(compute).toHaveBeenCalledTimes(2);
    await cache.after('AmazonRegions', [], true);
    await cache.rows('g', 'P1', DEPS, compute);
    expect(compute).toHaveBeenCalledTimes(3);
    const admin: Dependency[] = [{ table: 'BackendLostInventory', per: 'global' }];
    const c2 = vi.fn(async () => [1]);
    await cache.rows('lost', 'scope1', admin, c2);
    await cache.after('BackendLostInventory', ['someone'], false);
    await cache.rows('lost', 'scope1', admin, c2);
    expect(c2).toHaveBeenCalledTimes(2);
  });

  it('flush() invalidates everything', async () => {
    const { cache } = mk();
    const compute = vi.fn(async () => [1]);
    await cache.rows('g', 'P1', DEPS, compute);
    await cache.flush();
    await cache.rows('g', 'P1', DEPS, compute);
    expect(compute).toHaveBeenCalledTimes(2);
  });

  it('a read that began before a write cannot leave stale rows behind: what it stores sits under a key nobody asks for after the write', async () => {
    const { cache } = mk();
    let release!: () => void;
    const slow = new Promise<void>((r) => { release = r; });
    const reader = cache.rows('g', 'P1', DEPS, async () => { await slow; return ['OLD']; });
    await new Promise((r) => setTimeout(r, 5)); // the reader has read the counters and is "querying"
    await cache.before('AllShipments', ['p1'], false);
    await cache.after('AllShipments', ['p1'], false); // the write commits meanwhile
    release();
    expect(await reader).toEqual(['OLD']); // that request itself saw the old rows (it started before the write)
    expect(await cache.rows('g', 'P1', DEPS, async () => ['NEW'])).toEqual(['NEW']); // the next one does not
  });

  it('Redis trouble is never an error for the caller: the rows are computed live (reads and writes of the cache both degrade)', async () => {
    const errors: unknown[] = [];
    const { store, cache } = mk({ onError: (e: unknown) => errors.push(e) });
    store.fail = true;
    expect(await cache.rows('g', 'P1', DEPS, async () => [7])).toEqual([7]);
    store.fail = false;
    const ok = vi.fn(async () => [8]);
    await cache.rows('g', 'P1', DEPS, ok);
    expect(cache.stats.errors).toBeGreaterThan(0);
    expect(errors.length).toBeGreaterThan(0);
  });

  it('keeps at most `lruSize` parsed arrays in the process, dropping the least recently used', async () => {
    const { store, cache } = mk({ lruSize: 2 });
    for (const o of ['a', 'b', 'c']) await cache.rows('g', o, DEPS, async () => [o]);
    // 'a' fell out of the in-process copy but is still in the store
    const compute = vi.fn(async () => ['recomputed']);
    expect(await cache.rows('g', 'a', DEPS, compute)).toEqual(['a']);
    expect(compute).not.toHaveBeenCalled();
    expect(store.data.size).toBe(3);
  });
});

describe('observeWrite', () => {
  it('bumps BEFORE the work and AFTER it (also when the work fails), with the people found on the entities', async () => {
    const { store, cache } = mk();
    setWriteObserver(cache);
    const order: string[] = [];
    const orig = store.bump.bind(store);
    store.bump = async (keys) => { order.push(`bump:${keys.join(',')}`); await orig(keys); };
    await observeWrite('AllShipments', [{ personId: 'AAA' }, { personId: 'aaa' }, { personId: 'BBB' }], async () => { order.push('write'); });
    expect(order).toEqual(['bump:refunds:gv:AllShipments:*,refunds:gv:AllShipments:aaa,refunds:gv:AllShipments:bbb', 'write', 'bump:refunds:gv:AllShipments:*,refunds:gv:AllShipments:aaa,refunds:gv:AllShipments:bbb']);
    order.length = 0;
    await expect(observeWrite('Persons', [{ id: 'x' }], async () => { throw new Error('rolled back'); })).rejects.toThrow('rolled back');
    expect(order).toEqual(['bump:refunds:gv:Persons:*,refunds:gv:Persons:?', 'bump:refunds:gv:Persons:*,refunds:gv:Persons:?']);
  });

  it('does nothing and costs nothing when no observer is set; a failing observer never fails the write', async () => {
    expect(await observeWrite('T', [{ personId: 'a' }], async () => 5)).toBe(5);
    const { store, cache } = mk();
    setWriteObserver(cache);
    store.fail = true;
    expect(await observeWrite('T', [{ personId: 'a' }], async () => 6)).toBe(6);
  });
});
