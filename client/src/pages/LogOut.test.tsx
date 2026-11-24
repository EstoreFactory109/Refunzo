import { screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import LogOut from './LogOut';
import { mockFetch, renderAt } from './authTestUtils';

afterEach(() => vi.unstubAllGlobals());

describe('LogOut', () => {
  it('ends the server session first, then clears the client session and goes to /', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const calls = mockFetch((c) => (c.url === 'Authentication/logout' ? { status: 204 } : undefined));
    const fetchFn = vi.mocked(fetch);
    const original = fetchFn.getMockImplementation()!;
    fetchFn.mockImplementation(async (...a) => { await gate; return original(...a); });
    renderAt(<LogOut />, '/logout', { isUserLoggedIn: true, isUserAmazonConnected: true, userName: 'Ann', userId: '11111111-2222-3333-4444-555555555555' });
    await waitFor(() => expect(fetchFn).toHaveBeenCalledTimes(1));
    // the logout call has not answered yet: the client is still logged in
    expect(JSON.parse(screen.getByTestId('session').textContent!)).toMatchObject({ l: true });
    expect(screen.getByTestId('path').textContent).toBe('/logout');
    release();
    await waitFor(() => expect(screen.getByTestId('path').textContent).toBe('/'));
    expect(calls).toEqual([{ url: 'Authentication/logout', method: 'POST', body: undefined }]);
    expect(JSON.parse(screen.getByTestId('session').textContent!)).toEqual({ l: false, a: false, n: '', i: '00000000-0000-0000-0000-000000000000' });
  });

  it('a failing logout call still logs the client out', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    renderAt(<LogOut />, '/logout', { isUserLoggedIn: true, isUserAmazonConnected: true });
    await waitFor(() => expect(screen.getByTestId('path').textContent).toBe('/'));
    expect(JSON.parse(screen.getByTestId('session').textContent!)).toMatchObject({ l: false, a: false });
    vi.mocked(console.error).mockRestore();
  });
});
