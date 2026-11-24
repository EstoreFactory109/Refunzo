/** A page whose code is still loading shows a placeholder INSIDE the already visible frame (sidebar, top bar), never a blank screen. */
import { cleanup, render, screen } from '@testing-library/react';
import { Suspense, lazy } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { AuthShell } from './AuthLayout';
import { AdminShell } from '../admin/AdminLayout';
import { SessionProvider } from '../state/session';
import { AdminSessionProvider } from '../admin/state/session';

afterEach(cleanup);
const Never = lazy(() => new Promise<{ default: () => null }>(() => undefined));

describe('shell + lazy page', () => {
  it('customer: the menu stays and the content area shows the page placeholder while the page code loads', () => {
    render(
      <MemoryRouter initialEntries={['/cases']}>
        <SessionProvider initial={{ isUserLoggedIn: true, isUserAmazonConnected: true, userName: 'Ann Lee' }}>
          <Suspense fallback={<p>OUTER</p>}><Routes><Route element={<AuthShell />}><Route path="/cases" element={<Never />} /></Route></Routes></Suspense>
        </SessionProvider>
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: 'Dashboard' })).toBeInTheDocument();
    expect(screen.getAllByText('Ann Lee').length).toBeGreaterThan(0);
    expect(screen.getByRole('status')).toHaveTextContent('Loading…');
    expect(screen.queryByText('OUTER')).not.toBeInTheDocument(); // the outer boundary is not reached: the frame never disappears
  });

  it('back office: the same', () => {
    render(
      <MemoryRouter initialEntries={['/persons']}>
        <AdminSessionProvider initial={{ isUserLoggedIn: true, userName: 'Staff One', isAdmin: true }}>
          <Suspense fallback={<p>OUTER</p>}><Routes><Route element={<AdminShell />}><Route path="/persons" element={<Never />} /></Route></Routes></Suspense>
        </AdminSessionProvider>
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: 'Persons' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Loading…');
    expect(screen.queryByText('OUTER')).not.toBeInTheDocument();
  });
});
