import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AuthShell, useActiveNav } from './AuthLayout';
import { DataGrid } from './DataGrid';
import { SessionProvider } from '../state/session';

function Page() { useActiveNav('fees'); return <p>fee page</p>; }
function GridPage() { return <DataGrid columns={[{ key: 'a', caption: 'A' }]} data={[{ a: 'x' }]} rowKey={() => 'k'} />; }

const renderShell = (loggedIn = true, url = '/fees') =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <SessionProvider initial={{ isUserLoggedIn: loggedIn, isUserAmazonConnected: true, userName: 'Ann Seller', userId: 'u1' }}>
        <Routes>
          <Route path="/" element={<p>sign-in page</p>} />
          <Route element={<AuthShell />}>
            <Route path="/fees" element={<Page />} />
            <Route path="/grid" element={<GridPage />} />
            <Route path="/profile" element={<p>profile page</p>} />
            <Route path="/notifications" element={<p>notifications page</p>} />
          </Route>
        </Routes>
      </SessionProvider>
    </MemoryRouter>,
  );
const sidebar = () => screen.getByRole('complementary', { name: 'Main navigation' });

beforeEach(() => window.localStorage.clear());
afterEach(() => window.localStorage.clear());

describe('AuthShell / AuthLayout (customer frame)', () => {
  it('somebody who is not signed in is sent to the sign-in page by the frame itself', () => {
    renderShell(false);
    expect(screen.getByText('sign-in page')).toBeInTheDocument();
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
  });

  it('a signed-in user gets the sectioned menu with the page that called useActiveNav marked', () => {
    renderShell();
    const nav = within(sidebar());
    for (const t of ['Overview', 'Refunds', 'Account', 'Support']) expect(nav.getByText(t)).toBeInTheDocument();
    expect(nav.getAllByRole('link').map((a) => a.getAttribute('aria-label'))).toEqual(expect.arrayContaining(['Dashboard', 'Cases', 'All Shipments', 'Fee Protector', 'Reports', 'Integration', 'Tickets']));
    expect(nav.getByRole('link', { name: 'Fee Protector' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByText('fee page').closest('.ux-page')).toBeInTheDocument();
    expect(document.querySelector('.ux-crumb')).toHaveTextContent('Refunzo / Fee Protector');
  });

  it('the top bar has a notifications bell and a user menu (Profile, Get Help, Log out) with the name', async () => {
    renderShell();
    expect(screen.getByRole('link', { name: 'Notifications' })).toHaveAttribute('href', '/notifications');
    const btn = screen.getByRole('button', { name: 'User menu' });
    expect(btn).toHaveTextContent('Ann Seller');
    await userEvent.click(btn);
    const menu = screen.getByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: /Profile/ })).toHaveAttribute('href', '/profile');
    expect(within(menu).getByRole('menuitem', { name: /Get Help/ })).toHaveAttribute('href', '/help');
    expect(within(menu).getByRole('menuitem', { name: /Log out/ })).toHaveAttribute('href', '/logout');
  });

  it('pages without a menu item get a breadcrumb of their own (Profile, Notifications)', async () => {
    renderShell(true, '/profile');
    expect(document.querySelector('.ux-crumb')).toHaveTextContent('Refunzo / Profile');
  });

  it('the frame switches the shared grid to the modern look (search box + Filters)', () => {
    renderShell(true, '/grid');
    expect(screen.getByRole('searchbox', { name: 'Search' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Filters/ })).toBeInTheDocument();
  });

  it('collapse is remembered under the customer key (separate from the back office)', async () => {
    renderShell();
    await userEvent.click(screen.getByRole('button', { name: 'Collapse menu' }));
    expect(sidebar()).toHaveClass('is-collapsed');
    expect(window.localStorage.getItem('ux.sidebar.collapsed.customer')).toBe('1');
    expect(window.localStorage.getItem('ux.sidebar.collapsed.admin')).toBeNull();
  });
});
