/** Test helpers for the admin pages (not a test file itself). */
import { render } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { vi } from 'vitest';
import type { ReactElement } from 'react';
import { AdminSessionProvider, useAdminSession, type AdminSessionState } from './state/session';
import { pagedBody } from '../test/serverGridMock';
import { adminNotificationsColumns, adminTicketsActiveColumns, adminTicketsArchivedColumns, paymentsColumns, personsColumns, reconciliationColumns } from '../lib/gridSpecs/admin';

export interface Call { url: string; method: string; body: unknown }
export type Handler = (call: Call) => { status?: number; body?: unknown; text?: string } | undefined;

/** The paged lists by path (lower case): the columns the server pages them with (the client's own definitions, the oracle the real server is held to). */
const PAGED_COLUMNS: Record<string, unknown[]> = {
  'person/persons': personsColumns, 'person/credit/cards': paymentsColumns, 'backendnotification/grid/data': adminNotificationsColumns,
  'ticket/my/active': adminTicketsActiveColumns, 'ticket/my/archived': adminTicketsArchivedColumns,
  'lostinventory/grid/view/model': reconciliationColumns.lost!, 'disposedinventory/grid/view/model': reconciliationColumns.disposed!, 'missinginventory/grid/view/model': reconciliationColumns.missing!,
  'damagedinventory/grid/view/model': reconciliationColumns.damaged!, 'underpaid/grid/view/model': reconciliationColumns.underpaid!, 'fees/grid/view/model': reconciliationColumns.fees!,
  'shipment/grid/view/model': reconciliationColumns.shipments!, 'otherclaims/grid/view/model': reconciliationColumns.otherclaims!,
};
const guidEq = (a: unknown, b: unknown) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();
const ZERO = '00000000-0000-0000-0000-000000000000';
/** OnReadData of ReconciliationPage: client + merchant, else client, else everybody (a merchant alone is ignored) */
const byClientMerchant = (rows: Record<string, unknown>[], p: URLSearchParams) => {
  const c = p.get('personId'), m = p.get('personTokenId');
  const hasC = c !== null && !guidEq(c, ZERO), hasM = m !== null && !guidEq(m, ZERO);
  if (hasC && hasM) return rows.filter((r) => guidEq(r['personId'], c) && guidEq(r['personTokenId'], m));
  if (hasC) return rows.filter((r) => guidEq(r['personId'], c));
  return rows;
};

/**
 * Stubs global fetch: `handler` gets the path (after /admin/api/) with its query and answers JSON. Unhandled calls answer 404.
 * A PAGED list request (`?page=`) is handed to the handler as the plain path - the handler answers the whole list, as the server's list would be - and the answer is cut to the
 * requested page with the client's own grid logic (what the real server is held to), so a test states the data once and the page only sees what the server would send.
 */
export function mockFetch(handler: Handler) {
  const calls: Call[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).replace(/^\/admin\/api\//, '');
    const call: Call = { url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    const q = url.indexOf('?');
    const base = q < 0 ? url : url.slice(0, q);
    const columns = call.method === 'GET' && q >= 0 && url.slice(q).includes('page=') ? PAGED_COLUMNS[base.toLowerCase()] : undefined;
    let r = handler(columns ? { ...call, url: base } : call);
    if (columns && r && Array.isArray(r.body)) {
      r = { ...r, body: pagedBody(url, r.body as Record<string, unknown>[], columns as never, { prefilter: base.toLowerCase().includes('grid/view/model') ? (byClientMerchant as never) : undefined }) };
    }
    const status = r?.status ?? (r ? 200 : 404);
    const text = r?.text ?? (r && r.body !== undefined ? JSON.stringify(r.body) : '');
    return { ok: status >= 200 && status < 300, status, text: async () => text } as unknown as Response;
  });
  vi.stubGlobal('fetch', fn);
  return calls;
}

function Probe() {
  const loc = useLocation();
  const s = useAdminSession();
  return (
    <>
      <div data-testid="path">{loc.pathname + loc.search}</div>
      <div data-testid="session">{JSON.stringify({ l: s.isUserLoggedIn, id: s.userId, n: s.userName, e: s.userEmail, a: s.isAdmin, c: s.selectedClientId, m: s.selectedMerchantId })}</div>
    </>
  );
}

export const SIGNED_IN: Partial<AdminSessionState> = { isUserLoggedIn: true, userId: '11111111-1111-4111-8111-111111111111', userName: 'Ada Admin', userEmail: 'ada@admin.test', isAdmin: true };

/** Renders `ui` at `url` (the route `path` is where `ui` sits; default: everywhere) with an admin session provider and a path / session probe. */
export function renderAt(ui: ReactElement, url = '/', initial?: Partial<AdminSessionState>, path = '*') {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <AdminSessionProvider initial={initial}>
        <Routes><Route path={path} element={ui} /></Routes>
        <Probe />
      </AdminSessionProvider>
    </MemoryRouter>,
  );
}

export { pickValue, comboValue, openActions, chooseAction, pickColour, colourOn } from '../test/uiHelpers';
