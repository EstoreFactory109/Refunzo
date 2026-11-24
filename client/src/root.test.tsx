import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Root, isAdminPath } from './root';

afterEach(() => { vi.unstubAllGlobals(); window.history.pushState({}, '', '/'); });

/** fetch stub: no session on either side (401). Records which API base was used. */
function noSession() {
  const urls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (u: RequestInfo | URL) => { urls.push(String(u)); return { ok: false, status: 401, text: async () => '' } as unknown as Response; }));
  return urls;
}

describe('one app, two doors', () => {
  it('isAdminPath: /admin and below only', () => {
    for (const p of ['/admin', '/admin/', '/admin/dashboard', '/ADMIN/home']) expect(isAdminPath(p)).toBe(true);
    for (const p of ['/app', '/app/admin', '/administrator', '/']) expect(isAdminPath(p)).toBe(false);
  });

  it('/admin/... mounts the back office: admin session check, the "Back office" sign-in page', async () => {
    const urls = noSession();
    window.history.pushState({}, '', '/admin/dashboard');
    render(<Root pathname="/admin/dashboard" />);
    expect(await screen.findByText('Back office')).toBeInTheDocument();
    expect(urls[0]).toBe('/admin/api/Authentication/session');
    expect(window.location.pathname).toBe('/admin');
  });

  it('/app/... mounts the customer app with its own session check', async () => {
    const urls = noSession();
    window.history.pushState({}, '', '/app/');
    render(<Root pathname="/app/" />);
    await screen.findAllByText(/sign in/i);
    expect(urls[0]).toBe('/app/api/Authentication/session');
    expect(screen.queryByText('Back office')).not.toBeInTheDocument();
  });
});
