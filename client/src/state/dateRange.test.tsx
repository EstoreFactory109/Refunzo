import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clearSharedRange, DateRangeProvider, rangeLabel, rangeParams, useDateRange, type SharedRange } from './dateRange';

let api: { range: SharedRange; setRange(r: SharedRange): void };
function Probe({ name }: { name: string }) {
  const r = useDateRange();
  if (name === 'a') api = r;
  return <span data-testid={name}>{rangeLabel(r.range)}</span>;
}
const MARCH = { start: '2026-03-01', end: '2026-03-31' };

beforeEach(() => window.sessionStorage.clear());
afterEach(cleanup);

describe('the shared period', () => {
  it('starts at All time, and a period picked on one page is the period of every page', () => {
    render(<DateRangeProvider side="app" userId="u1"><Probe name="a" /><Probe name="b" /></DateRangeProvider>);
    expect(screen.getByTestId('b')).toHaveTextContent('All time');
    act(() => api.setRange(MARCH));
    expect(screen.getByTestId('a')).toHaveTextContent('Mar 01, 2026 – Mar 31, 2026');
    expect(screen.getByTestId('b')).toHaveTextContent('Mar 01, 2026 – Mar 31, 2026');
    act(() => api.setRange(null));
    expect(screen.getByTestId('b')).toHaveTextContent('All time');
  });

  it('survives a reload for the same user; another user, or a sign-out, starts at All time', () => {
    const first = render(<DateRangeProvider side="app" userId="u1"><Probe name="a" /></DateRangeProvider>);
    act(() => api.setRange(MARCH));
    first.unmount();
    const again = render(<DateRangeProvider side="app" userId="u1"><Probe name="a" /></DateRangeProvider>);
    expect(screen.getByTestId('a')).toHaveTextContent('Mar 01, 2026');
    // the session check answers with another user
    again.rerender(<DateRangeProvider side="app" userId="u2"><Probe name="a" /></DateRangeProvider>);
    expect(screen.getByTestId('a')).toHaveTextContent('All time');
    again.unmount();
    render(<DateRangeProvider side="app" userId="u1"><Probe name="a" /></DateRangeProvider>);
    expect(screen.getByTestId('a')).toHaveTextContent('Mar 01, 2026'); // still u1's
    cleanup();
    clearSharedRange('app'); // sign-out
    render(<DateRangeProvider side="app" userId="u1"><Probe name="a" /></DateRangeProvider>);
    expect(screen.getByTestId('a')).toHaveTextContent('All time');
  });

  it('the customer app and the back office keep their own period', () => {
    render(<DateRangeProvider side="app" userId="u1"><Probe name="a" /></DateRangeProvider>);
    act(() => api.setRange(MARCH));
    cleanup();
    render(<DateRangeProvider side="admin" userId="u1"><Probe name="a" /></DateRangeProvider>);
    expect(screen.getByTestId('a')).toHaveTextContent('All time');
  });

  it('a page outside a provider has a period of its own, starting at All time; list parameters only for a period', () => {
    render(<Probe name="a" />);
    expect(screen.getByTestId('a')).toHaveTextContent('All time');
    expect(rangeParams(null)).toEqual({});
    expect(rangeParams(MARCH)).toEqual({ from: '2026-03-01', to: '2026-03-31' });
  });
});
