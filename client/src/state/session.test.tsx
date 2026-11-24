import { act, render, screen } from '@testing-library/react';
import { api } from '../api/client';
import { SessionProvider, useSession } from './session';

function Probe() {
  const s = useSession();
  return <span>{s.isUserLoggedIn ? 'in' : 'out'}</span>;
}

it('a 401 from the server logs the client session out', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 401 })));
  render(<SessionProvider initial={{ isUserLoggedIn: true }}><Probe /></SessionProvider>);
  expect(screen.getByText('in')).toBeInTheDocument();
  await act(async () => { await api.send('GET', 'Ticket/my/active'); });
  expect(screen.getByText('out')).toBeInTheDocument();
  vi.unstubAllGlobals();
});
