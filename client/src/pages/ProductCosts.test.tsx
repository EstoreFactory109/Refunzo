import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ProductCosts from './ProductCosts';
import { mockFetch, renderAt } from './authTestUtils';

const rows = [
  { personTokenId: 't1', region: 'USA', sellerName: 'US', sku: 'sku-1', fnSKU: 'FN1', asin: 'A1', title: 'Blue mug', cost: 4.5, currency: 'USD', isHazmat: null },
  { personTokenId: 't1', region: 'USA', sellerName: 'US', sku: 'sku-2', fnSKU: 'FN2', asin: 'A2', title: 'Red mug', cost: null, currency: 'USD', isHazmat: true },
];
const signedIn = { isUserLoggedIn: true, isUserAmazonConnected: true };

describe('Product costs page', () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it('lists the products with their cost ("Amazon\'s estimate" when none), and saves only the costs that changed', async () => {
    const calls = mockFetch((c) => {
      if (c.url.startsWith('costs/list')) return { body: rows };
      if (c.url.includes('person/tokens')) return { body: [] };
      if (c.url === 'costs/save') return { body: { saved: (c.body as unknown[]).length } };
      return undefined;
    });
    renderAt(<ProductCosts />, '/costs', signedIn, 'modern');
    expect(await screen.findByText('Blue mug')).toBeInTheDocument();
    expect(screen.getByLabelText('Cost of sku-1')).toHaveValue(4.5);
    expect(screen.getByLabelText('Cost of sku-2')).toHaveAttribute('placeholder', "Amazon's estimate");
    expect(screen.getByText(/You have entered a cost for/)).toHaveTextContent('1 of 2 products');
    expect(screen.getByText(/has no sourcing cost/)).toHaveTextContent('1 product has no sourcing cost. Amazon pays its own estimate for it');
    fireEvent.change(screen.getByLabelText('Cost of sku-2'), { target: { value: '3.2' } });
    fireEvent.click(screen.getByRole('button', { name: /Save 1 change/ }));
    await waitFor(() => expect(calls.some((c) => c.url === 'costs/save')).toBe(true));
    expect(calls.find((c) => c.url === 'costs/save')!.body).toEqual([{ personTokenId: 't1', sku: 'sku-2', cost: 3.2 }]);
    expect(await screen.findByText(/1 product saved/)).toBeInTheDocument();
  });

  it('a Hazmat tick is saved with the product\'s cost; ticks not touched are not sent', async () => {
    const calls = mockFetch((c) => {
      if (c.url.startsWith('costs/list')) return { body: rows };
      if (c.url.includes('person/tokens')) return { body: [] };
      if (c.url === 'costs/save') return { body: { saved: (c.body as unknown[]).length } };
      return undefined;
    });
    renderAt(<ProductCosts />, '/costs', signedIn, 'modern');
    expect(await screen.findByText('Blue mug')).toBeInTheDocument();
    expect(screen.getByLabelText('sku-2 is hazmat (dangerous goods)')).toBeChecked();
    fireEvent.click(screen.getByLabelText('sku-1 is hazmat (dangerous goods)'));
    fireEvent.click(screen.getByRole('button', { name: /Save 1 change/ }));
    await waitFor(() => expect(calls.some((c) => c.url === 'costs/save')).toBe(true));
    expect(calls.find((c) => c.url === 'costs/save')!.body).toEqual([{ personTokenId: 't1', sku: 'sku-1', cost: 4.5, isHazmat: true }]);
  });

  it('a refused save shows the server\'s message and keeps what was typed', async () => {
    mockFetch((c) => {
      if (c.url.startsWith('costs/list')) return { body: rows };
      if (c.url.includes('person/tokens')) return { body: [] };
      if (c.url === 'costs/save') return { status: 400, body: { title: 'That seller account is not yours.', status: 400, errors: {} } };
      return undefined;
    });
    renderAt(<ProductCosts />, '/costs', signedIn, 'modern');
    fireEvent.change(await screen.findByLabelText('Cost of sku-1'), { target: { value: '9' } });
    fireEvent.click(screen.getByRole('button', { name: /Save 1 change/ }));
    expect(await screen.findByText(/not yours/)).toBeInTheDocument();
    expect(screen.getByLabelText('Cost of sku-1')).toHaveValue(9);
  });
});
