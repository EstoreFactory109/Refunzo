import { Suspense, createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { OtherAppsMenu } from './OtherAppsMenu';
import { Navigate, Outlet } from 'react-router-dom';
import { BellOutlined, UserOutlined } from '@ant-design/icons';
import { useSession } from '../state/session';
import { AppShell, type NavSection } from '../ui/AppShell';
import { CUSTOMER_SEARCH } from '../searchablePages';
import { UiVariantContext } from '../ui/variant';
import { RouteSpinner } from '../ui/RouteSpinner';
import { appLoaders } from '../routeLoaders';
import { prefetchOne } from '../lib/prefetch';

export type NavKey = 'dashboard' | 'cases' | 'shipments' | 'fees' | 'costs' | 'reports' | 'settings' | 'tickets';
/** The menu, in the order of the original (Bid-Bison style: one flat list, Keenicons). */
const SECTIONS: NavSection[] = [
  { title: 'Overview', items: [{ key: 'dashboard', to: '/dashboard', icon: 'ki-element-11', label: 'Dashboard' }] },
  {
    title: 'Refunds', items: [
      { key: 'cases', to: '/cases', icon: 'ki-briefcase', label: 'Cases' },
      { key: 'shipments', to: '/shipments', icon: 'ki-delivery', label: 'All Shipments' },
      { key: 'fees', to: '/fees', icon: 'ki-shield-tick', label: 'Fee Protector' },
      { key: 'costs', to: '/costs', icon: 'ki-price-tag', label: 'Product Costs' },
      { key: 'reports', to: '/reports', icon: 'ki-document', label: 'Reports' },
    ],
  },
  { title: 'Account', items: [{ key: 'settings', to: '/settings', icon: 'ki-technology-4', label: 'Integration' }] },
  { title: 'Support', items: [{ key: 'tickets', to: '/tickets', icon: 'ki-messages', label: 'Tickets' }] },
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
        <AuthLayout active={active}><Suspense fallback={<RouteSpinner />}><Outlet /></Suspense></AuthLayout>
      </NavCtx.Provider>
    </UiVariantContext.Provider>
  );
}

const titleFor = (pathname: string): string | undefined =>
  /^\/edittickets(\/|$)/i.test(pathname) ? 'Ticket' : /^\/profile(\/|$)/.test(pathname) ? 'Profile' : /^\/help(\/|$)/.test(pathname) ? 'Help' : /^\/notifications(\/|$)/.test(pathname) ? 'Notifications' : undefined;

/** AuthLayout.razor: the shared shell with the customer menu, the header's notifications and profile buttons, and the customer user menu. `active` replaces the per-page `Layout.XActive = "active"` setters. */
export function AuthLayout({ active, children }: { active?: NavKey | null; children: ReactNode }) {
  const { userName, esf } = useSession();
  // An eStore Factory customer's profile is its account page (as in SellerQI and Bid Bison); Refunzo's own /profile stays for the others.
  const accountHref = esf?.accountUrl ? `${esf.accountUrl.replace(/#.*$/, '')}#account` : undefined;
  return (
    <AppShell
      sections={SECTIONS} searchEntries={CUSTOMER_SEARCH} active={active} brandTo="/dashboard" titleFor={titleFor} supportTo="/tickets"
      onPrefetch={(to) => prefetchOne(appLoaders, to)}
      user={{ name: userName }}
      userMenu={[{ to: '/profile', icon: 'ki-profile-circle', label: 'Profile' }, { to: '/help', icon: 'ki-question-2', label: 'Get Help' }, { to: '/logout', icon: 'ki-exit-right', label: 'Log out' }]}
      headerActions={[
        { to: '/notifications', label: 'Notifications', icon: <BellOutlined style={{ fontSize: 16 }} /> },
        { to: '/profile', label: accountHref ? 'My account' : 'Profile', icon: <UserOutlined style={{ fontSize: 16 }} />, href: accountHref },
      ]}
      // Notifications, our other tools, then the account: the order of SellerQI's and Bid Bison's bars.
      headerExtra={<OtherAppsMenu />}
      headerExtraAt={1}
    >
      {children}
    </AppShell>
  );
}
