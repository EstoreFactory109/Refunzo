/** Test helpers for the sign-in family of pages (not a test file itself). */
import { render } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { vi } from 'vitest';
import { SessionProvider, useSession, type SessionState } from '../state/session';
import type { ReactElement } from 'react';
import { UiVariantContext, type UiVariant } from '../ui/variant';

export interface Call { url: string; method: string; body: unknown }
export type Handler = (call: Call) => { status?: number; body?: unknown; text?: string } | undefined;

/** Stubs global fetch: `handler` gets the path (after /app/api/) with its query, answers JSON. Unhandled calls answer 404. */
export function mockFetch(handler: Handler) {
  const calls: Call[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).replace(/^\/app\/api\//, '');
    const call: Call = { url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    const r = handler(call);
    const status = r?.status ?? (r ? 200 : 404);
    const text = r?.text ?? (r && r.body !== undefined ? JSON.stringify(r.body) : '');
    return { ok: status >= 200 && status < 300, status, text: async () => text } as unknown as Response;
  });
  vi.stubGlobal('fetch', fn);
  return calls;
}

function Probe() {
  const loc = useLocation();
  const s = useSession();
  return (
    <>
      <div data-testid="path">{loc.pathname + loc.search}</div>
      <div data-testid="session">{JSON.stringify({ l: s.isUserLoggedIn, a: s.isUserAmazonConnected, n: s.userName, i: s.userId })}</div>
    </>
  );
}

/** `variant` is the look the shared components use: pages that are redesigned are tested under 'modern' (what AuthShell provides), the rest still under 'classic'. */
export function renderAt(ui: ReactElement, url = '/', initial?: Partial<SessionState>, variant: UiVariant = 'classic') {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <SessionProvider initial={initial}>
        <UiVariantContext.Provider value={variant}>{ui}</UiVariantContext.Provider>
        <Probe />
      </SessionProvider>
    </MemoryRouter>,
  );
}
