import { Suspense, lazy, type ReactNode } from 'react';
import { BrowserRouter } from 'react-router-dom';
import { App as AntdApp, ConfigProvider } from 'antd';
import { BootFallback } from './ui/BootFallback';
import { SessionProvider } from './state/session';
import { AdminSessionProvider } from './admin/state/session';
import { antdTheme } from './app/theme/antdTheme';
import { GlobalStyle } from './app/theme/GlobalStyle';
import { AppStyle } from './app/theme/AppStyle';
import { MobileGate } from './ui/shell/MobileGate';

// each side is its own code chunk: a customer never downloads the back office pages (and the reverse)
const App = lazy(() => import('./App'));
const AdminApp = lazy(() => import('./admin/AdminApp'));

/** One app, two doors: the back office lives under /admin, everything else is the customer app under /app. */
export const isAdminPath = (pathname: string): boolean => /^\/admin(?:\/|$)/i.test(pathname);

/** Bid-Bison's providers (App.tsx there): antd theme, antd's App (message / notification / modal context), then the global styles. */
export function Themed({ children }: { children: ReactNode }) {
  return (
    <ConfigProvider theme={antdTheme}>
      <AntdApp component={false}>
        <GlobalStyle />
        <AppStyle />
        {children}
      </AntdApp>
    </ConfigProvider>
  );
}

export function Root({ pathname }: { pathname: string }) {
  if (isAdminPath(pathname)) {
    return (
      <Themed>
        <BrowserRouter basename="/admin">
          <MobileGate exempt={[]}>
            <AdminSessionProvider restore>
              <Suspense fallback={<BootFallback side="admin" />}><AdminApp /></Suspense>
            </AdminSessionProvider>
          </MobileGate>
        </BrowserRouter>
      </Themed>
    );
  }
  return (
    <Themed>
      <BrowserRouter basename="/app">
        <MobileGate>
          <SessionProvider restore>
            <Suspense fallback={<BootFallback side="app" />}><App /></Suspense>
          </SessionProvider>
        </MobileGate>
      </BrowserRouter>
    </Themed>
  );
}
