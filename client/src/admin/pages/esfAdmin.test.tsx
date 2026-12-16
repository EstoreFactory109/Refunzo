import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Index from './Index';
import { mockFetch, renderAt } from '../testUtils';
import { navigateExternal } from '../../lib/externalNav';

vi.mock('../../lib/externalNav', () => ({ navigateExternal: vi.fn() }));
afterEach(() => { vi.unstubAllGlobals(); vi.mocked(navigateExternal).mockClear(); });

const ID = '11111111-1111-4111-8111-111111111111';
const path = () => screen.getByTestId('path').textContent;
const session = () => JSON.parse(screen.getByTestId('session').textContent!);
/** Records whether the password form was ever drawn, even for one render. */
const watchForForm = () => {
  let seen = false;
  const has = (n: Node) => n instanceof Element && (n.matches('input[type=password]') || !!n.querySelector('input[type=password]'));
  const obs = new MutationObserver((rs) => { for (const r of rs) for (const n of Array.from(r.addedNodes)) if (has(n)) seen = true; });
  obs.observe(document.body, { childList: true, subtree: true });
  return () => { if (document.querySelector('input[type=password]')) seen = true; obs.disconnect(); return seen; };
};

describe('Back office: sign in with eStore Factory', () => {
  it('?esf=1 signs the eStore Factory admin in without the password form', async () => {
    const calls = mockFetch((c) => (c.url === 'esf/session' ? { body: { personId: ID, name: 'Ada', email: 'ada@admin.test', isAdmin: true } } : undefined));
    const sawForm = watchForForm();
    renderAt(<Index />, '/?esf=1');
    await waitFor(() => expect(path()).toBe('/dashboard'));
    expect(sawForm()).toBe(false);
    expect(calls).toEqual([{ url: 'esf/session', method: 'POST', body: undefined }]);
    expect(session()).toMatchObject({ l: true, id: ID, n: 'Ada', e: 'ada@admin.test', a: true });
  });

  it('not signed in on eStore Factory: goes to its sign-in page', async () => {
    mockFetch((c) => (c.url === 'esf/session' ? { status: 401, body: { code: 'ESF_NO_SESSION', message: 'no', signInUrl: 'https://app.esf.test/sign-in/' } } : undefined));
    const sawForm = watchForForm();
    renderAt(<Index />, '/?esf=1');
    await waitFor(() => expect(navigateExternal).toHaveBeenCalledWith('https://app.esf.test/sign-in/'));
    expect(sawForm()).toBe(false);
  });

  it('refused: says why, and the button tries again; the password form stays', async () => {
    const calls = mockFetch((c) => (c.url === 'esf/session' ? { status: 403, body: { code: 'ESF_NOT_ADMIN', message: 'This eStore Factory account is not an admin.' } } : undefined));
    renderAt(<Index />, '/?esf=1');
    expect(await screen.findByText('This eStore Factory account is not an admin.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Continue with eStore Factory' }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(path()).toBe('/?esf=1');
  });

  it('without ?esf=1 it still asks eStore Factory first (no password form on the way)', async () => {
    const sawForm = watchForForm();
    mockFetch((c) => (c.url === 'esf/session' ? { status: 401, body: { code: 'ESF_NO_SESSION', message: 'no', signInUrl: 'https://app.esf.test/sign-in/' } } : undefined));
    renderAt(<Index />, '/');
    await waitFor(() => expect(navigateExternal).toHaveBeenCalledWith('https://app.esf.test/sign-in/'));
    expect(sawForm()).toBe(false);
  });

  it('eStore Factory sign-in switched off: the password form, with no message', async () => {
    mockFetch((c) => (c.url === 'esf/session' ? { status: 404, body: { code: 'ESF_DISABLED', message: 'off' } } : undefined));
    renderAt(<Index />, '/');
    expect(await screen.findByRole('button', { name: /sign in/i })).toBeInTheDocument();
    expect(screen.queryByText('off')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Continue with eStore Factory' })).not.toBeInTheDocument();
  });

  it('?direct=1 keeps the password form and asks nothing', async () => {
    const calls = mockFetch(() => undefined);
    renderAt(<Index />, '/?direct=1');
    expect(await screen.findByRole('button', { name: /sign in/i })).toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });
});
