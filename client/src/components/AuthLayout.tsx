import { Suspense, createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { Link, Navigate, Outlet } from 'react-router-dom';
import { useSession } from '../state/session';
import { AppShell, type NavSection } from '../ui/AppShell';
import { UiVariantContext } from '../ui/variant';
import { PageSkeleton } from '../ui/skeletons';
import { appLoaders } from '../routeLoaders';
import { prefetchOne } from '../lib/prefetch';

export type NavKey = 'dashboard' | 'cases' | 'shipments' | 'fees' | 'reports' | 'settings' | 'tickets';
/** The menu in sections (the order inside the sections is the order of the original menu). */
const SECTIONS: NavSection[] = [
  { title: 'Overview', items: [{ key: 'dashboard', to: '/dashboard', icon: 'fa-digital-tachograph', label: 'Dashboard' }] },
  {
    title: 'Refunds', items: [
      { key: 'cases', to: '/cases', icon: 'fa-briefcase', label: 'Cases' },
      { key: 'shipments', to: '/shipments', icon: 'fa-shipping-fast', label: 'All Shipments' },
      { key: 'fees', to: '/fees', icon: 'fa-money-bill', label: 'Fee Protector' },
      { key: 'reports', to: '/reports', icon: 'fa-clipboard', label: 'Reports' },
    ],
  },
  { title: 'Account', items: [{ key: 'settings', to: '/settings', icon: 'fa-plug', label: 'Integration' }] },
  { title: 'Support', items: [{ key: 'tickets', to: '/tickets', icon: 'fa-paper-plane', label: 'Tickets' }] },
];

const NavCtx = createContext<(k: NavKey | null) => void>(() => undefined);

/**
 * Pages that set `Layout.XActive = "active"` call `useActiveNav('x')`. Like the original, the highlighted item PERSISTS when a page does not set one
 * (Profile, Help, EditTickets keep whatever the previous page highlighted; the first page shown starts on Dashboard).
 */
export function useActiveNav(key: NavKey | null): void {
  const set = useContext(NavCtx);
  useEffect(() => { set(key); }, [key, set]);
}

/**
 * Route element for every page that used `@layout AuthLayout`: one persistent frame around the changing page (<Outlet />). Somebody who is not signed in is sent to the
 * sign-in page by the frame itself (the pages also check, but the frame no longer shows around a page that is about to leave). It switches the shared components
 * (grid, alerts) to the modern look.
 */
export function AuthShell() {
  const { isUserLoggedIn } = useSession();
  const [active, setActive] = useState<NavKey | null>('dashboard');
  if (!isUserLoggedIn) return <Navigate to="/" replace />;
  return (
    <UiVariantContext.Provider value="modern">
      <NavCtx.Provider value={setActive}>
        <AuthLayout active={active}><Suspense fallback={<PageSkeleton />}><Outlet /></Suspense></AuthLayout>
      </NavCtx.Provider>
    </UiVariantContext.Provider>
  );
}

const crumbFor = (pathname: string): string | undefined =>
  /^\/profile(\/|$)/.test(pathname) ? 'Profile' : /^\/help(\/|$)/.test(pathname) ? 'Help' : /^\/notifications(\/|$)/.test(pathname) ? 'Notifications' : undefined;

/** AuthLayout.razor: the shared shell with the customer menu, a notifications bell and the customer user menu. `active` replaces the per-page `Layout.XActive = "active"` setters. */
export function AuthLayout({ active, children }: { active?: NavKey | null; children: ReactNode }) {
  const { userName } = useSession();
  return (
    <AppShell
      sections={SECTIONS} active={active} brandTo="/dashboard" rootLabel="Refunzo" storageKey="ux.sidebar.collapsed.customer" crumbFor={crumbFor}
      onPrefetch={(to) => prefetchOne(appLoaders, to)}
      user={{ name: userName }}
      userMenu={[{ to: '/profile', icon: 'fa-user', label: 'Profile' }, { to: '/help', icon: 'fa-question-circle', label: 'Get Help' }, { to: '/logout', icon: 'fa-sign-out-alt', label: 'Log out' }]}
      topbarExtra={<Link to="/notifications" className="btn ux-bell" aria-label="Notifications"><i className="fa fa-bell" aria-hidden="true" /></Link>}
    >
      {children}
    </AppShell>
  );
}
