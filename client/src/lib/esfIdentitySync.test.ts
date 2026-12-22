import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkEsfIdentity, startEsfIdentitySync } from './esfIdentitySync';

afterEach(() => { vi.unstubAllGlobals(); });

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const REFRESH = 'https://api.esf.test/auth/refresh';

/** fetch stub: answers by path (without /app/api/), in order when given a list. */
function stub(routes: Record<string, Response | Response[]>) {
  const calls: { url: string; body: string | null }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).replace(/^\/app\/api\//, '');
    calls.push({ url, body: (init?.body as string | undefined) ?? null });
    const r = routes[url];
    const next = Array.isArray(r) ? r.shift() : r;
    return next ?? new Response('', { status: 404 });
  }));
  return calls;
}

describe('checkEsfIdentity', () => {
  it('does nothing while it is the same person', async () => {
    const calls = stub({ 'esf/check': json({ state: 'same' }) });
    const changed = vi.fn();
    expect(await checkEsfIdentity(changed)).toBe('same');
    expect(changed).not.toHaveBeenCalled();
    expect(calls.map((c) => c.url)).toEqual(['esf/check']);
  });

  it('signs in as the person eStore Factory has when someone else signed in there', async () => {
    const calls = stub({ 'esf/check': json({ state: 'switched' }), 'esf/session': json({ personId: 'p2' }) });
    const changed = vi.fn();
    expect(await checkEsfIdentity(changed)).toBe('switched');
    expect(changed).toHaveBeenCalledOnce();
    expect(calls.map((c) => c.url)).toEqual(['esf/check', 'esf/session']);
  });

  it('stays put when the new sign-in does not work', async () => {
    stub({ 'esf/check': json({ state: 'switched' }), 'esf/session': json({ code: 'ESF_NOT_PROVISIONED' }, 404) });
    const changed = vi.fn();
    expect(await checkEsfIdentity(changed)).toBe('unknown');
    expect(changed).not.toHaveBeenCalled();
  });

  it('renews an expired eStore Factory cookie before deciding', async () => {
    const calls = stub({ 'esf/check': [json({ state: 'no_session', refreshUrl: REFRESH }), json({ state: 'same' })], [REFRESH]: json({}) });
    const changed = vi.fn();
    expect(await checkEsfIdentity(changed)).toBe('same');
    expect(calls.map((c) => c.url)).toEqual(['esf/check', REFRESH, 'esf/check']);
    expect(changed).not.toHaveBeenCalled();
  });

  it('signs out here too when nobody is signed in on eStore Factory', async () => {
    const calls = stub({
      'esf/check': [json({ state: 'no_session', refreshUrl: REFRESH }), json({ state: 'ended' })],
      [REFRESH]: json({}, 401),
    });
    const changed = vi.fn();
    expect(await checkEsfIdentity(changed)).toBe('signed-out');
    expect(changed).toHaveBeenCalledOnce();
    expect(calls.map((c) => c.url)).toEqual(['esf/check', REFRESH, 'esf/check']);
    expect(calls[2]!.body).toBe('{"end":true}');
  });

  it('never acts on an error', async () => {
    stub({ 'esf/check': json({}, 500) });
    const changed = vi.fn();
    expect(await checkEsfIdentity(changed)).toBe('unknown');
    expect(changed).not.toHaveBeenCalled();
  });
});

describe('startEsfIdentitySync', () => {
  it('checks at start and when the tab comes back, not more than once in 4 seconds', async () => {
    vi.useFakeTimers();
    try {
      const calls = stub({ 'esf/check': [json({ state: 'same' }), json({ state: 'same' }), json({ state: 'same' })] });
      const stop = startEsfIdentitySync(vi.fn());
      await vi.advanceTimersByTimeAsync(0);
      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(5000);
      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toHaveLength(2);
      stop();
      await vi.advanceTimersByTimeAsync(5000);
      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
