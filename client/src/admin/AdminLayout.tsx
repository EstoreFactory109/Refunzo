import { Suspense, createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { Navigate, Outlet } from 'react-router-dom';
import { useAdminSession } from './state/session';
import { AppShell, type NavSection } from '../ui/AppShell';
import { ADMIN_SEARCH } from './searchablePages';
import { UiVariantContext } from '../ui/variant';
import { RouteSpinner } from '../ui/RouteSpinner';
import { UserOutlined } from '@ant-design/icons';
import { adminLoaders } from './routeLoaders';
import { prefetchOne } from '../lib/prefetch';

export type AdminNavKey = 'dashboard' | 'persons' | 'notification' | 'shipment' | 'lost' | 'disposed' | 'missing' | 'damaged' | 'underpaid' | 'fees' | 'otherclaims' | 'queries' | 'payments' | 'access';
interface NavItem { key: AdminNavKey; to: string; icon: string; label: string; adminOnly?: boolean }
/** The menu items in the order of the original, grouped into sections (the order inside each section is the original order). */
const SECTIONS: { title: string; items: NavItem[]; group?: { icon: string } }[] = [
  { title: 'Overview', items: [{ key: 'dashboard', to: '/dashboard', icon: 'ki-element-11', label: 'Dashboard' }] },
  {
    title: 'Clients', items: [
      { key: 'persons', to: '/persons', icon: 'ki-profile-user', label: 'Persons' },
      { key: 'notification', to: '/home', icon: 'ki-notification-on', label: 'Notifications' },
      { key: 'queries', to: '/tickets', icon: 'ki-messages', label: 'Customer Queries' },
      { key: 'payments', to: '/payments', icon: 'ki-credit-cart', label: 'Payments' },
    ],
  },
  {
    // Bid-Bison groups related pages under one collapsible entry (like its Campaign Management)
    title: 'Reconciliation', group: { icon: 'ki-chart-simple-2' }, items: [
      { key: 'shipment', to: '/shipments', icon: 'ki-delivery', label: 'Shipments' },
      { key: 'lost', to: '/lost', icon: 'ki-question', label: 'Lost Inventory' },
      { key: 'disposed', to: '/disposed', icon: 'ki-trash-square', label: 'Disposed Inventory' },
      { key: 'missing', to: '/missing', icon: 'ki-question-2', label: 'Missing Inventory' },
      { key: 'damaged', to: '/damaged', icon: 'ki-cross-square', label: 'Damaged Inventory' },
      { key: 'underpaid', to: '/underpaid', icon: 'ki-wallet', label: 'Underpaid Reimbursements' },
      { key: 'fees', to: '/fees', icon: 'ki-bill', label: 'Fees Reconciliation' },
      { key: 'otherclaims', to: '/otherclaims', icon: 'ki-arrow-circle-left', label: 'Returns, Removals & Storage' },
    ],
  },
  { title: 'Administration', items: [{ key: 'access', to: '/backendpersontokensaccess', icon: 'ki-lock-2', label: 'Access Configuration', adminOnly: true }] },
];
const ALL_ITEMS = SECTIONS.flatMap((s) => s.items);

const NavCtx = createContext<(k: AdminNavKey | null) => void>(() => undefined);

/** Pages that set `Layout.XActive = "active"` call `useAdminNav('x')`. */
export function useAdminNav(key: AdminNavKey | null): void {
  const set = useContext(NavCtx);
  useEffect(() => { set(key); }, [key, set]);
}

/**
 * Route element for every page that used `@layout AuthLayout`. The Blazor layout showed <LogOff/> when nobody was signed in; here the shell sends an
 * anonymous visitor to the sign-in page, so no gated page loads (or requests) anything before the check. It also switches the shared components
 * (grid, alerts) to their modern look.
 */
export function AdminShell() {
  const { isUserLoggedIn } = useAdminSession();
  const [active, setActive] = useState<AdminNavKey | null>('dashboard');
  if (!isUserLoggedIn) return <Navigate to="/" replace />;
  return (
    <UiVariantContext.Provider value="modern">
      <NavCtx.Provider value={setActive}>
        <AdminLayout active={active}><Suspense fallback={<RouteSpinner />}><Outlet /></Suspense></AdminLayout>
      </NavCtx.Provider>
    </UiVariantContext.Provider>
  );
}

/** AuthLayout.razor of the back office: the shared shell with the back-office menu, user and user-menu items. */
export function AdminLayout({ active, children }: { active?: AdminNavKey | null; children: ReactNode }) {
  const { userName, userEmail, isAdmin } = useAdminSession();
  const sections: NavSection[] = SECTIONS.map((s) => ({ title: s.title, group: s.group, items: s.items.filter((i) => !i.adminOnly || isAdmin) }));
  return (
    <AppShell
      sections={sections} active={active} brandTo="/dashboard"
      searchEntries={ADMIN_SEARCH.filter((e) => !e.adminOnly || isAdmin)}
      onPrefetch={(to) => prefetchOne(adminLoaders, to)}
      titleFor={(pathname) => (/^\/profile(\/|$)/.test(pathname) ? 'Profile' : /^\/edittickets(\/|$)/i.test(pathname) ? 'Ticket' : undefined)}
      user={{ name: userName, email: userEmail, role: { label: isAdmin ? 'Admin' : 'Staff', tone: isAdmin ? 'red' : 'blue' } }}
      userMenu={[{ to: '/profile', icon: 'ki-profile-circle', label: 'Profile' }, { to: '/logout', icon: 'ki-exit-right', label: 'Log out' }]}
      headerActions={[{ to: '/profile', label: 'Profile', icon: <UserOutlined style={{ fontSize: 16 }} /> }]}
    >
      {children}
    </AppShell>
  );
}
