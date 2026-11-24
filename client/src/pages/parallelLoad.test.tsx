/**
 * Pages must ask for everything they need at the same moment: with every request left hanging, all of a page's requests are already on the wire.
 * (Before, tokens -> grid / cards -> data / regions -> check ran one after the other.)
 */
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentType } from 'react';
import { SessionProvider } from '../state/session';
import { UiVariantContext } from '../ui/variant';
import Cases from './Cases';
import Shipments from './Shipments';
import FeeProtector from './FeeProtector';
import Tickets from './Tickets';
import Home from './Home';

vi.mock('chart.js', () => ({ Chart: class { static register = vi.fn(); data = {}; update = vi.fn(); destroy = vi.fn(); }, registerables: [] }));
import Dashboard from './Dashboard';

let urls: string[];
beforeEach(() => { urls = []; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const path = (u: string) => u.replace('/app/api/', '').split('?')[0]!; // the query string (the page being asked for) is not what these tests are about
const hang = () => vi.stubGlobal('fetch', vi.fn((u: string) => { urls.push(path(u)); return new Promise<Response>(() => undefined); }));
const show = (Page: ComponentType) => render(
  <MemoryRouter><SessionProvider initial={{ isUserLoggedIn: true, isUserAmazonConnected: true }}><UiVariantContext.Provider value="modern"><Page /></UiVariantContext.Provider></SessionProvider></MemoryRouter>,
);

describe('pages start all their requests together', () => {
  it.each([
    ['Cases', Cases, ['Authentication/person/tokens', 'Reports/grid/cases']],
    ['Shipments', Shipments, ['Authentication/person/tokens', 'shipment/load/grid']],
    ['FeeProtector', FeeProtector, ['Authentication/person/tokens', 'fee/fees/grid']],
    ['Tickets', Tickets, ['Ticket/my/active', 'Ticket/my/archived']],
    ['Home', Home, ['Authentication/regions/all', 'Authentication/login/is/complete']],
    ['Dashboard', Dashboard, ['Authentication/person/tokens', 'Settings/person/cards', 'Dashboard/data']],
  ] as [string, ComponentType, string[]][])('%s', async (_name, Page, expected) => {
    hang();
    show(Page);
    await waitFor(() => expect(urls).toEqual(expected)); // none of them has answered, yet all were asked, in this order
  });

  it('a data page shows placeholders while the answers are on their way, announces loading, and has its frame (title, toolbar) already', async () => {
    hang();
    const { container } = show(Cases);
    expect(screen.getByRole('heading', { name: 'Cases' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Seller account' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Loading…');
    expect(container.querySelectorAll('tr.ui-skel-row').length).toBeGreaterThan(0);
    expect(screen.queryByText('No records to display')).not.toBeInTheDocument();
  });

  it('the dashboard shows placeholders for the four figures (not zeros) until the data is in', async () => {
    hang();
    const { container } = show(Dashboard);
    expect(container.querySelectorAll('.ui-stat .ui-skel').length).toBe(4);
    expect(container.querySelector('.ui-chart-over')).not.toBeNull();
  });
});

describe('one request failing does not hold the other back', () => {
  const answer = (failing: string) => vi.stubGlobal('fetch', vi.fn(async (u: string) => {
    const p = path(u);
    urls.push(p);
    if (p === failing) return new Response('', { status: 500 });
    if (p === 'Reports/grid/cases') return new Response(JSON.stringify({ rows: [{ id: 'c1', personTokenId: 't1', region: 'USA', caseId: '77', caseType: 1, caseSource: 'Lost', caseStatus: 'Open', lastUpdated: null, discrepancy: 1, expected: 1, reimbursed: 0, caseUrlDomain: 'https://x' }], total: 1, unfiltered: 1, page: 1, pageSize: 10 }));
    if (p === 'Authentication/person/tokens') return new Response(JSON.stringify([{ id: 't1', region: 'USA', sellerPartnerId: 'S1', sellerName: 'Shop', isInError: false }]));
    return new Response('[]');
  }));

  it('Cases: the seller list failing still shows the rows, with the message', async () => {
    answer('Authentication/person/tokens');
    show(Cases);
    expect(await screen.findByRole('alert')).toHaveTextContent('Loading the cases failed (status 500)');
    expect(await screen.findByText('77')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('Cases: the rows failing still fills the seller list, with the message', async () => {
    answer('Reports/grid/cases');
    show(Cases);
    expect(await screen.findByRole('alert')).toHaveTextContent('Loading the cases failed (status 500)');
    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
    expect(screen.getByRole('combobox', { name: 'Seller account' })).toBeEnabled();
  });
});
