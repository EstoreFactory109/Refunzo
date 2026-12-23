import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionProvider } from '../state/session';
import { DateRangeProvider } from '../state/dateRange';
import Cases from './Cases';
import { UiVariantContext } from '../ui/variant';
import { openActions, pickValue } from '../test/uiHelpers';
import { pagedBody, tokenFilter } from '../test/serverGridMock';
import { casesColumns } from '../lib/gridSpecs/customer';
import type { CasesGridViewModel } from '../types/wire';

const T1 = 'aaaaaaaa-0000-0000-0000-000000000001';
const T2 = 'bbbbbbbb-0000-0000-0000-000000000002';
const mk = (i: number, over: Record<string, unknown> = {}) => ({
  id: `id-${i}`, region: 'USA', personTokenId: T1, caseUrlDomain: 'https://sc.example', caseId: `CASE${i}`, caseType: 1, caseSource: 'Lost',
  discrepancy: i, expected: 10 * i, reimbursed: 5 * i, caseStatus: 'Open', lastUpdated: `2026-03-0${i}T10:00:00`, ...over,
});
const CASES: CasesGridViewModel[] = [
  mk(1), mk(2, { region: 'GBR', personTokenId: T2 }), mk(3, { caseStatus: 'Closed' }), mk(4, { lastUpdated: null }), mk(5), mk(6, { personTokenId: T2, region: 'DEU' }), mk(7),
];

let calls: { url: string; method: string }[];
beforeEach(() => {
  window.sessionStorage.clear(); // the shared period starts at All time in every test
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET' });
    const body = url.endsWith('person/tokens')
      ? [{ id: T1, region: 'USA', sellerPartnerId: 'SP1', sellerName: 'One', isInError: false }, { id: T2, region: 'GBR', sellerPartnerId: '', sellerName: 'Two', isInError: false }]
      : url.includes('grid/cases') ? pagedBody(url, CASES, casesColumns, { prefilter: tokenFilter }) : null;
    return new Response(JSON.stringify(body), { status: 200 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const renderPage = (initial = { isUserLoggedIn: true, isUserAmazonConnected: true }) =>
  render(
    <MemoryRouter initialEntries={['/cases']}>
      <SessionProvider initial={initial}>
        <DateRangeProvider side="app" userId="u1">
          <UiVariantContext.Provider value="modern">
            <Routes><Route path="/" element={<div>LOGIN</div>} /><Route path="/cases" element={<Cases />} /></Routes>
          </UiVariantContext.Provider>
        </DateRangeProvider>
      </SessionProvider>
    </MemoryRouter>,
  );
const ids = () => screen.queryAllByText(/^CASE\d$/).map((e) => e.textContent);
// the per-column filters live behind the "Filters" button of the modern grid
const filter = (caption: string, v: string) => {
  if (!screen.queryByLabelText(`Filter ${caption}`)) fireEvent.click(screen.getByRole('button', { name: /Filters/ }));
  fireEvent.change(screen.getByLabelText(`Filter ${caption}`), { target: { value: v } });
};
// the modern grid starts at 10 rows; these tests are about 5-row pages, so the page size is set to 5 as soon as the rows are there
const ready = async () => { await waitFor(() => expect(ids().length).toBeGreaterThan(0)); fireEvent.change(screen.getByLabelText('Page size'), { target: { value: '5' } }); await waitFor(() => expect(ids().length).toBeLessThanOrEqual(5)); };

describe('Cases', () => {
  it('the shared period: All time sends no dates; a period sends from / to and says undated rows stay', async () => {
    renderPage();
    await waitFor(() => expect(calls.some((c) => c.url.includes('grid/cases'))).toBe(true));
    expect(calls.find((c) => c.url.includes('grid/cases'))!.url).not.toMatch(/[?&](from|to)=/);
    expect(screen.getAllByPlaceholderText('All time').length).toBeGreaterThan(0);
    fireEvent.change(screen.getByLabelText('Start'), { target: { value: '2026-03-01' } });
    fireEvent.change(screen.getByLabelText('End'), { target: { value: '2026-03-31' } });
    await waitFor(() => expect(calls.at(-1)!.url).toMatch(/from=2026-03-01&to=2026-03-31/));
    expect(screen.getByText('Rows without a date are always shown.')).toBeInTheDocument();
  });

  it('loads tokens then the case list and shows the first page (5 rows, 7 items)', async () => {
    renderPage();
    await ready();
    expect(calls[0]).toMatchObject({ method: 'GET', url: '/app/api/Authentication/person/tokens' });
    expect(calls[1]!.url).toMatch(/^\/app\/api\/Reports\/grid\/cases\?page=1&pageSize=10&/); // the server pages: only a page travels
    expect(ids()).toEqual(['CASE1', 'CASE2', 'CASE3', 'CASE4', 'CASE5']);
    expect(screen.getByText('Showing Rows 1 to 5 of 7')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('combobox', { name: 'Seller account' }));
    expect(screen.getByRole('option', { name: 'ALL' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'One (SP1)' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Two' })).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(screen.getByText('01-Mar-2026')).toBeInTheDocument();
  });

  it('the seller account picker sits in the table card top row, with no separate filter box (Bid-Bison layout)', async () => {
    const { container } = renderPage();
    await ready();
    expect(container.querySelector('.ui-grid .ui-grid-bar')).toContainElement(screen.getByRole('combobox', { name: 'Seller account' }));
    expect(container.querySelector('.ui-toolbar')).toBeNull();
  });

  it('builds the View Case link from the domain and case id', async () => {
    renderPage();
    await ready();
    await openActions(0);
    const a = screen.getByRole('menuitem', { name: 'View Case' }) as HTMLAnchorElement;
    expect(a.getAttribute('href')).toBe('https://sc.example/cu/case-dashboard/view-case?ref=sc_cd_lobby_vc_v3&ie=UTF&caseID=CASE1');
    expect(a.target).toBe('_blank');
  });

  it('filters by merchant together with the column filters and the sort, which stay applied', async () => {
    renderPage();
    await ready();
    filter('Region', 'gbr');
    await waitFor(() => expect(ids()).toEqual(['CASE2']));
    await pickValue('Seller account', T2);
    await waitFor(() => expect(ids()).toEqual(['CASE2']));
    expect(screen.getByText('Showing Rows 1 to 1 of 1')).toBeInTheDocument();
    filter('Region', '');
    fireEvent.click(screen.getByText('Discrepancy'));
    fireEvent.click(screen.getByText('Discrepancy'));
    await waitFor(() => expect(ids()).toEqual(['CASE6', 'CASE2']));
    expect(screen.getByText('Showing Rows 1 to 2 of 2')).toBeInTheDocument();
    // back to ALL: the descending sort is still applied
    await pickValue('Seller account', '00000000-0000-0000-0000-000000000000');
    await waitFor(() => expect(ids()).toEqual(['CASE7', 'CASE6', 'CASE5', 'CASE4', 'CASE3']));
    // the merchant is a parameter of the request (a pre-filter the server applies), ALL sends none
    const gridCalls = calls.filter((c) => c.url.includes('grid/cases')).map((c) => new URL(c.url, 'http://x').searchParams.get('token'));
    expect(gridCalls).toContain(T2);
    expect(gridCalls.at(-1)).toBeNull();
  });

  it('text filters are "contains", case-insensitive on the shown text', async () => {
    renderPage();
    await ready();
    filter('Region', 'gB');
    await waitFor(() => expect(ids()).toEqual(['CASE2']));
    filter('Region', '');
    filter('Status', 'CLOS');
    await waitFor(() => expect(ids()).toEqual(['CASE3']));
  });

  it('number filters match the ToString() text', async () => {
    renderPage();
    await ready();
    filter('Expected', '5');
    await waitFor(() => expect(ids()).toEqual(['CASE5']));
  });

  it('Last Updated filters on the displayed dd-MMM-yyyy text, case-insensitively; rows without a date never match', async () => {
    renderPage();
    await ready();
    filter('Last Updated', 'mar');
    await waitFor(() => expect(ids()).toEqual(['CASE1', 'CASE2', 'CASE3', 'CASE5', 'CASE6']));
    filter('Last Updated', '03-MAR');
    await waitFor(() => expect(ids()).toEqual(['CASE3']));
    filter('Last Updated', '-Mar-2026');
    await waitFor(() => expect(screen.getByText('Showing Rows 1 to 5 of 6')).toBeInTheDocument());
    expect(ids()).not.toContain('CASE4');
  });

  it('sorts (single column, asc -> desc) and pages', async () => {
    renderPage();
    await ready();
    fireEvent.click(screen.getByText('Discrepancy'));
    await waitFor(() => expect(ids()).toEqual(['CASE1', 'CASE2', 'CASE3', 'CASE4', 'CASE5']));
    fireEvent.click(screen.getByText('Discrepancy'));
    await waitFor(() => expect(ids()).toEqual(['CASE7', 'CASE6', 'CASE5', 'CASE4', 'CASE3']));
    fireEvent.click(screen.getByLabelText('Next page'));
    await waitFor(() => expect(ids()).toEqual(['CASE2', 'CASE1']));
    expect(screen.getByText('Showing Rows 6 to 7 of 7')).toBeInTheDocument();
  });

  it('sorts Last Updated with the null date first when ascending', async () => {
    renderPage();
    await ready();
    fireEvent.click(screen.getByText('Last Updated'));
    await waitFor(() => expect(ids()[0]).toBe('CASE4'));
  });

  it('page size change shows more rows', async () => {
    renderPage();
    await ready();
    fireEvent.change(screen.getByLabelText('Page size'), { target: { value: '10' } });
    await waitFor(() => expect(ids()).toHaveLength(7));
    expect(screen.getByText('Showing Rows 1 to 7 of 7')).toBeInTheDocument();
  });

  it('is gated: not logged in -> redirect to / and no request at all (not even the tokens)', async () => {
    renderPage({ isUserLoggedIn: false, isUserAmazonConnected: false });
    expect(await screen.findByText('LOGIN')).toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  it('shows a readable error and stops the spinner when the list cannot be loaded', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      calls.push({ url, method: 'GET' });
      return url.endsWith('person/tokens') ? new Response('[]', { status: 200 }) : new Response('', { status: 500 });
    }));
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('Loading the cases failed (status 500)');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('is gated: Amazon not connected -> redirect to / and no request', async () => {
    renderPage({ isUserLoggedIn: true, isUserAmazonConnected: false });
    expect(await screen.findByText('LOGIN')).toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });
});
