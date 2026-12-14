import { render, screen, waitFor, fireEvent, cleanup, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionProvider } from '../state/session';
import { UiVariantContext } from '../ui/variant';
import { comboValue, pickValue } from '../test/uiHelpers';

const charts: { config: any; update: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn>; data: { labels: unknown; points: unknown } }[] = [];
vi.mock('highcharts', () => {
  const chart = (_el: unknown, config: any) => {
    const c: any = { config, data: { labels: config.xAxis.categories, points: config.series[0].data }, destroy: vi.fn() };
    c.update = vi.fn((o: any) => { c.data = { labels: o.xAxis.categories, points: o.series[0].data }; });
    charts.push(c);
    return c;
  };
  return { default: { chart } };
});

import Dashboard from './Dashboard';

const TOK = [
  { id: 'aaaaaaaa-0000-0000-0000-000000000001', region: 'USA', sellerPartnerId: 'SP1', sellerName: 'Shop One', isInError: false },
];
const VM = {
  expectedRefund: { shipments: 1, lost: 2, damaged: 3, disposed: 4, missing: 5, underpaid: 6, fee: 7, total: 28 },
  openCases: 4, averageSuccessRatio: 0, totalReimbursements: 1200, totalCases: 9, chartDataPoints: [1, 2, 3], chartLables: ['Jan', 'Feb', 'Mar'],
};

let calls: { url: string; method: string; body?: any }[];
let cards: unknown[];
let tokens: unknown[];
function stubFetch() {
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body as string) : undefined });
    const body = url.endsWith('person/tokens') ? tokens : url.endsWith('person/cards') ? cards : url.endsWith('Dashboard/data') ? VM : null;
    return new Response(JSON.stringify(body), { status: 200 });
  }));
}
const renderPage = (initial = { isUserLoggedIn: true, isUserAmazonConnected: true }) =>
  render(
    <MemoryRouter initialEntries={['/dashboard']}>
      <SessionProvider initial={initial}>
        <UiVariantContext.Provider value="modern">
          <Routes>
            <Route path="/" element={<div>LOGIN</div>} />
            <Route path="/dashboard" element={<Dashboard />} />
            <Route path="/settings" element={<div>SETTINGS</div>} />
          </Routes>
        </UiVariantContext.Provider>
      </SessionProvider>
    </MemoryRouter>,
  );

beforeEach(() => { charts.length = 0; cards = [{ id: 'c' }]; tokens = TOK; stubFetch(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Dashboard', () => {
  it('loads tokens, cards and data in the original order and shows the figures with the currency', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText('Total Cases').closest('.ui-stat'))
      .toHaveTextContent('9'));
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'GET /app/api/Authentication/person/tokens', 'GET /app/api/Settings/person/cards', 'POST /app/api/Dashboard/data',
    ]);
    const post = calls[2]!.body;
    expect(post.merchantToken).toBe('00000000-0000-0000-0000-000000000000');
    expect(post.startDate).toMatch(/^\d{4}-\d{2}-\d{2}T00:00:00$/);
    expect(post.endDate).toMatch(/^\d{4}-\d{2}-\d{2}T00:00:00$/);
    expect(screen.getByText('Expected Refund').closest('.ui-stat'))
      .toHaveTextContent('$28'); // ALL + exactly one token -> its currency
    expect(screen.getByText('Total Reimbursements').closest('.ui-stat'))
      .toHaveTextContent('$1,200');
    expect(screen.getByText('Open Cases').closest('.ui-stat'))
      .toHaveTextContent('4');
    await userEvent.click(screen.getByRole('combobox', { name: 'Merchant' }));
    expect(screen.getByRole('option', { name: 'ALL' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Shop One (SP1)' })).toBeInTheDocument();
  });

  it('draws the line chart with the original data in the shared (Bid-Bison) chart theme', async () => {
    renderPage();
    await waitFor(() => expect(charts[0]!.data.labels).toEqual(['Jan', 'Feb', 'Mar']));
    const c = charts[0]!;
    expect(c.config.chart).toMatchObject({ height: 480, backgroundColor: '#151922' }); // Bid-Bison's chart settings
    expect(c.config.series[0]).toMatchObject({ type: 'line', name: 'Reimbursements', color: '#8992d4' });
    expect(c.data.points).toEqual([1, 2, 3]);
    expect(c.update).toHaveBeenCalled();
  });

  it('reloads with the chosen merchant and shows no currency for ALL when there are several tokens', async () => {
    tokens = [...TOK, { id: 'bbbbbbbb-0000-0000-0000-000000000002', region: 'GBR', sellerPartnerId: '', sellerName: 'Shop Two', isInError: false }];
    renderPage();
    await waitFor(() => expect(calls).toHaveLength(3));
    await waitFor(() => expect(screen.getByText('Total Cases').closest('.ui-stat'))
      .toHaveTextContent('9'));
    expect(screen.getByText('Expected Refund').closest('.ui-stat'))
      .toHaveTextContent(/^Expected Refund28$/);
    await userEvent.click(screen.getByRole('combobox', { name: 'Merchant' }));
    expect(screen.getByRole('option', { name: 'Shop Two' })).toBeInTheDocument(); // no brackets without a partner id
    await userEvent.keyboard('{Escape}');
    await pickValue('Merchant', 'bbbbbbbb-0000-0000-0000-000000000002');
    await waitFor(() => expect(calls).toHaveLength(4));
    expect(calls[3]!.body.merchantToken).toBe('bbbbbbbb-0000-0000-0000-000000000002');
    expect(comboValue('Merchant')).toBe('bbbbbbbb-0000-0000-0000-000000000002');
    await waitFor(() => expect(screen.getByText('Expected Refund').closest('.ui-stat'))
      .toHaveTextContent('£28'));
  });

  it('reloads when the start or end date changes', async () => {
    renderPage();
    await waitFor(() => expect(calls).toHaveLength(3));
    fireEvent.change(screen.getByLabelText('Start'), { target: { value: '2026-01-15' } });
    await waitFor(() => expect(calls).toHaveLength(4));
    expect(calls[3]!.body.startDate).toBe('2026-01-15T00:00:00');
    fireEvent.change(screen.getByLabelText('End'), { target: { value: '2026-02-20' } });
    await waitFor(() => expect(calls).toHaveLength(5));
    expect(calls[4]!.body).toMatchObject({ startDate: '2026-01-15T00:00:00', endDate: '2026-02-20T00:00:00' });
  });

  it('asks to authorize a card in a dialog when there are no cards, and closes it', async () => {
    cards = [];
    renderPage();
    const dialog = await screen.findByRole('dialog', { name: 'Do you want us to work on your refund claims?' });
    expect(within(dialog).getByRole('link', { name: 'Authorize Card' })).toHaveAttribute('href', '/settings');
    expect(within(dialog).queryByRole('button', { name: 'Authorize Card' })).not.toBeInTheDocument(); // a link, not a link inside a button
    await userEvent.click(within(dialog).getAllByRole('button', { name: 'Close' }).at(-1)!); // the footer button (the header has a close icon too)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('keeps the dialog away when a card exists; Authorize Card goes to settings', async () => {
    cards = [];
    renderPage();
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('link', { name: 'Authorize Card' }));
    expect(await screen.findByText('SETTINGS')).toBeInTheDocument();
  });

  it('shows no dialog when a card exists', async () => {
    renderPage();
    await waitFor(() => expect(calls).toHaveLength(3));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('the expected refund breakdown opens from the info button (hover, focus or click) and lists every part', async () => {
    renderPage();
    await waitFor(() => expect(calls).toHaveLength(3));
    const btn = screen.getByRole('button', { name: 'Expected refund breakdown' });
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    await userEvent.click(btn);
    const tip = screen.getByRole('tooltip');
    for (const [k, v] of [['Shipments', '1'], ['Lost', '2'], ['Damaged', '3'], ['Disposed', '4'], ['Missing', '5'], ['Underpaid', '6'], ['Fees', '7']]) {
      expect(within(tip).getByText(k!).nextSibling).toHaveTextContent(v!);
    }
    await userEvent.unhover(btn);
    await userEvent.tab(); // focus leaves
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('is gated: not logged in -> redirect to / and nothing is requested (not even the tokens)', async () => {
    renderPage({ isUserLoggedIn: false, isUserAmazonConnected: false });
    expect(await screen.findByText('LOGIN')).toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  it('a failed Dashboard/data answer shows a message and keeps the figures and the chart as they were', async () => {
    renderPage();
    await waitFor(() => expect(charts[0]!.data.labels).toEqual(['Jan', 'Feb', 'Mar']));
    const updates = charts[0]!.update.mock.calls.length;
    const base = (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).getMockImplementation()!;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('Dashboard/data')) { calls.push({ url, method: 'POST' }); return new Response(JSON.stringify({ title: 'Bad Request' }), { status: 400 }); }
      return base(url, init);
    }));
    fireEvent.change(screen.getByLabelText('Start'), { target: { value: '2026-01-15' } });
    expect(await screen.findByRole('alert')).toHaveTextContent('Loading the dashboard data failed: the server did not accept the data.');
    expect(screen.getByText('Total Cases').closest('.ui-stat'))
      .toHaveTextContent('9');
    expect(charts[0]!.data.labels).toEqual(['Jan', 'Feb', 'Mar']);
    expect(charts[0]!.update.mock.calls.length).toBe(updates);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('a failed token request shows a message and stops the spinner', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => { calls.push({ url, method: 'GET' }); return new Response('', { status: 500 }); }));
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('Loading the dashboard failed (status 500)');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('is gated: Amazon not connected -> redirect to /', async () => {
    renderPage({ isUserLoggedIn: true, isUserAmazonConnected: false });
    expect(await screen.findByText('LOGIN')).toBeInTheDocument();
  });
});
