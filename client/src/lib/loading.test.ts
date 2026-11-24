import { afterEach, describe, expect, it, vi } from 'vitest';
import { hasSignedInHint, setSignedInHint } from './signedInHint';
import { startBootSession, takeBootSession } from './bootSession';
import { prefetchAll, prefetchOne, segmentOf } from './prefetch';
import { firstFailure } from './parallel';

afterEach(() => { window.localStorage.clear(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe('signed-in hint', () => {
  it('is remembered per side and cleared', () => {
    expect(hasSignedInHint('app')).toBe(false);
    setSignedInHint('app', true);
    expect(hasSignedInHint('app')).toBe(true);
    expect(hasSignedInHint('admin')).toBe(false);
    setSignedInHint('app', false);
    expect(hasSignedInHint('app')).toBe(false);
  });
  it('works without storage: a throwing localStorage means "no hint", never an exception', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(hasSignedInHint('app')).toBe(false);
    expect(() => setSignedInHint('app', true)).not.toThrow();
    expect(() => setSignedInHint('app', false)).not.toThrow();
  });
});

describe('boot session', () => {
  it('the request started at boot is handed over once, per side; without one there is nothing to take', async () => {
    const make = vi.fn(async () => 'answer');
    startBootSession('app', make);
    startBootSession('app', make); // a second start does not send a second request
    expect(make).toHaveBeenCalledOnce();
    await expect(takeBootSession<string>('app')).resolves.toBe('answer');
    expect(takeBootSession('app')).toBeNull();
    expect(takeBootSession('admin')).toBeNull();
  });
  it('a failing request does not raise an unhandled rejection; the taker sees the failure', async () => {
    startBootSession('admin', () => Promise.reject(new Error('offline')));
    await expect(takeBootSession('admin')).rejects.toThrow('offline');
  });
});

describe('prefetch', () => {
  it('segmentOf takes the first path segment in lower case, ignoring query and hash', () => {
    expect(segmentOf('/Dashboard')).toBe('dashboard');
    expect(segmentOf('/edittickets/abc')).toBe('edittickets');
    expect(segmentOf('/reports?x=1')).toBe('reports');
    expect(segmentOf('/')).toBe('');
  });
  it('prefetchOne starts only the loader of that route, ignores unknown paths, and swallows a failing load', async () => {
    const dashboard = vi.fn(async () => ({ default: () => null }));
    const cases = vi.fn(() => Promise.reject(new Error('chunk failed')));
    const loaders = { dashboard, cases };
    prefetchOne(loaders, '/dashboard');
    prefetchOne(loaders, '/nothing');
    prefetchOne(loaders, '/cases');
    await Promise.resolve();
    expect(dashboard).toHaveBeenCalledOnce();
    expect(cases).toHaveBeenCalledOnce();
  });
  it('prefetchAll loads every page, one idle slot after the other', async () => {
    vi.useFakeTimers();
    const a = vi.fn(async () => ({ default: () => null }));
    const b = vi.fn(async () => ({ default: () => null }));
    prefetchAll({ a, b });
    expect(a).not.toHaveBeenCalled(); // nothing during the first paint
    await vi.advanceTimersByTimeAsync(300);
    expect(a).toHaveBeenCalledOnce();
    expect(b).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(300);
    expect(b).toHaveBeenCalledOnce();
  });
});

describe('firstFailure', () => {
  it('is null when everything worked, else the first failure in the order the calls were started', async () => {
    expect(firstFailure(await Promise.allSettled([Promise.resolve(1), Promise.resolve(2)]))).toBeNull();
    const r = await Promise.allSettled([Promise.resolve(1), Promise.reject(new Error('second')), Promise.reject(new Error('third'))]);
    expect((firstFailure(r)!.reason as Error).message).toBe('second');
  });
});
