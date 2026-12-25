import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RemovalOrders, type RemovalOrderRow } from './RemovalOrders';
import { mockFetch, renderAt } from '../authTestUtils';

const T1 = '11111111-1111-1111-1111-111111111111';
const row = (over: Partial<RemovalOrderRow> = {}): RemovalOrderRow => ({
  personTokenId: T1, region: 'USA', sellerName: 'US', orderId: 'r-1', orderStatus: 'Completed', requestDate: '2026-11-10', lastUpdatedDate: '2026-11-20',
  sku: 'sku-a', fnSku: 'FN1', shipped: 4, currency: 'USD', problems: [], ...over,
});
const signedIn = { isUserLoggedIn: true, isUserAmazonConnected: true };

describe('Shipments: Removal orders tab', () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it('reports units that arrived damaged: the day received starts at the last update, the list reloads with the report', async () => {
    let reported = false;
    const calls = mockFetch((c) => {
      if (c.url.startsWith('removals/list')) return { body: [row(reported ? { problems: [{ problemType: 'damaged', units: 2, receivedDate: '2026-11-22', note: 'crushed' }] } : {})] };
      if (c.url === 'removals/save') { reported = true; return { body: { saved: true } }; }
      return undefined;
    });
    renderAt(<RemovalOrders personTokens={[]} />, '/shipments', signedIn, 'modern');
    fireEvent.click(await screen.findByRole('button', { name: 'Report a problem with r-1 FN1' }));
    expect(screen.getByLabelText('Date received')).toHaveValue('2026-11-20');
    fireEvent.change(screen.getByLabelText('Units with the problem'), { target: { value: '9' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save report' }));
    expect(await screen.findByText('Enter the units, a whole number from 1 to 4.')).toBeInTheDocument();
    expect(calls.some((c) => c.url === 'removals/save')).toBe(false);
    fireEvent.change(screen.getByLabelText('Units with the problem'), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText('Date received'), { target: { value: '2026-11-22' } });
    fireEvent.change(screen.getByLabelText('Note'), { target: { value: 'crushed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save report' }));
    await waitFor(() => expect(calls.some((c) => c.url === 'removals/save')).toBe(true));
    expect(calls.find((c) => c.url === 'removals/save')!.body).toEqual({
      personTokenId: T1, orderId: 'r-1', fnSku: 'FN1', problemType: 'damaged', units: 2, receivedDate: '2026-11-22', note: 'crushed',
    });
    expect(await screen.findByText(/the report was saved/)).toBeInTheDocument();
    expect(await screen.findByText('Arrived damaged: 2')).toBeInTheDocument();
  });

  it('a report already made fills the form and can be removed (units 0); a refusal shows the server\'s reason', async () => {
    let refuse = true;
    const calls = mockFetch((c) => {
      if (c.url.startsWith('removals/list')) return { body: [row({ problems: [{ problemType: 'damaged', units: 1, receivedDate: '2026-11-21', note: '' }] })] };
      if (c.url === 'removals/save') {
        if (refuse) { refuse = false; return { status: 400, body: { title: 'The date received cannot be in the future.', status: 400, errors: {} } }; }
        return { body: { saved: true } };
      }
      return undefined;
    });
    renderAt(<RemovalOrders personTokens={[]} />, '/shipments', signedIn, 'modern');
    fireEvent.click(await screen.findByRole('button', { name: 'Report a problem with r-1 FN1' }));
    expect(screen.getByLabelText('Units with the problem')).toHaveValue(1);
    expect(screen.getByLabelText('Date received')).toHaveValue('2026-11-21');
    fireEvent.click(screen.getByRole('button', { name: 'Save report' }));
    expect(await screen.findByText(/Saving the report failed: The date received cannot be in the future/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove report' }));
    await waitFor(() => expect(screen.getByText('The report was removed.')).toBeInTheDocument());
    expect((calls.filter((c) => c.url === 'removals/save').at(-1)!.body as { units: number }).units).toBe(0);
  });
});
