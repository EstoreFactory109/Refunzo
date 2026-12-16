import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AdminApp from './AdminApp';
import { AdminSessionProvider } from './state/session';
import { SIGNED_IN, mockFetch } from './testUtils';
import { navigateExternal } from '../lib/externalNav';

vi.mock('../lib/externalNav', () => ({ navigateExternal: vi.fn() }));

vi.mock('highcharts', () => ({ default: { chart: () => ({ update: vi.fn(), destroy: vi.fn() }) } }));

afterEach(() => vi.unstubAllGlobals());

const renderApp = (url: string, restore = true) =>
  render(<MemoryRouter initialEntries={[url]}><AdminSessionProvider restore={restore}><AdminApp /></AdminSessionProvider></MemoryRouter>);

const SESSION = { personId: SIGNED_IN.userId, name: 'Ada Admin', email: 'ada@admin.test', isAdmin: true };

describe('AdminApp: session restore and the sign-in guard', () => {
  it('a browser refresh keeps an admin signed in: the session is restored from the server before any page decides', async () => {
    const calls = mockFetch((c) => (c.url === 'Authentication/session' ? { body: SESSION } : c.url === 'Person/clients' ? { body: [] } : c.url === 'Person/merchants' ? { body: [] } : { body: {} }));
    renderApp('/dashboard');
    expect(await screen.findByText('Client Dashboard')).toBeInTheDocument();
    expect(calls[0]).toMatchObject({ method: 'GET', url: 'Authentication/session' });
    expect(within(screen.getByRole('button', { name: 'User menu' })).getByText('Ada Admin')).toBeInTheDocument(); // the name in the top bar
  });

  it('nobody signed in (401 on the session check): a gated page sends the visitor to the sign-in page and loads nothing', async () => {
    const calls = mockFetch((c) => (c.url === 'Authentication/session' ? { status: 401 } : undefined));
    renderApp('/shipments');
    expect(await screen.findByText('Back office')).toBeInTheDocument();
    // no grid / client request went out: only the session check and the eStore Factory sign-in check (switched off here: 404)
    expect(calls.map((c) => c.url)).toEqual(['Authentication/session', 'esf/session']);
  });

  it('shows a spinner (not the login page) until the session check answers', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    vi.stubGlobal('fetch', vi.fn(async () => { await gate; return { ok: true, status: 200, text: async () => JSON.stringify(SESSION) } as unknown as Response; }));
    renderApp('/');
    expect(screen.getByRole('status')).toBeInTheDocument();
    expect(screen.queryByText('Back office')).not.toBeInTheDocument();
    release();
    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
  });

  it('a signed-in admin who opens the sign-in page goes straight to the dashboard', async () => {
    mockFetch((c) => (c.url === 'Authentication/session' ? { body: SESSION } : { body: [] }));
    renderApp('/');
    expect(await screen.findByText('Client Dashboard')).toBeInTheDocument();
  });

  it('the menu shows "Access Configuration" only for IsAdmin', async () => {
    mockFetch((c) => (c.url === 'Authentication/session' ? { body: { ...SESSION, isAdmin: false } } : { body: [] }));
    renderApp('/payments');
    expect(await screen.findByText('Customer Payment Methods')).toBeInTheDocument();
    expect(screen.queryByText('Access Configuration')).not.toBeInTheDocument();
    expect(screen.getAllByText('Customer Queries').length).toBeGreaterThan(0);
  });

  it('an unknown address says so', async () => {
    mockFetch((c) => (c.url === 'Authentication/session' ? { status: 401 } : undefined));
    renderApp('/nope');
    expect(await screen.findByText("Sorry, there's nothing at this address.")).toBeInTheDocument();
  });

  it('logout with eStore Factory sign-in off ends the server session, clears the client and returns to the sign-in page', async () => {
    let signedOut = false;
    const calls = mockFetch((c) => {
      if (c.url === 'Authentication/session') return signedOut ? { status: 401 } : { body: SESSION };
      if (c.url === 'Authentication/logout') { signedOut = true; return { body: '' }; }
      if (c.url.startsWith('esf/')) return { status: 404, body: { code: 'ESF_DISABLED', message: 'off' } };
      return { body: [] };
    });
    renderApp('/payments');
    await screen.findByText('Customer Payment Methods');
    await userEvent.click(screen.getByRole('button', { name: 'User menu' }));
    await userEvent.click(screen.getByRole('menuitem', { name: /Log out/ }));
    expect(await screen.findByText('Back office')).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST' && c.url === 'Authentication/logout')).toBe(true);
    // gated pages are closed again
    expect(screen.queryByText('Customer Payment Methods')).not.toBeInTheDocument();
  });

  it('logout with eStore Factory sign-in on: signed out there too and sent to its sign-in page, never the password form', async () => {
    let signedOut = false;
    const calls = mockFetch((c) => {
      if (c.url === 'Authentication/session') return signedOut ? { status: 401 } : { body: SESSION };
      if (c.url === 'Authentication/logout') { signedOut = true; return { body: '' }; }
      if (c.url === 'esf/links') return { body: { signInUrl: 'https://app.esf.test/sign-in/', logoutUrl: 'https://api.esf.test/auth/logout' } };
      if (c.url === 'https://api.esf.test/auth/logout') return { body: {} };
      return { body: [] };
    });
    renderApp('/payments');
    await screen.findByText('Customer Payment Methods');
    await userEvent.click(screen.getByRole('button', { name: 'User menu' }));
    await userEvent.click(screen.getByRole('menuitem', { name: /Log out/ }));
    await waitFor(() => expect(navigateExternal).toHaveBeenCalledWith('https://app.esf.test/sign-in/'));
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(expect.arrayContaining(['POST Authentication/logout', 'POST https://api.esf.test/auth/logout']));
    expect(screen.queryByText('Back office')).not.toBeInTheDocument();
    // the start page was never opened on the way, so nothing could sign the admin back in
    expect(calls.some((c) => c.url === 'esf/session')).toBe(false);
  });
});

import { adminTitle } from './AdminApp';
describe('adminTitle (the <PageTitle> of each Blazor page)', () => {
  it('Tickets, EditTickets and LogOut say Refund Inspector, all else Refund Backend', () => {
    for (const p of ['/tickets', '/edittickets/abc', '/logout', '/Tickets']) expect(adminTitle(p)).toBe('Refund Inspector - eStore Factory');
    for (const p of ['/', '/dashboard', '/ticketsx', '/home', '/profile']) expect(adminTitle(p)).toBe('Refund Backend - eStore Factory');
  });
});
