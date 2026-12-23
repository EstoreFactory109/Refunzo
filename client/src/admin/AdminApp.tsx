import { NotFoundBlock } from '../ui/NotFoundBlock';
import { Suspense, lazy, useEffect } from 'react';
import { Route, Routes, useLocation } from 'react-router-dom';
import { BootFallback } from '../ui/BootFallback';
import { AdminShell } from './AdminLayout';
import { adminLoaders } from './routeLoaders';
import { prefetchAll } from '../lib/prefetch';
import { useAdminSession } from './state/session';
import Index from './pages/Index';


// every page except the sign-in page is its own code chunk, loaded when needed (and earlier when the start-up, a hover or an idle moment asks: lib/prefetch)
const ForgotPassword = lazy(adminLoaders['forgot-password']);
const ResetPassword = lazy(adminLoaders['reset-password']);
const LogOut = lazy(adminLoaders['logout']);
const Dashboard = lazy(adminLoaders['dashboard']);
const Notifications = lazy(adminLoaders['home']);
const Persons = lazy(adminLoaders['persons']);
const Payments = lazy(adminLoaders['payments']);
const Tickets = lazy(adminLoaders['tickets']);
const EditTickets = lazy(adminLoaders['edittickets']);
const BackendPersonTokensAccess = lazy(adminLoaders['backendpersontokensaccess']);
const Profile = lazy(adminLoaders['profile']);
const LostInventory = lazy(adminLoaders['lost']);
const DisposedInventory = lazy(adminLoaders['disposed']);
const MissingInventory = lazy(adminLoaders['missing']);
const DamagedInventory = lazy(adminLoaders['damaged']);
const UnderpaidReimbursements = lazy(adminLoaders['underpaid']);
const OtherClaims = lazy(adminLoaders['otherclaims']);
const Fees = lazy(adminLoaders['fees']);
const Shipments = lazy(adminLoaders['shipments']);

/** The `<PageTitle>` of each Blazor page: Tickets, EditTickets and LogOut say "Refund Inspector", every other page "Refund Backend". */
export const adminTitle = (pathname: string): string =>
  /^\/(tickets|edittickets|logout)(\/|$)/i.test(pathname) ? 'Refund Inspector - eStore Factory' : 'Refund Backend - eStore Factory';

function PageTitle() {
  const { pathname } = useLocation();
  useEffect(() => { document.title = adminTitle(pathname); }, [pathname]);
  return null;
}

/** Routes.razor of the back office. The public pages sit at the top; every `@layout AuthLayout` page sits inside the shell, which sends anonymous visitors to the sign-in page. */
export default function AdminApp() {
  // wait for the start-up session check (GET Authentication/session) so a refresh does not bounce a signed-in admin to the login page
  const { ready, isUserLoggedIn } = useAdminSession();
  useEffect(() => { if (ready && isUserLoggedIn) prefetchAll(adminLoaders); }, [ready, isUserLoggedIn]);
  if (!ready) return <BootFallback side="admin" />;
  return (
    <>
    <PageTitle />
    <Suspense fallback={<BootFallback side="admin" />}>
    <Routes>
      <Route path="/" element={<Index />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/reset-password/:email" element={<ResetPassword />} />
      <Route element={<AdminShell />}>
        <Route path="/dashboard" element={<Dashboard />} />
        <Route path="/home" element={<Notifications />} />
        <Route path="/persons" element={<Persons />} />
        <Route path="/shipments" element={<Shipments />} />
        <Route path="/lost" element={<LostInventory />} />
        <Route path="/disposed" element={<DisposedInventory />} />
        <Route path="/missing" element={<MissingInventory />} />
        <Route path="/damaged" element={<DamagedInventory />} />
        <Route path="/underpaid" element={<UnderpaidReimbursements />} />
        <Route path="/otherclaims" element={<OtherClaims />} />
        <Route path="/fees" element={<Fees />} />
        <Route path="/tickets" element={<Tickets />} />
        <Route path="/edittickets/:ticketId" element={<EditTickets />} />
        <Route path="/payments" element={<Payments />} />
        <Route path="/backendpersontokensaccess" element={<BackendPersonTokensAccess />} />
        <Route path="/profile" element={<Profile />} />
        <Route path="/logout" element={<LogOut />} />
      </Route>
      <Route path="*" element={<NotFoundBlock to="/dashboard" />} />
    </Routes>
    </Suspense>
    </>
  );
}
