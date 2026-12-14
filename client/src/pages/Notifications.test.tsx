import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionProvider } from '../state/session';
import Notifications from './Notifications';
import userEvent from '@testing-library/user-event';
import { within } from '@testing-library/react';
import { UiVariantContext } from '../ui/variant';
import { pagedBody } from '../test/serverGridMock';
import { notificationsColumns } from '../lib/gridSpecs/customer';

const g = (i: number) => `00000000-0000-0000-0000-00000000000${i}`;
const mk = (i: number, over: Record<string, unknown> = {}) => ({
  id: g(i), personId: g(9), personTokenId: g(8), region: i % 2 ? 'USA' : 'GBR', backendPersonId: g(7), backendPersonName: `Agent${i}`, notificationId: `N${i}`,
  notificattionMessage: `Message ${i}`, notificationDate: `2026-03-0${i}T14:05:00`, isDismissed: false, highlightColor: i % 4, ...over,
});
let rows: ReturnType<typeof mk>[];
let calls: { url: string; method: string }[];
beforeEach(() => {
  rows = [mk(1), mk(2), mk(3), mk(4), mk(5), mk(6)];
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET' });
    if (url.includes('Notification/grid/data')) return new Response(JSON.stringify(pagedBody(url, rows, notificationsColumns)), { status: 200 });
    if (url.includes('Notification/dismiss/')) { rows = rows.filter((r) => !url.endsWith(r.id)); return new Response('', { status: 200 }); }
    return new Response('', { status: 200 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const renderPage = (initial = { isUserLoggedIn: true, isUserAmazonConnected: true }) =>
  render(
    <MemoryRouter initialEntries={['/notifications']}>
      <SessionProvider initial={initial}>
        <UiVariantContext.Provider value="modern">
          <Routes><Route path="/" element={<div>LOGIN</div>} /><Route path="/notifications" element={<Notifications />} /></Routes>
        </UiVariantContext.Provider>
      </SessionProvider>
    </MemoryRouter>,
  );
const msgs = () => screen.queryAllByText(/^Message \d/).map((e) => e.textContent);
// the per-column filters live behind the "Filters" button of the modern grid
const filter = (caption: string, v: string) => {
  if (!screen.queryByLabelText(`Filter ${caption}`)) fireEvent.click(screen.getByRole('button', { name: /Filters/ }));
  fireEvent.change(screen.getByLabelText(`Filter ${caption}`), { target: { value: v } });
};
// the modern grid starts at 10 rows; these tests are about 5-row pages, so the page size is set to 5 as soon as the rows are there
const ready = async () => { await waitFor(() => expect(msgs().length).toBeGreaterThan(0)); fireEvent.change(screen.getByLabelText('Page size'), { target: { value: '5' } }); await waitFor(() => expect(msgs().length).toBeLessThanOrEqual(5)); };
const gridCalls = () => calls.filter((c) => c.url.includes('Notification/grid/data')).length;
const rowOf = (text: string) => screen.getByText(text).closest('tr') as HTMLTableRowElement;
/** opens the three-dots menu of the row with that text and chooses the item (a menu item, or a colour by its name) */
const act = async (text: string, what: string) => {
  await userEvent.click(within(rowOf(text)).getByRole('button', { name: 'Actions' }));
  await userEvent.click(screen.getByRole(what.startsWith('Colour') ? 'radio' : 'menuitem', { name: what }));
};

describe('Notifications', () => {
  it('loads the grid, formats the UTC time and tones the rows by highlight colour', async () => {
    renderPage();
    await ready();
    expect(calls[0]!.url).toMatch(/^\/app\/api\/Notification\/grid\/data\?page=1&pageSize=10&/);
    expect(msgs()).toEqual(['Message 1', 'Message 2', 'Message 3', 'Message 4', 'Message 5']);
    expect(screen.getByText('Showing Rows 1 to 5 of 6')).toBeInTheDocument();
    expect(screen.getByText('01-Mar-2026 02:05 PM')).toBeInTheDocument();
    const r1 = rowOf('Message 1'), r2 = rowOf('Message 2'), r3 = rowOf('Message 3'), r4 = rowOf('Message 4');
    expect(r1).toHaveClass('tone-red');
    expect(r2).toHaveClass('tone-yellow');
    expect(r3).toHaveClass('tone-green');
    expect(r4).toHaveClass('tone-black');
  });

  it('the colour in the row menu sends POST highlight/{id}/{color} and recolours the row; the answer is checked', async () => {
    renderPage();
    await ready();
    const loadsBefore = gridCalls();
    await userEvent.click(within(rowOf('Message 1')).getByRole('button', { name: 'Actions' }));
    expect(screen.getByRole('radio', { name: 'Colour: Red' })).toBeChecked();
    await userEvent.click(screen.getByRole('radio', { name: 'Colour: Green' }));
    await waitFor(() => expect(calls.some((c) => c.url === `/app/api/Notification/highlight/${g(1)}/3`)).toBe(true));
    expect(calls.find((c) => c.url.includes('highlight'))!.method).toBe('POST');
    await waitFor(() => expect(rowOf('Message 1')).toHaveClass('tone-green'));
    expect(gridCalls()).toBe(loadsBefore); // an accepted colour change does not reload (the grid is not sorted by colour)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('a refused colour change shows an error and reloads the list (the row gets its stored colour back)', async () => {
    renderPage();
    await ready();
    const base = (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).getMockImplementation()!;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => (url.includes('/highlight/') ? (calls.push({ url, method: 'POST' }), new Response('', { status: 404 })) : base(url, init))));
    const loadsBefore = gridCalls();
    await act('Message 1', 'Colour: Green');
    expect(await screen.findByRole('alert')).toHaveTextContent('Changing the colour failed: the item was not found.');
    await waitFor(() => expect(gridCalls()).toBe(loadsBefore + 1));
    await waitFor(() => expect(rowOf('Message 1')).toHaveClass('tone-red'));
  });

  it('filters and sort stay applied after Delete and after a colour change', async () => {
    renderPage();
    await ready();
    fireEvent.click(screen.getByText('Created By'));
    fireEvent.click(screen.getByText('Created By'));
    filter('Region', 'usa');
    await waitFor(() => expect(msgs()).toEqual(['Message 5', 'Message 3', 'Message 1']));
    const loadsBefore = gridCalls();
    await act('Message 3', 'Delete');
    await waitFor(() => expect(gridCalls()).toBe(loadsBefore + 1));
    await waitFor(() => expect(msgs()).toEqual(['Message 5', 'Message 1']));
    expect(screen.getByText('Showing Rows 1 to 2 of 2')).toBeInTheDocument();
    await act('Message 5', 'Colour: Yellow');
    await waitFor(() => expect(rowOf('Message 5')).toHaveClass('tone-yellow'));
    expect(msgs()).toEqual(['Message 5', 'Message 1']);
  });

  it('a failed Delete shows an error and the spinner stops', async () => {
    renderPage();
    await ready();
    const base = (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).getMockImplementation()!;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => (url.includes('/dismiss/') ? new Response('', { status: 500 }) : base(url, init))));
    await act('Message 2', 'Delete');
    expect(await screen.findByRole('alert')).toHaveTextContent('Deleting the notification failed (status 500)');
    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
  });

  it('text filters are case-insensitive contains; the Action filter matches the colour name', async () => {
    renderPage();
    await ready();
    filter('Created By', 'AGENT3');
    await waitFor(() => expect(msgs()).toEqual(['Message 3']));
    filter('Created By', '');
    filter('Concerned Id', 'n5');
    await waitFor(() => expect(msgs()).toEqual(['Message 5']));
    filter('Concerned Id', '');
    filter('Action', 'yel');
    await waitFor(() => expect(msgs()).toEqual(['Message 2', 'Message 6']));
  });

  it('UTC Time filter matches the displayed date and time, case-insensitively', async () => {
    renderPage();
    await ready();
    filter('UTC Time', 'mar');
    await waitFor(() => expect(msgs()).toHaveLength(5));
    filter('UTC Time', '04-MAR');
    await waitFor(() => expect(msgs()).toEqual(['Message 4']));
    filter('UTC Time', '02:05 pm');
    await waitFor(() => expect(screen.getByText('Showing Rows 1 to 5 of 6')).toBeInTheDocument());
    filter('UTC Time', '14:05');
    await waitFor(() => expect(msgs()).toEqual([]));
  });

  it('sorts by highlight colour and by date', async () => {
    renderPage();
    await ready();
    fireEvent.click(screen.getByText('Action'));
    await waitFor(() => expect(msgs()).toEqual(['Message 4', 'Message 1', 'Message 5', 'Message 2', 'Message 6']));
    fireEvent.click(screen.getByText('Action'));
    await waitFor(() => expect(msgs()).toEqual(['Message 3', 'Message 2', 'Message 6', 'Message 1', 'Message 5']));
    fireEvent.click(screen.getByText('UTC Time'));
    fireEvent.click(screen.getByText('UTC Time'));
    await waitFor(() => expect(msgs()).toEqual(['Message 6', 'Message 5', 'Message 4', 'Message 3', 'Message 2']));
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
