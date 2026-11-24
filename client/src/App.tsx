import { Suspense, lazy, useEffect } from 'react';
import { Link, Route, Routes } from 'react-router-dom';
import { appLoaders } from './routeLoaders';
import { prefetchAll } from './lib/prefetch';
import { AuthShell } from './components/AuthLayout';
import { BootFallback } from './ui/BootFallback';
import { StatusCard } from './ui/StatusCard';
import { useSession } from './state/session';
import Index from './pages/Index';


// every page except the sign-in page is its own code chunk, loaded when needed (and earlier when the start-up, a hover or an idle moment asks: lib/prefetch)
const Home = lazy(appLoaders['home']);
const Redirect = lazy(appLoaders['redirect']);
const Results = lazy(appLoaders['results']);
const Confirmation = lazy(appLoaders['confirmation']);
const PaymentConfirm = lazy(appLoaders['paymentconfirm']);
const ForgotPassword = lazy(appLoaders['forgot-password']);
const ResetPassword = lazy(appLoaders['reset-password']);
const Dashboard = lazy(appLoaders['dashboard']);
const Cases = lazy(appLoaders['cases']);
const Shipments = lazy(appLoaders['shipments']);
const FeeProtector = lazy(appLoaders['fees']);
const Reports = lazy(appLoaders['reports']);
const Settings = lazy(appLoaders['settings']);
const Tickets = lazy(appLoaders['tickets']);
const EditTickets = lazy(appLoaders['edittickets']);
const Notifications = lazy(appLoaders['notifications']);
const Password = lazy(appLoaders['profile']);
const Help = lazy(appLoaders['help']);
const LogOut = lazy(appLoaders['logout']);

/** The page for an address that does not exist. */
function NotFound() {
  return (
    <StatusCard tone="info" title="Page not found" actions={<Link to="/" className="btn btn-primary">Go to the start page</Link>}>
      <p role="alert">Sorry, there's nothing at this address.</p>
    </StatusCard>
  );
}

/** Routes.razor. Pages without a layout in the original sit at the top; every `@layout AuthLayout` page sits inside the shared shell. */
export default function App() {
  // wait for the start-up session check (GET Authentication/session) so gated pages do not bounce to the login page meanwhile
  const { ready, isUserLoggedIn } = useSession();
  // a signed-in user's pages are fetched in the background, so a click in the menu finds its code already there
  useEffect(() => { if (ready && isUserLoggedIn) prefetchAll(appLoaders); }, [ready, isUserLoggedIn]);
  if (!ready) return <BootFallback side="app" />;
  return (
    <Suspense fallback={<BootFallback side="app" />}>
    <Routes>
      <Route path="/" element={<Index />} />
      <Route path="/home" element={<Home />} />
      <Route path="/redirect" element={<Redirect />} />
      <Route path="/results" element={<Results />} />
      <Route path="/confirmation" element={<Confirmation />} />
      <Route path="/paymentconfirm" element={<PaymentConfirm />} />
      <Route path="/logout" element={<LogOut />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/reset-password/:email" element={<ResetPassword />} />
      <Route element={<AuthShell />}>
        <Route path="/dashboard" element={<Dashboard />} />
        <Route path="/cases" element={<Cases />} />
        <Route path="/shipments" element={<Shipments />} />
        <Route path="/fees" element={<FeeProtector />} />
        <Route path="/reports" element={<Reports />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="/tickets" element={<Tickets />} />
        <Route path="/edittickets/:ticketId" element={<EditTickets />} />
        <Route path="/notifications" element={<Notifications />} />
        <Route path="/profile" element={<Password />} />
        <Route path="/help" element={<Help />} />
      </Route>
      <Route path="*" element={<NotFound />} />
    </Routes>
    </Suspense>
  );
}
