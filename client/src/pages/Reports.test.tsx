import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionProvider } from '../state/session';
import Reports from './Reports';
import userEvent from '@testing-library/user-event';
import { UiVariantContext } from '../ui/variant';
import { pagedBody } from '../test/serverGridMock';
import { reportsColumns } from '../lib/gridSpecs/customer';
import { openActions } from '../test/uiHelpers';

const mk = (i: number, over: Record<string, unknown> = {}) => ({
  reportsId: `rid-${i}`, region: 'USA', reportName: `Name${i}`, department: `Dept${i} (SP${i})`, startDate: `2026-0${i}-01T00:00:00`, creationDate: `2026-0${i}-10T08:30:00`,
  totalAmount: 100.5 * i, totalItems: i, reportLink: `api/Reports/download/rid-${i}`, ...over,
});
const REPORTS = [mk(1), mk(2, { region: 'GBR' }), mk(3), mk(4), mk(5), mk(6)];

let calls: { url: string; method: string }[];
beforeEach(() => {
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET' });
    return new Response(JSON.stringify(url.includes('Reports/grid') ? pagedBody(url, REPORTS, reportsColumns) : null), { status: 200 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const renderPage = (initial = { isUserLoggedIn: true, isUserAmazonConnected: true }) =>
  render(
    <MemoryRouter initialEntries={['/reports']}>
      <SessionProvider initial={initial}>
        <UiVariantContext.Provider value="modern">
          <Routes><Route path="/" element={<div>LOGIN</div>} /><Route path="/reports" element={<Reports />} /></Routes>
        </UiVariantContext.Provider>
      </SessionProvider>
    </MemoryRouter>,
  );
const depts = () => screen.queryAllByText(/^Dept\d/).map((e) => e.textContent?.slice(0, 5));
// the per-column filters live behind the "Filters" button of the modern grid
const filter = (caption: string, v: string) => {
  if (!screen.queryByLabelText(`Filter ${caption}`)) fireEvent.click(screen.getByRole('button', { name: /Filters/ }));
  fireEvent.change(screen.getByLabelText(`Filter ${caption}`), { target: { value: v } });
};
// the modern grid starts at 10 rows; these tests are about 5-row pages, so the page size is set to 5 as soon as the rows are there
const ready = async () => { await waitFor(() => expect(depts().length).toBeGreaterThan(0)); fireEvent.change(screen.getByLabelText('Page size'), { target: { value: '5' } }); await waitFor(() => expect(depts().length).toBeLessThanOrEqual(5)); };

describe('Reports', () => {
  it('loads the grid and shows formatted cells with download links', async () => {
    renderPage();
    await ready();
    expect(calls[0]).toMatchObject({ method: 'GET' });
    expect(calls[0]!.url).toMatch(/^\/app\/api\/Reports\/grid\?page=1&pageSize=10&/);
    expect(depts()).toEqual(['Dept1', 'Dept2', 'Dept3', 'Dept4', 'Dept5']);
    expect(screen.getByText('Showing Rows 1 to 5 of 6')).toBeInTheDocument();
    expect(screen.getByText('Jan, 2026')).toBeInTheDocument();
    expect(screen.getByText('10-Jan-2026')).toBeInTheDocument();
    await openActions(0);
    expect(screen.getByRole('menuitem', { name: 'Download Report' }).getAttribute('href')).toBe('/app/api/Reports/download/rid-1');
    await userEvent.keyboard('{Escape}');
    await openActions(1);
    expect(screen.getByRole('menuitem', { name: 'Download Report' }).getAttribute('href')).toBe('/app/api/Reports/download/rid-2');
  });

  it('filters text columns by contains (case-insensitive)', async () => {
    renderPage();
    await ready();
    filter('Region', 'gbr');
    await waitFor(() => expect(depts()).toEqual(['Dept2']));
    filter('Region', '');
    filter('Department', 'DEPT3');
    await waitFor(() => expect(depts()).toEqual(['Dept3']));
  });

  it('date columns filter on the displayed text, case-insensitively ("MMM, yyyy" for the report month)', async () => {
    renderPage();
    await ready();
    filter('Report Month', 'jan, 2026');
    await waitFor(() => expect(depts()).toEqual(['Dept1']));
    filter('Report Month', '01-JAN');
    await waitFor(() => expect(depts()).toEqual([]));
    filter('Report Month', 'MAR,');
    await waitFor(() => expect(depts()).toEqual(['Dept3']));
    filter('Report Month', '');
    filter('Created Date', '10-mar');
    await waitFor(() => expect(depts()).toEqual(['Dept3']));
  });

  it('shows a readable error and stops the spinner when the list cannot be loaded', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })));
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('Loading the reports failed (status 503)');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('number columns filter on ToString text', async () => {
    renderPage();
    await ready();
    filter('Amount Reimbursed', '201');
    await waitFor(() => expect(depts()).toEqual(['Dept2']));
  });

  it('sorts descending after two clicks and moves to page 2', async () => {
    renderPage();
    await ready();
    fireEvent.click(screen.getByText('Items Reimbursed'));
    fireEvent.click(screen.getByText('Items Reimbursed'));
    await waitFor(() => expect(depts()).toEqual(['Dept6', 'Dept5', 'Dept4', 'Dept3', 'Dept2']));
    fireEvent.click(screen.getByLabelText('Next page'));
    await waitFor(() => expect(depts()).toEqual(['Dept1']));
  });

  it('is gated: not logged in -> redirect to / and no request', async () => {
    renderPage({ isUserLoggedIn: false, isUserAmazonConnected: false });
    expect(await screen.findByText('LOGIN')).toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  it('is gated: Amazon not connected -> redirect to /', async () => {
    renderPage({ isUserLoggedIn: true, isUserAmazonConnected: false });
    expect(await screen.findByText('LOGIN')).toBeInTheDocument();
  });
});
