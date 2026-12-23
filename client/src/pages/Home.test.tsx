import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Home from './Home';
import * as helpers from './authHelpers';
import { mockFetch, renderAt, type Call } from './authTestUtils';
import { pickValue } from '../test/uiHelpers';
import { navigateExternal } from '../lib/externalNav';

const regionBox = () => screen.getByRole('combobox', { name: 'Region' });
const regionStatus = () => regionBox().closest('.ui-select');

vi.mock('./authHelpers', async (orig) => ({ ...(await orig<typeof import('./authHelpers')>()), hardNavigate: vi.fn() }));
vi.mock('../lib/externalNav', () => ({ navigateExternal: vi.fn() }));

const REGIONS = [{ id: '1', region: 'USA', visibleName: 'United States' }, { id: '2', region: 'AUS', visibleName: 'Australia' }];
let calls: Call[];
let complete = false;

beforeEach(() => {
  complete = false;
  vi.mocked(helpers.hardNavigate).mockClear();
  vi.mocked(navigateExternal).mockClear();
  calls = mockFetch((c) => {
    if (c.url === 'Authentication/regions/all') return { body: REGIONS };
    if (c.url === 'Authentication/login/is/complete') return { body: { result: complete } };
    if (c.url.startsWith('Authentication/consent/url')) return { body: { url: 'https://sellercentral.amazon.com/consent' } };
    return undefined;
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('Home', () => {
  it('signed in through eStore Factory: goes to its Amazon tab, never Refunzo\'s own form', async () => {
    const esf = { accountUrl: 'https://www.estorefactory.com/account/#account', signInUrl: 'https://www.estorefactory.com/sign-in/', billing: { status: 'active' as const, unpaid: [] }, loginSource: 'esf' };
    renderAt(<Home />, '/home', { isUserLoggedIn: true, esf });
    await waitFor(() => expect(navigateExternal).toHaveBeenCalledWith('https://www.estorefactory.com/account/#amazon'));
    expect(screen.queryByRole('combobox', { name: 'Region' })).not.toBeInTheDocument();
    expect(calls).toEqual([]); // no regions, no consent url: nothing from Refunzo's own Amazon app
    await userEvent.click(screen.getByRole('button', { name: 'Connect on eStore Factory' }));
    expect(navigateExternal).toHaveBeenLastCalledWith('https://www.estorefactory.com/account/#amazon');
    expect(helpers.hardNavigate).not.toHaveBeenCalled();
  });

  it('not logged in: shows <LogOff /> and goes to /', async () => {
    renderAt(<Home />, '/home');
    await waitFor(() => expect(screen.getByTestId('path').textContent).toBe('/'));
    expect(screen.queryByText('Connect Amazon')).not.toBeInTheDocument();
    expect(JSON.parse(screen.getByTestId('session').textContent!)).toMatchObject({ l: false, a: false });
  });

  it('logged in: loads the regions (with the placeholder first) and shows the notice', async () => {
    renderAt(<Home />, '/home', { isUserLoggedIn: true });
    expect(screen.getByText(/it may take up to 48 hours/)).toBeInTheDocument();
    await waitFor(() => expect(calls.map((c) => c.url)).toEqual(['Authentication/regions/all', 'Authentication/login/is/complete']));
    expect(regionBox()).toHaveTextContent('Please select a region...'); // the placeholder; the list holds the real regions
    await userEvent.click(regionBox());
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['United States', 'Australia']);
  });

  it('explains the three steps, and offers a way out (Log out) on this page that has no menu', async () => {
    renderAt(<Home />, '/home', { isUserLoggedIn: true });
    expect(screen.getByRole('heading', { name: 'Connect your Amazon account' })).toBeInTheDocument();
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Choose the Amazon marketplace of your seller account.',
      'Sign in to Amazon and approve access (you leave this page for a moment).',
      'You come back here and we start finding your refunds.',
    ]);
    expect(screen.getByRole('link', { name: 'Log out' })).toHaveAttribute('href', '/logout');
    expect(screen.getByRole('note')).toHaveTextContent(/it may take up to 48 hours/);
    await waitFor(() => expect(calls).toHaveLength(2));
  });

  it('redirects to /dashboard when the login is already complete', async () => {
    complete = true;
    renderAt(<Home />, '/home', { isUserLoggedIn: true });
    await waitFor(() => expect(screen.getByTestId('path').textContent).toBe('/dashboard'));
  });

  it('Connect Amazon sends the region and leaves the SPA for the consent url', async () => {
    renderAt(<Home />, '/home', { isUserLoggedIn: true });
    await waitFor(() => expect(calls).toHaveLength(2));
    const u = userEvent.setup();
    await pickValue('Region', 'AUS');
    expect(regionStatus()).toHaveClass('is-valid'); // Auto validation mode
    await u.click(screen.getByRole('button', { name: 'Connect Amazon' }));
    await waitFor(() => expect(helpers.hardNavigate).toHaveBeenCalledWith('https://sellercentral.amazon.com/consent'));
    expect(calls.map((c) => c.url)).toContain('Authentication/consent/url?region=AUS');
  });

  it('not logged in: no API call at all before the gate passes', async () => {
    renderAt(<Home />, '/home');
    await waitFor(() => expect(screen.getByTestId('path').textContent).toBe('/'));
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toHaveLength(0);
  });

  it('an empty selection fails validation: "Please select a region!", nothing is sent', async () => {
    renderAt(<Home />, '/home', { isUserLoggedIn: true });
    await waitFor(() => expect(calls).toHaveLength(2));
    await userEvent.click(screen.getByRole('button', { name: 'Connect Amazon' }));
    expect(await screen.findByText('Please select a region!')).toBeInTheDocument();
    expect(regionStatus()).toHaveClass('is-invalid');
    expect(calls.some((c) => c.url.startsWith('Authentication/consent/url'))).toBe(false);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    // choosing a region (Auto mode) makes it valid at once
    await pickValue('Region', 'AUS');
    expect(regionStatus()).toHaveClass('is-valid');
    expect(screen.queryByText('Please select a region!')).not.toBeInTheDocument();
  });

  it('the region is URL-encoded', async () => {
    calls = mockFetch((c) => {
      if (c.url === 'Authentication/regions/all') return { body: [{ id: '9', region: 'A&B+C', visibleName: 'Odd' }] };
      if (c.url === 'Authentication/login/is/complete') return { body: { result: false } };
      if (c.url.startsWith('Authentication/consent/url')) return { body: { url: 'https://x' } };
      return undefined;
    });
    renderAt(<Home />, '/home', { isUserLoggedIn: true });
    await waitFor(() => expect(calls).toHaveLength(2));
    await pickValue('Region', 'A&B+C');
    await userEvent.click(screen.getByRole('button', { name: 'Connect Amazon' }));
    await waitFor(() => expect(helpers.hardNavigate).toHaveBeenCalledWith('https://x'));
    expect(calls.map((c) => c.url)).toContain('Authentication/consent/url?region=A%26B%2BC');
  });

  it('a failing consent url request shows an error and stops the spinner', async () => {
    renderAt(<Home />, '/home', { isUserLoggedIn: true });
    await waitFor(() => expect(calls).toHaveLength(2));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mockFetch((c) => (c.url.startsWith('Authentication/consent/url') ? { status: 429, body: { title: 'Too Many Requests' } } : undefined));
    await pickValue('Region', 'USA');
    await userEvent.click(screen.getByRole('button', { name: 'Connect Amazon' }));
    expect(await screen.findByText('Too many attempts, please try again later.')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(helpers.hardNavigate).not.toHaveBeenCalled();
    vi.mocked(console.error).mockRestore();
  });

  it('a failing start-up load shows an error instead of a spinner forever', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mockFetch(() => ({ status: 500, text: '' }));
    renderAt(<Home />, '/home', { isUserLoggedIn: true });
    expect(await screen.findByText('Something went wrong.')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    vi.mocked(console.error).mockRestore();
  });
});
