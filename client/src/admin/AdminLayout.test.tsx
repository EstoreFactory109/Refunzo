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
  it('groups the menu into sections, marks the open page, and shows Access Configuration only to an admin', () => {
    renderShell('/dashboard');
    const nav = within(sidebar());
    for (const t of ['Overview', 'Clients', 'Reconciliation', 'Administration']) expect(nav.getByText(t)).toBeInTheDocument();
    expect(nav.getAllByRole('link').map((a) => a.getAttribute('aria-label'))).toEqual(expect.arrayContaining(['Dashboard', 'Persons', 'Notifications', 'Customer Queries', 'Payments', 'Shipments', 'Lost Inventory', 'Fees Reconciliation', 'Access Configuration']));
    expect(nav.getByRole('link', { name: 'Dashboard' })).toHaveAttribute('aria-current', 'page');
    expect(nav.getByRole('link', { name: 'Persons' })).not.toHaveAttribute('aria-current');
  });

  it('a non-admin gets neither the Access Configuration item nor the Administration section', () => {
    renderShell('/dashboard', false);
    expect(within(sidebar()).queryByRole('link', { name: 'Access Configuration' })).not.toBeInTheDocument();
    expect(within(sidebar()).queryByText('Administration')).not.toBeInTheDocument();
  });

  it('the Collapse button shrinks the sidebar and the choice is remembered', async () => {
    const { unmount } = renderShell();
    expect(sidebar()).not.toHaveClass('is-collapsed');
    await userEvent.click(screen.getByRole('button', { name: 'Collapse menu' }));
    expect(sidebar()).toHaveClass('is-collapsed');
    expect(window.localStorage.getItem('ux.sidebar.collapsed.admin')).toBe('1');
    unmount();
    renderShell();
    expect(sidebar()).toHaveClass('is-collapsed');
    await userEvent.click(screen.getByRole('button', { name: 'Expand menu' }));
    expect(sidebar()).not.toHaveClass('is-collapsed');
    expect(window.localStorage.getItem('ux.sidebar.collapsed.admin')).toBe('0');
  });

  it('in the collapsed sidebar a hover (or keyboard focus) shows the item label in a tooltip', async () => {
    renderShell();
    await userEvent.click(screen.getByRole('button', { name: 'Collapse menu' }));
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    await userEvent.hover(within(sidebar()).getByRole('link', { name: 'Persons' }));
    expect(screen.getByRole('tooltip')).toHaveTextContent('Persons');
    await userEvent.unhover(within(sidebar()).getByRole('link', { name: 'Persons' }));
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('while expanded no tooltip is shown (the labels are visible)', async () => {
    renderShell();
    await userEvent.hover(within(sidebar()).getByRole('link', { name: 'Persons' }));
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('the small-screen drawer opens with the menu button and closes on Escape, on the overlay and when a page is chosen', async () => {
    renderShell();
    const open = () => userEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    await open();
    expect(sidebar()).toHaveClass('is-open');
    await userEvent.keyboard('{Escape}');
    expect(sidebar()).not.toHaveClass('is-open');
    await open();
    await userEvent.click(document.querySelector('.ux-overlay')!);
    expect(sidebar()).not.toHaveClass('is-open');
    await open();
    await userEvent.click(within(sidebar()).getByRole('link', { name: 'Persons' }));
    expect(await screen.findByText('persons page')).toBeInTheDocument();
    expect(sidebar()).not.toHaveClass('is-open');
  });

  it('the user menu shows name, e-mail and role, opens on click and closes on an outside click', async () => {
    renderShell();
    const btn = screen.getByRole('button', { name: 'User menu' });
    expect(btn).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(btn);
    expect(btn).toHaveAttribute('aria-expanded', 'true');
    const menu = screen.getByRole('menu');
    expect(menu).toHaveTextContent('ada@admin.test');
    expect(menu).toHaveTextContent('Admin');
    expect(within(menu).getByRole('menuitem', { name: /Profile/ })).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: /Log out/ })).toBeInTheDocument();
    await userEvent.click(screen.getByText('dashboard page'));
    expect(btn).toHaveAttribute('aria-expanded', 'false');
  });

  it('shows the page inside an animated page wrapper and the breadcrumb of the open page', () => {
    renderShell('/dashboard');
    expect(screen.getByText('dashboard page').closest('.ux-page')).toBeInTheDocument();
    expect(document.querySelector('.ux-crumb')).toHaveTextContent('Back office / Dashboard');
  });
});
