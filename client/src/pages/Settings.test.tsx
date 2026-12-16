import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { SessionProvider } from '../state/session';
import Settings from './Settings';
import { navigateExternal } from '../lib/externalNav';
import { UiVariantContext } from '../ui/variant';
import { pickValue } from '../test/uiHelpers';

const regionBox = () => screen.getByRole('combobox', { name: 'Region' });
const openAmazon = async () => { await userEvent.click(await screen.findByRole('tab', { name: 'Add Amazon Accounts' })); };

vi.mock('../lib/externalNav', () => ({ navigateExternal: vi.fn() }));

interface Call { method: string; url: string; body: unknown }
let calls: Call[];
let tokens: unknown[];
const OK = { isUserLoggedIn: true, isUserAmazonConnected: true };

const regions = [
  { id: 'r1', region: 'NA', visibleName: 'North America', sellerCentralUrl: null, apiEndpoint: null, marketPlaceId: null, requestSignedBy: null },
  { id: 'r2', region: 'EU', visibleName: 'Europe', sellerCentralUrl: null, apiEndpoint: null, marketPlaceId: null, requestSignedBy: null },
];
const cards = [{ id: 'c1', personId: 'p', last4Digits: '4242', expiryDate: '12/2030', cardBrand: 'visa', cardCountry: 'US' }];

let stripe: { elements: ReturnType<typeof vi.fn>; confirmPayment: ReturnType<typeof vi.fn>; retrievePaymentIntent: ReturnType<typeof vi.fn> };
let mount: ReturnType<typeof vi.fn>;
let stripeCtor: ReturnType<typeof vi.fn>;

beforeEach(() => {
  calls = [];
  tokens = [
    { id: 't1', region: 'NA', sellerPartnerId: 'A1', sellerName: 'Shop A', isInError: false },
    { id: 't2', region: 'EU', sellerPartnerId: 'A2', sellerName: 'Shop B', isInError: true },
  ];
  vi.mocked(navigateExternal).mockClear();
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = String(input).replace('/app/api/', '');
    calls.push({ method: init?.method ?? 'GET', url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url === 'Authentication/regions/all') return new Response(JSON.stringify(regions));
    if (url === 'Authentication/person/tokens') return new Response(JSON.stringify(tokens));
    if (url === 'Settings/person/cards') return new Response(JSON.stringify(cards));
    if (url.startsWith('Authentication/consent/url')) return new Response(JSON.stringify({ url: 'https://sellercentral.example/consent?x=1' }));
    if (url === 'settings/create/payment/intent') return new Response(JSON.stringify({ clientSecret: 'cs_test_secret' }));
    return new Response('');
  }));
  mount = vi.fn();
  stripe = {
    elements: vi.fn(() => ({ create: vi.fn(() => ({ mount, destroy: vi.fn() })) })),
    confirmPayment: vi.fn(async () => ({ error: { type: 'card_error', message: 'Your card was declined.' } })),
    retrievePaymentIntent: vi.fn(),
  };
  stripeCtor = vi.fn(() => stripe);
  (window as unknown as { Stripe: unknown }).Stripe = stripeCtor;
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); delete (window as unknown as { Stripe?: unknown }).Stripe; window.history.pushState({}, '', '/'); });

function renderPage(initial: Record<string, unknown> = OK, url = '/settings') {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <SessionProvider initial={initial}>
        <UiVariantContext.Provider value="modern">
          <Routes>
            <Route path="/" element={<div>login page</div>} />
            <Route path="/settings" element={<Settings />} />
          </Routes>
        </UiVariantContext.Provider>
      </SessionProvider>
    </MemoryRouter>,
  );
}
const urls = () => calls.map((c) => `${c.method} ${c.url}`);

describe('Settings', () => {
  it('redirects to / when not logged in, without requests or Stripe', async () => {
    renderPage({ isUserLoggedIn: false, isUserAmazonConnected: false });
    expect(await screen.findByText('login page')).toBeInTheDocument();
    expect(calls).toHaveLength(0);
    expect(stripeCtor).not.toHaveBeenCalled();
  });

  it('loads only the cards at first; the regions and linked accounts load together when the Amazon tab is first opened (and only once)', async () => {
    renderPage();
    expect(await screen.findByText('XXXX-XXXX-XXXX-4242')).toBeInTheDocument();
    expect(urls().filter((u) => !u.includes('payment/intent'))).toEqual(['GET Settings/person/cards']);
    expect(screen.getByText('Existing Cards')).toBeInTheDocument();
    expect(screen.getByText('12/2030')).toBeInTheDocument();
    expect(screen.getByText('visa')).toBeInTheDocument();
    await openAmazon();
    await screen.findByText('Shop A');
    expect(urls().filter((u) => !u.includes('payment/intent'))).toEqual(['GET Settings/person/cards', 'GET Authentication/regions/all', 'GET Authentication/person/tokens']);
    await userEvent.click(screen.getByRole('tab', { name: 'Payments' }));
    await openAmazon();
    expect(urls().filter((u) => u.includes('tokens'))).toHaveLength(1);
  });

  it('shows placeholders while the cards are on their way, and the progress bar says so', async () => {
    let release: (r: Response) => void = () => undefined;
    const base = (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).getMockImplementation()!;
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => (String(url).endsWith('Settings/person/cards') ? new Promise<Response>((res) => { release = res; }) : base(url, init))));
    renderPage();
    expect(await screen.findByRole('status')).toHaveTextContent('Loading…');
    expect(screen.getByText('Existing Cards').closest('section')).toHaveAttribute('aria-busy', 'true');
    release(new Response(JSON.stringify(cards)));
    expect(await screen.findByText('XXXX-XXXX-XXXX-4242')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('lists linked accounts, with a Regenerate Token button only for those in error', async () => {
    renderPage();
    await openAmazon();
    await screen.findByText('Shop A');
    expect(screen.getByText('Shop B').closest('tr')).toHaveClass('tone-red'); // the account in error is marked
    expect(within(screen.getByText('Shop B').closest('tr')!).getByText('Needs reconnecting')).toBeInTheDocument();
    expect(within(screen.getByText('Shop A').closest('tr')!).getByText('Connected')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Regenerate Token' })).toHaveLength(1);
  });

  it('the region box starts on the placeholder and lists the regions', async () => {
    renderPage();
    await openAmazon();
    await screen.findByText('Shop A');
    expect(regionBox()).toHaveTextContent('Please select a region...');
    await userEvent.click(regionBox());
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['North America', 'Europe']);
  });

  it('a region that is picked is valid at once; Connect Amazon without one shows "Please select a region!" and does not call the server', async () => {
    renderPage();
    await openAmazon();
    await screen.findByText('Shop A');
    await userEvent.click(screen.getByRole('button', { name: 'Connect Amazon' }));
    expect(await screen.findByText('Please select a region!')).toBeInTheDocument();
    expect(regionBox().closest('.ui-select')).toHaveClass('is-invalid');
    expect(urls().some((u) => u.includes('consent'))).toBe(false);
    expect(navigateExternal).not.toHaveBeenCalled();
    await pickValue('Region', 'EU');
    expect(regionBox().closest('.ui-select')).toHaveClass('is-valid');
    expect(screen.queryByText('Please select a region!')).not.toBeInTheDocument();
  });

  it('encodes the region in the consent url query', async () => {
    tokens = [{ id: 't3', region: 'A&B +C', sellerPartnerId: 'A3', sellerName: 'Shop C', isInError: true }];
    renderPage();
    await openAmazon();
    await userEvent.click(await screen.findByRole('button', { name: 'Regenerate Token' }));
    await waitFor(() => expect(navigateExternal).toHaveBeenCalled());
    expect(urls()).toContain('GET Authentication/consent/url?region=A%26B%20%2BC');
  });

  it('a failed consent url request shows a message and the spinner stops', async () => {
    const base = (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).getMockImplementation()!;
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) =>
      (String(input).includes('consent/url') ? new Response('', { status: 400 }) : base(input, init))));
    renderPage();
    await openAmazon();
    await userEvent.click(await screen.findByRole('button', { name: 'Regenerate Token' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Connecting Amazon failed: the server did not accept the data.');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(navigateExternal).not.toHaveBeenCalled();
  });

  it('a failed load shows a message instead of a spinner that never stops', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 500 })));
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('Loading the settings failed (status 500)');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('Connect Amazon with no region chosen shows "Please select a region!" and does not call the server', async () => {
    renderPage();
    await openAmazon();
    await screen.findByText('Shop A');
    await userEvent.click(screen.getByRole('button', { name: 'Connect Amazon' }));
    expect(await screen.findByText('Please select a region!')).toBeInTheDocument();
    expect(urls().some((u) => u.includes('consent'))).toBe(false);
    expect(navigateExternal).not.toHaveBeenCalled();
  });

  it('Connect Amazon with a region asks for the consent url and navigates to it', async () => {
    renderPage();
    await openAmazon();
    await screen.findByText('Shop A');
    await screen.findByRole('combobox', { name: 'Region' });
    await pickValue('Region', 'EU');
    await userEvent.click(screen.getByRole('button', { name: 'Connect Amazon' }));
    await waitFor(() => expect(navigateExternal).toHaveBeenCalledWith('https://sellercentral.example/consent?x=1'));
    expect(urls()).toContain('GET Authentication/consent/url?region=EU');
  });

  it('Regenerate Token uses the region of that account', async () => {
    renderPage();
    await openAmazon();
    await userEvent.click(await screen.findByRole('button', { name: 'Regenerate Token' }));
    await waitFor(() => expect(navigateExternal).toHaveBeenCalledWith('https://sellercentral.example/consent?x=1'));
    expect(urls()).toContain('GET Authentication/consent/url?region=EU');
  });

  it('switches between the Payments and the Add Amazon Accounts tab', async () => {
    renderPage();
    await screen.findByText('XXXX-XXXX-XXXX-4242');
    expect(screen.getByRole('tab', { name: 'Payments' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getAllByRole('tabpanel').find((p) => !p.hasAttribute('hidden'))).toHaveTextContent('Add a New Credit Card');
    await userEvent.click(screen.getByRole('tab', { name: 'Add Amazon Accounts' }));
    expect(screen.getByRole('tab', { name: 'Add Amazon Accounts' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getAllByRole('tabpanel').find((p) => !p.hasAttribute('hidden'))).toHaveTextContent('Already Linked Accounts');
    // the payment form stays in the page (hidden) so the Stripe element survives a look at the other tab
    expect(document.getElementById('payment-form')).toBeInTheDocument();
    expect(document.getElementById('payment-form')!.closest('[role="tabpanel"]')).toHaveAttribute('hidden');
    await userEvent.click(screen.getByRole('tab', { name: 'Payments' }));
    expect(document.getElementById('payment-form')!.closest('[role="tabpanel"]')).not.toHaveAttribute('hidden');
  });

  describe('Stripe checkout', () => {
    it('creates the payment intent, builds the night-themed payment element and mounts it', async () => {
      renderPage();
      await waitFor(() => expect(mount).toHaveBeenCalledWith('#payment-element'));
      expect(stripeCtor).toHaveBeenCalledWith(expect.stringMatching(/^pk_/));
      const intent = calls.find((c) => c.url === 'settings/create/payment/intent')!;
      expect(intent).toMatchObject({ method: 'POST', body: { items: [{ id: 'verification' }] } });
      expect(stripe.elements).toHaveBeenCalledWith({ appearance: expect.objectContaining({ theme: 'night', variables: expect.objectContaining({ colorPrimary: '#e5484d' }) }), clientSecret: 'cs_test_secret' });
    });

    it('confirms the payment with the return url and shows the card error message for 4 seconds', async () => {
      renderPage();
      await waitFor(() => expect(mount).toHaveBeenCalled());
      fireEvent.submit(document.getElementById('payment-form')!);
      await waitFor(() => expect(stripe.confirmPayment).toHaveBeenCalledWith(expect.objectContaining({ confirmParams: { return_url: `${window.location.origin}/app/paymentconfirm` } })));
      const msg = document.getElementById('payment-message')!;
      await waitFor(() => expect(msg).toHaveTextContent('Your card was declined.'));
      expect(msg).not.toHaveClass('hidden');
      expect(document.getElementById('submit')).not.toBeDisabled();
    });

    it('shows a generic message for any other error type', async () => {
      stripe.confirmPayment.mockResolvedValue({ error: { type: 'api_error', message: 'x' } });
      renderPage();
      await waitFor(() => expect(mount).toHaveBeenCalled());
      fireEvent.submit(document.getElementById('payment-form')!);
      await waitFor(() => expect(document.getElementById('payment-message')).toHaveTextContent('An unexpected error occurred.'));
    });

    it('waits for Stripe.js when it is not loaded yet, then starts', async () => {
      delete (window as unknown as { Stripe?: unknown }).Stripe;
      renderPage();
      await screen.findByText('XXXX-XXXX-XXXX-4242'); // the page has loaded
      expect(stripeCtor).not.toHaveBeenCalled();
      // the page asked for the script itself (nothing had loaded it yet); when it arrives, the form starts
      const tag = await waitFor(() => { const t = document.querySelector('script[src="https://js.stripe.com/v3/"]'); expect(t).not.toBeNull(); return t!; });
      (window as unknown as { Stripe: unknown }).Stripe = stripeCtor;
      tag.dispatchEvent(new Event('load'));
      await waitFor(() => expect(mount).toHaveBeenCalledWith('#payment-element'));
      tag.remove();
    });

    it('shows a message when Stripe.js never loads (no exception)', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        delete (window as unknown as { Stripe?: unknown }).Stripe;
        renderPage();
        await screen.findByText('XXXX-XXXX-XXXX-4242'); // the page has loaded
        await act(async () => { vi.advanceTimersByTime(6000); });
        expect(await screen.findByText(/The payment form could not be loaded/)).toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
    });

    it('a confirmPayment answer without an error does not throw', async () => {
      stripe.confirmPayment.mockResolvedValue({});
      renderPage();
      await waitFor(() => expect(mount).toHaveBeenCalled());
      fireEvent.submit(document.getElementById('payment-form')!);
      await waitFor(() => expect(stripe.confirmPayment).toHaveBeenCalled());
      await waitFor(() => expect(document.getElementById('submit')).not.toBeDisabled());
      expect(document.getElementById('payment-message')).toHaveClass('hidden');
    });

    it('reports the payment status from the return url query', async () => {
      window.history.pushState({}, '', '/app/settings?payment_intent_client_secret=cs_x');
      stripe.retrievePaymentIntent.mockResolvedValue({ paymentIntent: { status: 'processing' } });
      renderPage();
      await waitFor(() => expect(document.getElementById('payment-message')).toHaveTextContent('Your payment is processing.'));
      expect(stripe.retrievePaymentIntent).toHaveBeenCalledWith('cs_x');
    });
  });
});

describe('people billed by eStore Factory', () => {
  const esf = {
    accountUrl: 'https://app.esf.test/account/', loginSource: 'esf',
    billing: { status: 'payment_failed' as const, unpaid: [{ invoiceId: 'i1', period: '2026-02', currency: 'USD', amount: 185.18, hostedUrl: 'https://pay.test/i1', lastError: 'declined' }] },
  };

  it('shows the card on eStore Factory instead of the $0.50 card form, and the unpaid commission', async () => {
    renderPage({ ...OK, esf });
    expect(await screen.findByRole('heading', { name: 'Your card is on eStore Factory' })).toBeInTheDocument();
    expect(screen.queryByText(/50 US Cents/)).not.toBeInTheDocument();
    expect(screen.getByText(/could not charge your card/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'pay now' })).toHaveAttribute('href', 'https://pay.test/i1');
    await userEvent.click(screen.getByRole('button', { name: 'Manage card and invoices' }));
    expect(navigateExternal).toHaveBeenCalledWith('https://app.esf.test/account/');
    expect(calls.map((c) => c.url)).not.toContain('Settings/person/cards');
    expect(stripeCtor).not.toHaveBeenCalled();
  });
});

describe('Settings: opened from the sidebar search', () => {
  it('?tab=amazonaccount opens the Add Amazon Accounts tab', async () => {
    renderPage(OK, '/settings?tab=amazonaccount');
    expect(await screen.findByRole('tab', { name: 'Add Amazon Accounts' })).toHaveAttribute('aria-selected', 'true');
  });

  it('an eStore Factory customer manages Amazon accounts on eStore Factory', async () => {
    const esf = { accountUrl: 'https://app.esf.test/account/', billing: { status: 'active', unpaid: [] }, loginSource: 'esf' };
    renderPage({ ...OK, esf });
    await openAmazon();
    await userEvent.click(await screen.findByRole('button', { name: 'Reconnect on eStore Factory' }));
    expect(navigateExternal).toHaveBeenLastCalledWith('https://app.esf.test/account/#amazon');
    await userEvent.click(screen.getByRole('button', { name: 'Manage Amazon accounts' }));
    expect(navigateExternal).toHaveBeenLastCalledWith('https://app.esf.test/account/#amazon');
    expect(screen.queryByRole('button', { name: 'Regenerate Token' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Region' })).not.toBeInTheDocument();
  });
});
