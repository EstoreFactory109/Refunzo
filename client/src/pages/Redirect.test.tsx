import { screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Redirect, { REDIRECT_MISSING_VALUES } from './Redirect';
import * as helpers from './authHelpers';
import { mockFetch, renderAt } from './authTestUtils';

vi.mock('./authHelpers', async (orig) => ({ ...(await orig<typeof import('./authHelpers')>()), hardNavigate: vi.fn() }));
beforeEach(() => vi.mocked(helpers.hardNavigate).mockClear());
afterEach(() => vi.unstubAllGlobals());

describe('Redirect', () => {
  it('posts the three Amazon values and navigates to the returned url', async () => {
    const calls = mockFetch(() => ({ body: { url: 'https://amazon.example/cb?redirect_uri=x' } }));
    renderAt(<Redirect />, '/redirect?amazon_callback_uri=https%3A%2F%2Famazon.example%2Fcb&amazon_state=st&selling_partner_id=SP1');
    expect(screen.getByRole('status')).toBeInTheDocument();
    await waitFor(() => expect(helpers.hardNavigate).toHaveBeenCalledWith('https://amazon.example/cb?redirect_uri=x'));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      url: 'Authentication/redirect/request', method: 'POST',
      body: { amazonCallbackUrl: 'https://amazon.example/cb', amazonState: 'st', sellerPartnerId: 'SP1' },
    });
  });

  it('a missing query value shows a message instead of a spinner; nothing is sent', async () => {
    const calls = mockFetch(() => ({ body: { url: 'x' } }));
    renderAt(<Redirect />, '/redirect?amazon_callback_uri=a&amazon_state=b');
    expect(await screen.findByText(REDIRECT_MISSING_VALUES)).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  it('a failing request shows a message instead of a spinner', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mockFetch(() => ({ status: 500, text: '' }));
    renderAt(<Redirect />, '/redirect?amazon_callback_uri=a&amazon_state=b&selling_partner_id=c');
    expect(await screen.findByText('Something went wrong.')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(helpers.hardNavigate).not.toHaveBeenCalled();
    vi.mocked(console.error).mockRestore();
  });
});
