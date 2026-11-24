import { Suspense, lazy } from 'react';
import { BrowserRouter } from 'react-router-dom';
import { BootFallback } from './ui/BootFallback';
import { SessionProvider } from './state/session';
import { AdminSessionProvider } from './admin/state/session';

// each side is its own code chunk: a customer never downloads the back office pages (and the reverse)
const App = lazy(() => import('./App'));
const AdminApp = lazy(() => import('./admin/AdminApp'));

/** One app, two doors: the back office lives under /admin, everything else is the customer app under /app. */
export const isAdminPath = (pathname: string): boolean => /^\/admin(?:\/|$)/i.test(pathname);

export function Root({ pathname }: { pathname: string }) {
  if (isAdminPath(pathname)) {
    return (
      <BrowserRouter basename="/admin">
        <AdminSessionProvider restore>
          <Suspense fallback={<BootFallback side="admin" />}><AdminApp /></Suspense>
        </AdminSessionProvider>
      </BrowserRouter>
    );
  }
  return (
    <BrowserRouter basename="/app">
      <SessionProvider restore>
        <Suspense fallback={<BootFallback side="app" />}><App /></Suspense>
      </SessionProvider>
    </BrowserRouter>
  );
}
