import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { SessionProvider, useSession } from '../state/session';
import { exchangeEsfSession, signOutOfEsf, wantsDirect } from './esfLogin';
import { navigateExternal } from './externalNav';

vi.mock('./externalNav', () => ({ navigateExternal: vi.fn() }));

afterEach(() => { vi.unstubAllGlobals(); vi.mocked(navigateExternal).mockClear(); });

const PID = '11111111-2222-3333-4444-555555555555';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const URLS = { signInUrl: 'https://app.esf.test/sign-in/?service=refunzo', refreshUrl: 'https://api.esf.test/auth/refresh' };

/** fetch stub: `routes` answer by path (without /app/api/), in order when given a list. */
function stub(routes: Record<string, Response | (() => Response) | (Response | (() => Response))[]>) {
  const calls: { url: string; body: string | null; credentials?: string }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).replace(/^\/app\/api\//, '');
    calls.push({ url, body: (init?.body as string | undefined) ?? null, credentials: init?.credentials });
    const r = routes[url];
    const next = Array.isArray(r) ? r.shift() : r;
    if (!next) return new Response('', { status: 404 });
    return typeof next === 'function' ? next() : next;
  }));
  return calls;
}

describe('exchangeEsfSession', () => {
  it('turns the eStore Factory login into a Refunzo session', async () => {
    const calls = stub({ 'esf/session': json({ personId: PID }) });
    expect(await exchangeEsfSession()).toEqual({ ok: true });
    expect(calls).toEqual([{ url: 'esf/session', body: null, credentials: 'same-origin' }]);
  });

  it('renews an expired eStore Factory cookie once, then tries again', async () => {
    const calls = stub({
      'esf/session': [json({ code: 'ESF_NO_SESSION', message: 'expired', ...URLS }, 401), json({ personId: PID })],
      [URLS.refreshUrl]: json({}),
    });
    expect(await exchangeEsfSession(true)).toEqual({ ok: true });
    expect(calls.map((c) => c.url)).toEqual(['esf/session', URLS.refreshUrl, 'esf/session']);
    expect(calls[0]!.body).toBe('{"explicit":true}');
    expect(calls[1]!.credentials).toBe('include');
  });

  it('reports why it could not, with the sign-in page', async () => {
    stub({ 'esf/session': json({ code: 'ESF_NO_SESSION', message: 'Not signed in on eStore Factory.', ...URLS }, 401), [URLS.refreshUrl]: json({}, 401) });
    expect(await exchangeEsfSession()).toEqual({ ok: false, code: 'ESF_NO_SESSION', message: 'Not signed in on eStore Factory.', signInUrl: URLS.signInUrl, forgotUrl: null });
  });
});

function Probe() {
  const loc = useLocation();
  const s = useSession();
  return <div data-testid="state">{JSON.stringify({ path: loc.pathname, l: s.isUserLoggedIn, esf: s.esf ?? null, esfLogin: s.esfLogin, r: s.ready })}</div>;
}
const renderApp = (url: string) => render(
  <MemoryRouter initialEntries={[url]}>
    <SessionProvider restore>
      <App />
      <Probe />
    </SessionProvider>
  </MemoryRouter>,
);
const state = () => JSON.parse(screen.getByTestId('state').textContent!);
/** Records whether the old sign-in form was ever drawn, even for one render. */
const watchForForm = () => {
  let seen = false;
  const check = () => { if (document.body.textContent?.includes('Welcome back')) seen = true; };
  // look at every node as it was added, so a form drawn and removed between two checks still counts
  const obs = new MutationObserver((records) => {
    for (const r of records) for (const n of Array.from(r.addedNodes)) if (n.textContent?.includes('Welcome back')) seen = true;
    check();
  });
  obs.observe(document.body, { childList: true, subtree: true, characterData: true });
  return () => { check(); obs.disconnect(); return seen; };
};

describe('common login on app start', () => {
  const esfInfo = { accountUrl: 'https://app.esf.test/account/', billing: { status: 'active', unpaid: [] }, loginSource: 'esf' };

  it('no Refunzo session but an eStore Factory one: signed in without the login page', async () => {
    stub({
      'Authentication/session': [new Response('', { status: 401 }), json({ personId: PID, name: 'Ann', email: 'a@b.c', tokenCount: 1, esf: esfInfo })],
      'esf/session': json({ personId: PID }),
    });
    renderApp('/help');
    expect(await screen.findByRole('heading', { name: 'Self support videos' })).toBeInTheDocument();
    expect(state()).toMatchObject({ path: '/help', l: true, esf: esfInfo, r: true });
  });

  it('opened at the start page from the services page: signed in on the way, straight to the dashboard (not the sign-in form)', async () => {
    stub({
      'Authentication/session': [new Response('', { status: 401 }), json({ personId: PID, name: 'Ann', email: 'a@b.c', tokenCount: 1, esf: esfInfo })],
      'esf/session': json({ personId: PID }),
    });
    const sawForm = watchForForm();
    renderApp('/');
    await waitFor(() => expect(state()).toMatchObject({ path: '/dashboard', l: true, r: true }));
    expect(screen.queryByRole('tab', { name: 'Sign In' })).not.toBeInTheDocument();
    expect(sawForm()).toBe(false);
  });

  it('signed in but no Amazon account in Refunzo: the start page opens the connect page', async () => {
    stub({ 'Authentication/session': json({ personId: PID, name: 'Ann', email: 'a@b.c', tokenCount: 0, esf: esfInfo }) });
    renderApp('/');
    await waitFor(() => expect(state()).toMatchObject({ path: '/home', l: true, r: true }));
  });

  it('signed out of Refunzo earlier and not signed in on eStore Factory: straight to its sign-in page, never the old form', async () => {
    const calls = stub({
      'Authentication/session': new Response('', { status: 401 }),
      'esf/session': [
        json({ code: 'ESF_SIGNED_OUT', message: 'Signed out of Refunzo.', ...URLS }, 401),
        json({ code: 'ESF_NO_SESSION', message: 'Not signed in on eStore Factory.', ...URLS }, 401),
      ],
      [URLS.refreshUrl]: () => json({}, 401),
    });
    renderApp('/');
    await waitFor(() => expect(navigateExternal).toHaveBeenCalledWith(URLS.signInUrl));
    expect(calls.filter((c) => c.url === 'esf/session').map((c) => c.body)).toEqual([null, JSON.stringify({ explicit: true })]);
    // while the browser leaves for eStore Factory: the loading splash, not the old form
    expect(screen.queryByRole('tab', { name: 'Sign In' })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Loading');
  });

  it('signed out of Refunzo earlier but signed in on eStore Factory again: back into the app', async () => {
    const info = { personId: PID, name: 'Ann', email: 'a@b.c', tokenCount: 1 };
    stub({
      'Authentication/session': [new Response('', { status: 401 }), json(info)],
      'esf/session': [json({ code: 'ESF_SIGNED_OUT', message: 'Signed out of Refunzo.', ...URLS }, 401), json({ ok: true })],
    });
    renderApp('/');
    await waitFor(() => expect(state()).toMatchObject({ path: '/dashboard', l: true }));
    expect(navigateExternal).not.toHaveBeenCalled();
  });

  it('signed out of Refunzo earlier, ?direct=1: the old form with "Continue with eStore Factory"', async () => {
    stub({
      'Authentication/session': new Response('', { status: 401 }),
      'esf/session': () => json({ code: 'ESF_SIGNED_OUT', message: 'Signed out of Refunzo.', ...URLS }, 401),
    });
    renderApp('/?direct=1');
    await waitFor(() => expect(state()).toMatchObject({ l: false, r: true, esfLogin: { signInUrl: URLS.signInUrl } }));
    expect(screen.getByRole('button', { name: 'Continue with eStore Factory' })).toBeInTheDocument();
    expect(navigateExternal).not.toHaveBeenCalled();
  });

  it('switched off on the server: no button', async () => {
    stub({ 'Authentication/session': new Response('', { status: 401 }), 'esf/session': json({ code: 'ESF_DISABLED', message: 'off' }, 404) });
    renderApp('/help');
    await waitFor(() => expect(state()).toMatchObject({ path: '/', r: true, esfLogin: null }));
    expect(screen.queryByRole('button', { name: 'Continue with eStore Factory' })).not.toBeInTheDocument();
  });
});

describe('old Refunzo pages go to eStore Factory', () => {
  const FORGOT = 'https://app.esf.test/forgot-password/';
  const noSession = () => stub({
    'Authentication/session': new Response('', { status: 401 }),
    'esf/session': () => json({ code: 'ESF_NO_SESSION', message: 'Not signed in on eStore Factory.', ...URLS, forgotUrl: FORGOT }, 401),
    [URLS.refreshUrl]: () => json({}, 401),
  });

  it('not signed in anywhere: the sign-in page sends the person to eStore Factory', async () => {
    noSession();
    const sawForm = watchForForm();
    renderApp('/');
    await waitFor(() => expect(navigateExternal).toHaveBeenCalledWith(URLS.signInUrl));
    expect(screen.queryByRole('tab', { name: 'Sign In' })).not.toBeInTheDocument();
    expect(sawForm()).toBe(false);
  });

  it('?direct=1 keeps the old form', async () => {
    noSession();
    renderApp('/?direct=1');
    await waitFor(() => expect(state()).toMatchObject({ r: true, esfLogin: { code: 'ESF_NO_SESSION' } }));
    expect(navigateExternal).not.toHaveBeenCalled();
    expect(screen.getByRole('tab', { name: 'Sign In' })).toBeInTheDocument();
  });

  it('forgot password goes to eStore Factory', async () => {
    noSession();
    renderApp('/forgot-password');
    await waitFor(() => expect(navigateExternal).toHaveBeenCalledWith(FORGOT));
  });

  it('helpers: wantsDirect and signOutOfEsf', async () => {
    expect(wantsDirect('?direct=1')).toBe(true);
    expect(wantsDirect('')).toBe(false);
    const calls = stub({ 'https://api.esf.test/auth/logout': json({}) });
    await signOutOfEsf('https://api.esf.test/auth/logout');
    expect(calls).toEqual([{ url: 'https://api.esf.test/auth/logout', body: null, credentials: 'include' }]);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('down'); }));
    await expect(signOutOfEsf('https://api.esf.test/auth/logout')).resolves.toBeUndefined();
    await expect(signOutOfEsf(undefined)).resolves.toBeUndefined();
  });
});
