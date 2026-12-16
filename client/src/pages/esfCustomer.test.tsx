import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Index from './Index';
import LogOut from './LogOut';
import Password from './Password';
import { OtherAppsMenu } from '../components/OtherAppsMenu';
import { mockFetch, renderAt } from './authTestUtils';
import { navigateExternal } from '../lib/externalNav';

vi.mock('../lib/externalNav', () => ({ navigateExternal: vi.fn() }));
afterEach(() => { vi.unstubAllGlobals(); vi.mocked(navigateExternal).mockClear(); });

const PID = '11111111-2222-3333-4444-555555555555';
const ESF = {
  accountUrl: 'https://app.esf.test/account/', billing: { status: 'active', unpaid: [] }, loginSource: 'esf',
  servicesUrl: 'https://app.esf.test/service-selection/', logoutUrl: 'https://api.esf.test/auth/logout',
};
const SIGNED_IN = { isUserLoggedIn: true, isUserAmazonConnected: true, userName: 'Ann', userId: PID };

describe('eStore Factory customers in Refunzo', () => {
  it('a linked customer using the old password form is sent to eStore Factory', async () => {
    mockFetch((c) => (c.url === 'Authentication/perform/login'
      ? { status: 409, body: { code: 'USE_ESF_SIGN_IN', message: 'Sign in on eStore Factory.', url: 'https://app.esf.test/sign-in/' } }
      : undefined));
    renderAt(<Index />);
    const u = userEvent.setup();
    await u.type(screen.getByPlaceholderText('Email Address'), 'a@b.com');
    await u.type(screen.getByPlaceholderText('Password'), 'secret');
    await u.click(screen.getByRole('button', { name: 'Sign In' }));
    await waitFor(() => expect(navigateExternal).toHaveBeenCalledWith('https://app.esf.test/sign-in/'));
  });

  it('the profile page points to the eStore Factory account', async () => {
    mockFetch(() => undefined);
    renderAt(<Password />, '/profile', { ...SIGNED_IN, esf: ESF } as never);
    expect(await screen.findByRole('heading', { name: 'Your profile is on eStore Factory' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Open my eStore Factory account' }));
    expect(navigateExternal).toHaveBeenCalledWith('https://app.esf.test/account/#account');
  });

  it('sign-out also signs out of eStore Factory', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${String(input)} ${init?.credentials ?? ''}`.trim());
      return new Response('{}', { status: 200 });
    }));
    renderAt(<LogOut />, '/logout', { ...SIGNED_IN, esf: ESF } as never);
    await waitFor(() => expect(screen.getByTestId('path').textContent).toBe('/'));
    expect(calls).toEqual(['POST /app/api/Authentication/logout same-origin', 'POST https://api.esf.test/auth/logout include']);
  });

  it('the app menu lists the ads tool and the services page, only for eStore Factory customers', async () => {
    renderAt(<OtherAppsMenu />, '/', { ...SIGNED_IN, esf: ESF } as never);
    await userEvent.click(screen.getByRole('button', { name: /other tools/i }));
    const items = await screen.findAllByRole('menuitem');
    expect(items.map((i) => [i.textContent, i.getAttribute('href')])).toEqual([
      ['Amazon Ads Automation Tool', ESF.servicesUrl], ['See all tools', ESF.servicesUrl],
    ]);
  });

  it('no menu without eStore Factory', () => {
    renderAt(<OtherAppsMenu />, '/', SIGNED_IN);
    expect(screen.queryByRole('button', { name: /other tools/i })).not.toBeInTheDocument();
  });
});
