import { Suspense, createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { Navigate, Outlet } from 'react-router-dom';
import { useAdminSession } from './state/session';
import { AppShell, type NavSection } from '../ui/AppShell';
import { UiVariantContext } from '../ui/variant';
import { PageSkeleton } from '../ui/skeletons';
import { adminLoaders } from './routeLoaders';
import { prefetchOne } from '../lib/prefetch';

export type AdminNavKey = 'dashboard' | 'persons' | 'notification' | 'shipment' | 'lost' | 'disposed' | 'missing' | 'damaged' | 'underpaid' | 'fees' | 'queries' | 'payments' | 'access';
interface NavItem { key: AdminNavKey; to: string; icon: string; label: string; adminOnly?: boolean }
/** The menu items in the order of the original, grouped into sections (the order inside each section is the original order). */
const SECTIONS: { title: string; items: NavItem[] }[] = [
  { title: 'Overview', items: [{ key: 'dashboard', to: '/dashboard', icon: 'fa-digital-tachograph', label: 'Dashboard' }] },
  {
    title: 'Clients', items: [
      { key: 'persons', to: '/persons', icon: 'fa-users', label: 'Persons' },
      { key: 'notification', to: '/home', icon: 'fa-bell', label: 'Notifications' },
      { key: 'queries', to: '/tickets', icon: 'fa-question-circle', label: 'Customer Queries' },
      { key: 'payments', to: '/payments', icon: 'fa-money-check', label: 'Payments' },
    ],
  },
  {
    title: 'Reconciliation', items: [
      { key: 'shipment', to: '/shipments', icon: 'fa-shipping-fast', label: 'Shipments' },
      { key: 'lost', to: '/lost', icon: 'fa-ellipsis-h', label: 'Lost Inventory' },
      { key: 'disposed', to: '/disposed', icon: 'fa-recycle', label: 'Disposed Inventory' },
      { key: 'missing', to: '/missing', icon: 'fa-question', label: 'Missing Inventory' },
      { key: 'damaged', to: '/damaged', icon: 'fa-house-damage', label: 'Damaged Inventory' },
      { key: 'underpaid', to: '/underpaid', icon: 'fa-fill', label: 'Underpaid Reimbursements' },
      { key: 'fees', to: '/fees', icon: 'fa-money-bill', label: 'Fees Reconciliation' },
    ],
  },
  { title: 'Administration', items: [{ key: 'access', to: '/backendpersontokensaccess', icon: 'fa-user-lock', label: 'Access Configuration', adminOnly: true }] },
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
        <AdminLayout active={active}><Suspense fallback={<PageSkeleton />}><Outlet /></Suspense></AdminLayout>
      </NavCtx.Provider>
    </UiVariantContext.Provider>
  );
}

/** AuthLayout.razor of the back office: the shared shell with the back-office menu, user and user-menu items. */
export function AdminLayout({ active, children }: { active?: AdminNavKey | null; children: ReactNode }) {
  const { userName, userEmail, isAdmin } = useAdminSession();
  const sections: NavSection[] = SECTIONS.map((s) => ({ title: s.title, items: s.items.filter((i) => !i.adminOnly || isAdmin) }));
  return (
    <AppShell
      sections={sections} active={active} brandTo="/dashboard" rootLabel="Back office" storageKey="ux.sidebar.collapsed.admin"
      onPrefetch={(to) => prefetchOne(adminLoaders, to)}
      crumbFor={(pathname) => (/^\/profile(\/|$)/.test(pathname) ? 'Profile' : undefined)}
      user={{ name: userName, email: userEmail, role: { label: isAdmin ? 'Admin' : 'Staff', tone: isAdmin ? 'red' : 'blue' } }}
      userMenu={[{ to: '/profile', icon: 'fa-user', label: 'Profile' }, { to: '/logout', icon: 'fa-sign-out-alt', label: 'Log out' }]}
    >
      {children}
    </AppShell>
  );
}
