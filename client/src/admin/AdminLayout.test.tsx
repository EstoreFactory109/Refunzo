import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AdminShell } from './AdminLayout';
import { AdminSessionProvider } from './state/session';
import { SIGNED_IN } from './testUtils';

const renderShell = (url = '/dashboard', admin = true) =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <AdminSessionProvider initial={{ ...SIGNED_IN, isAdmin: admin }}>
        <Routes>
          <Route element={<AdminShell />}>
            <Route path="/dashboard" element={<p>dashboard page</p>} />
            <Route path="/persons" element={<p>persons page</p>} />
            <Route path="/profile" element={<p>profile page</p>} />
          </Route>
        </Routes>
      </AdminSessionProvider>
    </MemoryRouter>,
  );
const sidebar = () => screen.getByRole('complementary', { name: 'Main navigation' });

beforeEach(() => window.localStorage.clear());
afterEach(() => window.localStorage.clear());

describe('AdminLayout', () => {
  it('lists the menu flat (Reconciliation as a group), marks the open page, and shows Access Configuration only to an admin', () => {
    renderShell('/dashboard');
    const nav = within(sidebar());
    expect(nav.getByText('Reconciliation')).toBeInTheDocument();
    for (const t of ['Overview', 'Clients', 'Administration']) expect(nav.queryByText(t)).not.toBeInTheDocument(); // Bid-Bison: no section headings
    expect(nav.getAllByRole('link').map((a) => a.getAttribute('aria-label'))).toEqual(expect.arrayContaining(['Dashboard', 'Persons', 'Notifications', 'Customer Queries', 'Payments', 'Shipments', 'Lost Inventory', 'Fees Reconciliation', 'Access Configuration']));
    expect(nav.getByRole('link', { name: 'Dashboard' })).toHaveAttribute('aria-current', 'page');
    expect(nav.getByRole('link', { name: 'Persons' })).not.toHaveAttribute('aria-current');
  });

  it('a non-admin does not get the Access Configuration item', () => {
    renderShell('/dashboard', false);
    expect(within(sidebar()).queryByRole('link', { name: 'Access Configuration' })).not.toBeInTheDocument();
  });

  it('a menu link opens its page', async () => {
    renderShell();
    await userEvent.click(within(sidebar()).getByRole('link', { name: 'Persons' }));
    expect(await screen.findByText('persons page')).toBeInTheDocument();
  });

  it('the user menu in the sidebar footer shows name, e-mail and role, opens on click and closes on an outside click', async () => {
    renderShell();
    const btn = within(sidebar()).getByRole('button', { name: 'User menu' });
    expect(btn).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(btn);
    expect(btn).toHaveAttribute('aria-expanded', 'true');
    const menu = screen.getByRole('menu', { name: 'User menu' });
    expect(menu).toHaveTextContent('ada@admin.test');
    expect(menu).toHaveTextContent('Admin');
    expect(within(menu).getByRole('menuitem', { name: /Profile/ })).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: /Log out/ })).toBeInTheDocument();
    await userEvent.click(screen.getByText('dashboard page'));
    expect(btn).toHaveAttribute('aria-expanded', 'false');
  });

  it('shows the page inside the animated page wrapper and its title in the header', () => {
    renderShell('/dashboard');
    expect(screen.getByText('dashboard page').closest('.ux-page')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Dashboard');
  });

  it('pages without a menu item get their own header title, and the header has a Profile button', () => {
    renderShell('/profile');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Profile');
    expect(screen.getByRole('link', { name: 'Profile' })).toHaveAttribute('href', '/profile');
  });

  it('has the Bid-Bison footer with the Refunzo name', () => {
    renderShell();
    expect(screen.getByRole('contentinfo')).toHaveTextContent(/Copyright ©.*Refunzo/);
  });
});

describe('AdminLayout: sidebar search', () => {
  it('offers Access Configuration to an admin only, as the menu does', async () => {
    renderShell('/dashboard', false);
    await userEvent.type(within(sidebar()).getByRole('combobox', { name: 'Search pages' }), 'access');
    expect(await screen.findByText('Nothing matches that. Try another word.')).toBeInTheDocument();
  });
  it('an admin finds it', async () => {
    renderShell('/dashboard', true);
    await userEvent.type(within(sidebar()).getByRole('combobox', { name: 'Search pages' }), 'access');
    expect(await screen.findByRole('option', { name: /Access Configuration/ })).toBeInTheDocument();
  });
});
