import React from 'react';
import ReactDOM from 'react-dom/client';
import { Root, isAdminPath } from './root';
import { loadCustomerThirdParty } from './thirdParty';
import { send as appSend } from './api/client';
import { send as adminSend } from './admin/api';
import { startBootSession } from './lib/bootSession';
import { prefetchOne } from './lib/prefetch';
import { appLoaders } from './routeLoaders';
import { adminLoaders } from './admin/routeLoaders';

/**
 * Each side loads only its own stylesheets, in the order of its original host page (src/styles/customer.css, admin.css): the back office CSS makes
 * all text and links white with !important, so the two must never be on one page. Vite turns the two dynamic imports into separate CSS chunks;
 * the page renders once its stylesheets are in.
 */
async function start() {
  const admin = isAdminPath(window.location.pathname);
  document.body.classList.add('ux'); // scopes the UI layer (src/styles/ui.css) on both sides
  // Everything the first screen needs is requested at the same moment, not one after the other: the stylesheet, the code of the app (React.lazy in
  // root.tsx reuses this request) and the session check (the session provider takes the running request).
  const css = admin ? import('./styles/admin.css') : import('./styles/customer.css');
  void (admin ? import('./admin/AdminApp') : import('./App'));
  prefetchOne(admin ? adminLoaders : appLoaders, window.location.pathname.replace(/^\/(app|admin)(?=\/|$)/i, '')); // the chunk of the page being opened, in parallel
  if (admin) {
    document.title = 'Refund Backend - eStore Factory';
    startBootSession('admin', () => adminSend('GET', 'Authentication/session'));
  } else {
    startBootSession('app', () => appSend('GET', 'Authentication/session'));
    loadCustomerThirdParty(); // Stripe + Google tag: customer pages only, when the browser is idle
  }
  await css;
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <Root pathname={window.location.pathname} />
    </React.StrictMode>,
  );
}
void start();
