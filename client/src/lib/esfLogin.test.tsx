import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { SessionProvider, useSession } from '../state/session';
import { exchangeEsfSession } from './esfLogin';

afterEach(() => vi.unstubAllGlobals());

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
    expect(await exchangeEsfSession()).toEqual({ ok: false, code: 'ESF_NO_SESSION', message: 'Not signed in on eStore Factory.', signInUrl: URLS.signInUrl });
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

  it('neither: the login page offers "Continue with eStore Factory"', async () => {
    stub({
      'Authentication/session': new Response('', { status: 401 }),
      'esf/session': () => json({ code: 'ESF_SIGNED_OUT', message: 'Signed out of Refunzo.', ...URLS }, 401),
    });
    renderApp('/help');
    await waitFor(() => expect(state()).toMatchObject({ path: '/', l: false, r: true, esfLogin: { signInUrl: URLS.signInUrl } }));
    expect(screen.getByRole('button', { name: 'Continue with eStore Factory' })).toBeInTheDocument();
  });

  it('switched off on the server: no button', async () => {
    stub({ 'Authentication/session': new Response('', { status: 401 }), 'esf/session': json({ code: 'ESF_DISABLED', message: 'off' }, 404) });
    renderApp('/help');
    await waitFor(() => expect(state()).toMatchObject({ path: '/', r: true, esfLogin: null }));
    expect(screen.queryByRole('button', { name: 'Continue with eStore Factory' })).not.toBeInTheDocument();
  });
});
