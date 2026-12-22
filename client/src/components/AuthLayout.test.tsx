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

  it('a signed-in user gets the menu with the page that called useActiveNav marked and its title in the header', () => {
    renderShell();
    const nav = within(sidebar());
    for (const t of ['Overview', 'Refunds', 'Account', 'Support']) expect(nav.queryByText(t)).not.toBeInTheDocument(); // Bid-Bison: no section headings
    expect(nav.getAllByRole('link').map((a) => a.getAttribute('aria-label'))).toEqual(expect.arrayContaining(['Dashboard', 'Cases', 'All Shipments', 'Fee Protector', 'Reports', 'Integration', 'Tickets']));
    expect(nav.getByRole('link', { name: 'Fee Protector' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByText('fee page').closest('.ux-page')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Fee Protector');
  });

  it('the header has a notifications bell; the sidebar footer has the user menu (Profile, Get Help, Log out) with the name', async () => {
    renderShell();
    expect(screen.getByRole('link', { name: 'Notifications' })).toHaveAttribute('href', '/notifications');
    const btn = within(sidebar()).getByRole('button', { name: 'User menu' });
    expect(btn).toHaveTextContent('Ann Seller');
    await userEvent.click(btn);
    const menu = screen.getByRole('menu', { name: 'User menu' });
    expect(within(menu).getByRole('menuitem', { name: /Profile/ })).toHaveAttribute('href', '/profile');
    expect(within(menu).getByRole('menuitem', { name: /Get Help/ })).toHaveAttribute('href', '/help');
    expect(within(menu).getByRole('menuitem', { name: /Log out/ })).toHaveAttribute('href', '/logout');
  });

  it('header order: notifications, then the account; the account is Refunzo\'s profile without eStore Factory', () => {
    renderShell();
    const header = document.getElementById('kt_header')!;
    expect(within(header).getAllByRole('link').map((l) => l.getAttribute('aria-label'))).toEqual(['Notifications', 'Profile']);
    expect(within(header).getByRole('link', { name: 'Profile' })).toHaveAttribute('href', '/profile');
  });

  it('an eStore Factory customer: notifications, our other tools, then My account on eStore Factory\'s account page', () => {
    const esf = { accountUrl: 'https://access.example.com/account/', servicesUrl: 'https://access.example.com/service-selection/', billing: { status: 'active' as const, unpaid: [] }, loginSource: 'esf' };
    render(
      <MemoryRouter initialEntries={['/fees']}>
        <SessionProvider initial={{ isUserLoggedIn: true, isUserAmazonConnected: true, userName: 'Ann Seller', userId: 'u1', esf }}>
          <Routes><Route element={<AuthShell />}><Route path="/fees" element={<Page />} /></Route></Routes>
        </SessionProvider>
      </MemoryRouter>,
    );
    const header = document.getElementById('kt_header')!;
    const labels = [...header.querySelectorAll('a.rf-header-btn, button.rf-header-btn')].map((el) => el.getAttribute('aria-label'));
    expect(labels).toEqual(['Notifications', 'Our other tools', 'My account']);
    expect(within(header).getByRole('link', { name: 'My account' })).toHaveAttribute('href', 'https://access.example.com/account/#account');
  });

  it('pages without a menu item get a header title of their own (Profile, Notifications)', async () => {
    const { unmount } = renderShell(true, '/profile');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Profile');
    unmount();
    renderShell(true, '/notifications');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Notifications');
  });

  it('the frame switches the shared grid to the modern look (search box + Filters)', () => {
    renderShell(true, '/grid');
    expect(screen.getByRole('searchbox', { name: 'Search' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Filters/ })).toBeInTheDocument();
  });

  it('an opened ticket gets the header title "Ticket" (it has no menu item of its own)', () => {
    render(
      <MemoryRouter initialEntries={['/edittickets/t1']}>
        <SessionProvider initial={{ isUserLoggedIn: true, isUserAmazonConnected: true, userName: 'Ann Seller', userId: 'u1' }}>
          <Routes><Route element={<AuthShell />}><Route path="/edittickets/:id" element={<p>ticket page</p>} /></Route></Routes>
        </SessionProvider>
      </MemoryRouter>,
    );
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Ticket');
  });

  it('has the Bid-Bison footer with the Refunzo name', () => {
    renderShell();
    expect(screen.getByRole('contentinfo')).toHaveTextContent(/Copyright ©.*Refunzo/);
  });
});

describe('AuthLayout: sidebar search and open/close (SellerQI)', () => {
  it('has the page search under the logo', async () => {
    renderShell();
    const box = within(sidebar()).getByRole('combobox', { name: 'Search pages' });
    await userEvent.type(box, 'notifications');
    await userEvent.keyboard('{Enter}');
    expect(await screen.findByText('notifications page')).toBeInTheDocument();
  });

  it('folds to icons and opens again; the choice is remembered; links keep their names while folded', async () => {
    const first = renderShell();
    const fold = within(sidebar()).getByRole('button', { name: 'Collapse sidebar' });
    expect(fold).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(fold);
    expect(within(sidebar()).getByRole('button', { name: 'Expand sidebar' })).toHaveAttribute('aria-expanded', 'false');
    expect(sidebar().closest('.page')).toHaveClass('rf-aside-folded');
    expect(within(sidebar()).queryByRole('combobox')).not.toBeInTheDocument();
    expect(within(sidebar()).getByRole('link', { name: 'Fee Protector' })).toHaveAttribute('aria-current', 'page');
    expect(window.localStorage.getItem('refunzo_sidebar_collapsed')).toBe('1');

    first.unmount();
    renderShell();
    expect(within(sidebar()).getByRole('button', { name: 'Expand sidebar' })).toBeInTheDocument();
    // the folded search icon opens the sidebar and puts the cursor in the search box
    await userEvent.click(within(sidebar()).getByRole('button', { name: 'Search pages' }));
    expect(within(sidebar()).getByRole('combobox', { name: 'Search pages' })).toHaveFocus();
    expect(sidebar().closest('.page')).not.toHaveClass('rf-aside-folded');
  });
});
