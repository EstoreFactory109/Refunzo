import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionProvider, useSession } from './session';
import { AdminSessionProvider, useAdminSession } from '../admin/state/session';
import { startBootSession, takeBootSession } from '../lib/bootSession';
import { hasSignedInHint, setSignedInHint } from '../lib/signedInHint';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.localStorage.clear(); takeBootSession('app'); takeBootSession('admin'); });

const answer = (ok: boolean, body: unknown) => ({ ok, status: ok ? 200 : 401, text: '', json: () => body });
const Show = () => { const s = useSession(); return <p>{s.ready ? `ready:${s.isUserLoggedIn ? s.userName : 'anon'}` : 'waiting'}</p>; };
const ShowAdmin = () => { const s = useAdminSession(); return <p>{s.ready ? `ready:${s.isUserLoggedIn ? s.userName : 'anon'}` : 'waiting'}</p>; };

describe('session start-up uses the request main.tsx already started', () => {
  it('customer: takes the running request (no second one), becomes ready and remembers the hint', async () => {
    const fetchSpy = vi.fn(); vi.stubGlobal('fetch', fetchSpy);
    startBootSession('app', async () => answer(true, { personId: 'p1', name: 'Ann Lee', email: 'a@b.c', tokenCount: 2 }));
    render(<SessionProvider restore><Show /></SessionProvider>);
    expect(screen.getByText('waiting')).toBeInTheDocument();
    expect(await screen.findByText('ready:Ann Lee')).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(hasSignedInHint('app')).toBe(true);
  });

  it('customer: an anonymous answer clears the hint; a failed request carries on as signed out', async () => {
    setSignedInHint('app', true);
    startBootSession('app', async () => answer(false, null));
    const { unmount } = render(<SessionProvider restore><Show /></SessionProvider>);
    expect(await screen.findByText('ready:anon')).toBeInTheDocument();
    expect(hasSignedInHint('app')).toBe(false);
    unmount();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    startBootSession('app', () => Promise.reject(new Error('offline')));
    render(<SessionProvider restore><Show /></SessionProvider>);
    expect(await screen.findByText('ready:anon')).toBeInTheDocument();
  });

  it('without a boot request the provider asks itself (tests, later mounts)', async () => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ personId: 'p', name: 'Bo', email: 'b@c.d', tokenCount: 0 })));
    vi.stubGlobal('fetch', fetchSpy);
    render(<SessionProvider restore><Show /></SessionProvider>);
    expect(await screen.findByText('ready:Bo')).toBeInTheDocument();
    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it('back office: the same, on its own side', async () => {
    const fetchSpy = vi.fn(); vi.stubGlobal('fetch', fetchSpy);
    startBootSession('admin', async () => answer(true, { personId: 'a1', name: 'Staff One', email: 's@x.y', isAdmin: true }));
    render(<AdminSessionProvider restore><ShowAdmin /></AdminSessionProvider>);
    await waitFor(() => expect(screen.getByText('ready:Staff One')).toBeInTheDocument());
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(hasSignedInHint('admin')).toBe(true);
    expect(hasSignedInHint('app')).toBe(false);
  });

  it('signing in / out through the provider keeps the hint in step', async () => {
    let api!: ReturnType<typeof useSession>;
    const Grab = () => { api = useSession(); return null; };
    render(<SessionProvider><Grab /></SessionProvider>);
    api.set({ isUserLoggedIn: true });
    expect(hasSignedInHint('app')).toBe(true);
    api.set({ isUserLoggedIn: false });
    expect(hasSignedInHint('app')).toBe(false);
    api.set({ isUserLoggedIn: true });
    api.reset();
    expect(hasSignedInHint('app')).toBe(false);
  });
});
