import { screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Results, { RESULTS_FAILED, RESULTS_MISSING_VALUES } from './Results';
import { mockFetch, renderAt } from './authTestUtils';

afterEach(() => vi.unstubAllGlobals());
const path = () => screen.getByTestId('path').textContent;
const URL = '/results?spapi_oauth_code=CODE&state=ST&selling_partner_id=SP1&mws_auth_token=x';

describe('Results', () => {
  it('Guid.Empty answer -> /confirmation, after posting the code', async () => {
    const calls = mockFetch(() => ({ body: '00000000-0000-0000-0000-000000000000' }));
    renderAt(<Results />, URL);
    await waitFor(() => expect(path()).toBe('/confirmation'));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ url: 'Authentication/generate/token', method: 'POST', body: { spApiAuthCode: 'CODE', state: 'ST', sellingPartnerId: 'SP1' } });
  });

  it('App Store answer -> /', async () => {
    mockFetch(() => ({ body: '997e9c25-dbc7-4b2a-8117-7c3c80d579c0' }));
    renderAt(<Results />, URL);
    await waitFor(() => expect(path()).toBe('/'));
  });

  it('any other answer shows a message instead of the spinner', async () => {
    const calls = mockFetch(() => ({ body: '11111111-2222-3333-4444-555555555555' }));
    renderAt(<Results />, URL);
    expect(await screen.findByText(RESULTS_FAILED)).toBeInTheDocument();
    expect(calls).toHaveLength(1);
    expect(path()).toBe(URL);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('an error answer shows a message (429: try again later)', async () => {
    mockFetch(() => ({ status: 429, body: { title: 'Too Many Requests' } }));
    renderAt(<Results />, URL);
    expect(await screen.findByText('Too many attempts, please try again later.')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('a blank code sends nothing and shows a message', async () => {
    const calls = mockFetch(() => ({ body: '00000000-0000-0000-0000-000000000000' }));
    renderAt(<Results />, '/results?spapi_oauth_code=%20&state=ST&selling_partner_id=SP1');
    expect(await screen.findByText(RESULTS_MISSING_VALUES)).toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  it('a missing query value shows a message instead of a spinner: nothing is sent', async () => {
    const calls = mockFetch(() => ({ body: '00000000-0000-0000-0000-000000000000' }));
    renderAt(<Results />, '/results?spapi_oauth_code=CODE&state=ST');
    expect(await screen.findByText(RESULTS_MISSING_VALUES)).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });
});
