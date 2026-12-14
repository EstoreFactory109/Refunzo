import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { SessionProvider } from '../state/session';
import Tickets from './Tickets';
import type { TicketGridViewModel } from '../types/wire';
import { UiVariantContext } from '../ui/variant';
import { pagedBody } from '../test/serverGridMock';
import { ticketsColumns } from '../lib/gridSpecs/customer';

interface Call { method: string; url: string; body: unknown }
let calls: Call[];
let active: TicketGridViewModel[];
let archived: TicketGridViewModel[];

const t = (n: number, over: Partial<TicketGridViewModel> = {}): TicketGridViewModel => ({
  ticketId: `0000000${n}-0000-0000-0000-000000000000`, readableTicketId: 100 + n, ticketSubject: `Subject ${n}`, status: 'NEW', isArchived: false,
  highlightColor: 0, creationDate: '2026-03-0' + n + 'T10:00:00', ...over,
});

beforeEach(() => {
  calls = [];
  active = [t(1), t(2, { status: 'OPEN', highlightColor: 1 })];
  archived = [t(3, { isArchived: true })];
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = String(input).replace('/app/api/', '');
    calls.push({ method: init?.method ?? 'GET', url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url.startsWith('Ticket/my/active')) return new Response(JSON.stringify(pagedBody(url, active, ticketsColumns)));
    if (url.startsWith('Ticket/my/archived')) return new Response(JSON.stringify(pagedBody(url, archived, ticketsColumns)));
    if (url.startsWith('Ticket/make/archived/')) { archived = [...archived, { ...active[0]!, isArchived: true }]; active = active.slice(1); return new Response('true'); }
    if (url.startsWith('Ticket/make/active/')) { active = [...active, archived[0]!]; archived = []; return new Response('true'); }
    return new Response('');
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function renderPage(initial: Record<string, unknown> | undefined = { isUserLoggedIn: true, isUserAmazonConnected: true }, url = '/tickets') {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <SessionProvider initial={initial}>
        <UiVariantContext.Provider value="modern">
          <Routes>
            <Route path="/" element={<div>login page</div>} />
            <Route path="/tickets" element={<Tickets />} />
            <Route path="/edittickets/:ticketId" element={<div>edit page</div>} />
          </Routes>
        </UiVariantContext.Provider>
      </SessionProvider>
    </MemoryRouter>,
  );
}

/** opens the three-dots menu of the row (in the grid that is showing) and chooses an item / a colour */
async function act(row: HTMLElement, what: string) {
  await userEvent.click(within(row).getByRole('button', { name: 'Actions' }));
  await userEvent.click(screen.getByRole(what.startsWith('Colour') ? 'radio' : 'menuitem', { name: what }));
}
const tabArchived = () => screen.getByRole('tab', { name: /Archived/ });

describe('Tickets', () => {
  it('redirects to / when not logged in, without calling the API', async () => {
    renderPage({ isUserLoggedIn: false, isUserAmazonConnected: false });
    expect(await screen.findByText('login page')).toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  it('redirects to / when logged in but Amazon is not connected', async () => {
    renderPage({ isUserLoggedIn: true, isUserAmazonConnected: false });
    expect(await screen.findByText('login page')).toBeInTheDocument();
  });

  it('loads active and archived tickets and shows them with formatted dates and colours', async () => {
    renderPage();
    expect(await screen.findByText('Subject 1')).toBeInTheDocument();
    expect(calls.map((c) => `${c.method} ${c.url.split('?')[0]}`)).toEqual(['GET Ticket/my/active', 'GET Ticket/my/archived']); // both at once, one page each
    expect(calls[0]!.url).toMatch(/^Ticket\/my\/active\?page=1&pageSize=10&/);
    expect(screen.getByText('01-Mar-2026')).toBeInTheDocument();
    expect(screen.getByText('Subject 1').closest('tr')).toHaveClass('tone-black');
    expect(screen.getByText('Subject 2').closest('tr')).toHaveClass('tone-red');
    expect(within(screen.getByText('Subject 2').closest('tr')!).getByText('OPEN')).toBeInTheDocument(); // the status is a chip
    expect(tabArchived()).toHaveTextContent('1'); // the Archived tab counts its tickets
    expect(screen.getByRole('link', { name: 'Create New Ticket' })).toHaveAttribute('href', '/edittickets/00000000-0000-0000-0000-000000000000');
  });

  it('navigates to the ticket with View/Update', async () => {
    renderPage();
    const row = (await screen.findByText('Subject 1')).closest('tr')!;
    await act(row, 'View/Update');
    expect(await screen.findByText('edit page')).toBeInTheDocument();
  });

  it('archives a ticket: POST make/archived, then both lists are reloaded', async () => {
    renderPage();
    const row = (await screen.findByText('Subject 1')).closest('tr')!;
    await act(row, 'Archive');
    await waitFor(() => expect(calls).toHaveLength(5));
    const urls = calls.map((c) => `${c.method} ${c.url.split('?')[0]}`);
    expect(urls).toEqual([
      'GET Ticket/my/active', 'GET Ticket/my/archived',
      'POST Ticket/make/archived/00000001-0000-0000-0000-000000000000',
      'GET Ticket/my/active', 'GET Ticket/my/archived',
    ]);
    await waitFor(() => expect(screen.queryByText('Subject 1')).not.toBeInTheDocument()); // it left the Active list ...
    await userEvent.click(tabArchived());
    expect(screen.getByText('Subject 1')).toBeInTheDocument(); // ... and is in the Archived one
  });

  it('makes an archived ticket active again', async () => {
    renderPage();
    await screen.findByText('Subject 1');
    await userEvent.click(tabArchived());
    expect(tabArchived()).toHaveAttribute('aria-selected', 'true');
    const row = screen.getByText('Subject 3').closest('tr')!;
    await act(row, 'Make Active');
    await waitFor(() => expect(calls.some((c) => c.url === 'Ticket/make/active/00000003-0000-0000-0000-000000000000')).toBe(true));
    await waitFor(() => expect(screen.queryByText('Subject 3')).not.toBeInTheDocument()); // gone from Archived ...
    await userEvent.click(screen.getByRole('tab', { name: /Active/ }));
    expect(await screen.findByText('Subject 3')).toBeInTheDocument(); // ... back in Active
  });

  it('changing the colour POSTs highlight and restyles the row (accepted answer: no reload needed)', async () => {
    renderPage();
    const row = (await screen.findByText('Subject 1')).closest('tr')!;
    await act(row, 'Colour: Yellow');
    await waitFor(() => expect(calls.some((c) => c.url === 'Ticket/highlight/00000001-0000-0000-0000-000000000000/2')).toBe(true));
    expect(screen.getByText('Subject 1').closest('tr')).toHaveClass('tone-yellow');
    expect(calls.find((c) => c.url.startsWith('Ticket/highlight/'))!.method).toBe('POST');
    expect(calls.filter((c) => c.url.startsWith('Ticket/my/active'))).toHaveLength(1);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('a refused colour change shows an error and reloads the lists (the stored colour comes back)', async () => {
    const base = (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).getMockImplementation()!;
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
      if (String(input).includes('Ticket/highlight/')) { calls.push({ method: 'POST', url: String(input), body: undefined }); return new Response('', { status: 404 }); }
      return base(input, init);
    }));
    renderPage();
    const row = (await screen.findByText('Subject 1')).closest('tr')!;
    await act(row, 'Colour: Yellow');
    expect(await screen.findByRole('alert')).toHaveTextContent('Changing the colour failed: the item was not found.');
    await waitFor(() => expect(calls.filter((c) => c.url.startsWith('Ticket/my/active'))).toHaveLength(2));
    await waitFor(() => expect(screen.getByText('Subject 1').closest('tr')).toHaveClass('tone-black'));
  });

  it('a failed Archive shows an error and the spinner stops', async () => {
    const base = (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).getMockImplementation()!;
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) =>
      (String(input).includes('Ticket/make/archived/') ? new Response('', { status: 500 }) : base(input, init))));
    renderPage();
    const row = (await screen.findByText('Subject 1')).closest('tr')!;
    await act(row, 'Archive');
    expect(await screen.findByRole('alert')).toHaveTextContent('Archiving the ticket failed (status 500)');
    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
  });

  it('a failed list load shows an error instead of a spinner that never stops', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })));
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('Loading the tickets failed (status 503)');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('keeps the column filter applied after a reload (Archive)', async () => {
    active = [t(1), t(2, { status: 'OPEN', highlightColor: 1 }), t(4, { status: 'OPEN' })];
    renderPage();
    await screen.findByText('Subject 1');
    await userEvent.click(screen.getByRole('button', { name: /Filters/ }));
    await userEvent.type(screen.getByLabelText('Filter Status'), 'open');
    await waitFor(() => expect(screen.queryByText('Subject 1')).not.toBeInTheDocument()); // the server narrowed the list
    await act(screen.getByText('Subject 2').closest('tr')!, 'Archive');
    await waitFor(() => expect(calls.filter((c) => c.url.startsWith('Ticket/my/active')).at(-1)!.url).toContain('f.status=open')); // the reload asks for the page with the filter still on
    await waitFor(() => expect(calls.findIndex((c) => c.method === 'POST')).toBeGreaterThan(-1));
    // the mock archives the first active ticket (Subject 1); the filter still hides NEW tickets in the reloaded list
    expect(screen.getByText('Subject 2')).toBeInTheDocument();
    expect(screen.getByText('Subject 4')).toBeInTheDocument();
    expect(screen.queryByText('Subject 1')).not.toBeInTheDocument();
  });

  it('filters the Action column by colour name', async () => {
    renderPage();
    await screen.findByText('Subject 1');
    await userEvent.click(screen.getByRole('button', { name: /Filters/ }));
    await userEvent.type(screen.getByLabelText('Filter Action'), 'red');
    await waitFor(() => expect(screen.queryByText('Subject 1')).not.toBeInTheDocument());
    expect(screen.getByText('Subject 2')).toBeInTheDocument();
  });

  it('a list sorted or filtered by colour is asked for again after an accepted colour change (the row moves, as it always did)', async () => {
    renderPage();
    await screen.findByText('Subject 1');
    await userEvent.click(screen.getByText('Action')); // sort by colour (asc)
    await waitFor(() => expect(calls.some((c) => c.url.includes('sort=highlightColor'))).toBe(true));
    const loads = () => calls.filter((c) => c.url.startsWith('Ticket/my/active')).length;
    const before = loads();
    await act(screen.getByText('Subject 2').closest('tr')!, 'Colour: Default');
    await waitFor(() => expect(loads()).toBe(before + 1));
  });

  it('the tab counts are the whole lists: a filter on the shown list does not change them, and both are known before the Archived tab is opened', async () => {
    renderPage();
    await screen.findByText('Subject 1');
    expect(screen.getByRole('tab', { name: /Active/ })).toHaveTextContent('2');
    expect(tabArchived()).toHaveTextContent('1');
    await userEvent.click(screen.getByRole('button', { name: /Filters/ }));
    await userEvent.type(screen.getByLabelText('Filter Status'), 'open');
    await waitFor(() => expect(screen.queryByText('Subject 1')).not.toBeInTheDocument());
    expect(screen.getByRole('tab', { name: /Active/ })).toHaveTextContent('2');
  });
});

describe('Tickets: opened from the sidebar search', () => {
  it('?tab=archived opens the Archived tab', async () => {
    renderPage(undefined, '/tickets?tab=archived');
    expect(await screen.findByRole('tab', { name: /Archived/ })).toHaveAttribute('aria-selected', 'true');
  });
});
