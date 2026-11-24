import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { SessionProvider, useSession } from './state/session';

afterEach(() => vi.unstubAllGlobals());

function Probe() {
  const loc = useLocation();
  const s = useSession();
  return (
    <>
      <div data-testid="path">{loc.pathname}</div>
      <div data-testid="session">{JSON.stringify({ l: s.isUserLoggedIn, a: s.isUserAmazonConnected, n: s.userName, i: s.userId, r: s.ready })}</div>
    </>
  );
}

const PID = '11111111-2222-3333-4444-555555555555';

function stubSession(answer: () => Promise<Response>) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input).replace(/^\/app\/api\//, '');
    calls.push(url);
    if (url === 'Authentication/session') return answer();
    return new Response('');
  }));
  return calls;
}

const renderApp = (url: string) =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <SessionProvider restore>
        <App />
        <Probe />
      </SessionProvider>
    </MemoryRouter>,
  );

describe('session restore on app start (survives a browser refresh)', () => {
  it('shows only a spinner until the session check answers, then the gated page (no bounce to the login page)', async () => {
    let answer!: (r: Response) => void;
    const calls = stubSession(() => new Promise<Response>((r) => { answer = r; }));
    renderApp('/help');
    expect(screen.getByRole('status')).toBeInTheDocument();
    expect(screen.queryByText('Self support videos')).not.toBeInTheDocument();
    expect(screen.getByTestId('path').textContent).toBe('/help');
    await waitFor(() => expect(calls).toEqual(['Authentication/session']));
    answer(new Response(JSON.stringify({ personId: PID, name: 'Ann', email: 'a@b.com', tokenCount: 2 })));
    expect(await screen.findByRole('heading', { name: 'Self support videos' })).toBeInTheDocument();
    expect(screen.getByTestId('path').textContent).toBe('/help');
    expect(JSON.parse(screen.getByTestId('session').textContent!)).toEqual({ l: true, a: true, n: 'Ann', i: PID, r: true });
  });

  it('tokenCount 0: logged in but not Amazon-connected', async () => {
    stubSession(async () => new Response(JSON.stringify({ personId: PID, name: 'Ann', email: 'a@b.com', tokenCount: 0 })));
    renderApp('/help');
    expect(await screen.findByRole('heading', { name: 'Self support videos' })).toBeInTheDocument();
    expect(JSON.parse(screen.getByTestId('session').textContent!)).toMatchObject({ l: true, a: false, n: 'Ann', i: PID });
  });

  it('401 (no server session): logged out, gated pages go to the login page', async () => {
    stubSession(async () => new Response('', { status: 401 }));
    renderApp('/help');
    await waitFor(() => expect(screen.getByTestId('path').textContent).toBe('/'));
    expect(JSON.parse(screen.getByTestId('session').textContent!)).toMatchObject({ l: false, a: false, r: true });
  });

  it('a network failure also ends the wait (logged out)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    stubSession(async () => { throw new TypeError('Failed to fetch'); });
    renderApp('/help');
    await waitFor(() => expect(screen.getByTestId('path').textContent).toBe('/'));
    expect(JSON.parse(screen.getByTestId('session').textContent!)).toMatchObject({ l: false, r: true });
    vi.mocked(console.error).mockRestore();
  });

  it('without restore (tests, embedded use) nothing is requested and the session is ready at once', () => {
    const calls = stubSession(async () => new Response('', { status: 401 }));
    render(<MemoryRouter><SessionProvider initial={{ isUserLoggedIn: true }}><Probe /></SessionProvider></MemoryRouter>);
    expect(JSON.parse(screen.getByTestId('session').textContent!)).toMatchObject({ l: true, r: true });
    expect(calls).toHaveLength(0);
  });
});
