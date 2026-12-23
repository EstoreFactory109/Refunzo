// The Metronic theme (Bootstrap 5, Keenicons) and Font Awesome 5, in the order index.html used to link them. They come FIRST, before any module
// that brings its own CSS (refunzo.css via root.tsx), so they stay underneath it in the cascade. Going through the build gives them (and their
// fonts) content-hashed names, so a browser may keep them for a year and still gets the new ones after a deploy. `vite build` drops the rules no
// source file uses (vite.config.ts, purgeTheme): write theme classes out in full, never as `badge-light-${tone}`.
import './app/theme/vendor/metronic/plugins.bundle.css';
import './app/theme/vendor/metronic/style.bundle.css';
import './app/theme/vendor/metronic/style.css';
import './app/theme/vendor/fontawesome/css/all.css';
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
import { applyTheme } from './app/theme/tokens';
import { StartupSplash } from './ui/StartupSplash';

/**
 * Both sides share one look, Bid-Bison's (docs/BIDBISON_UI_SPEC.md): the Metronic stylesheets are imported at the top of this file, the rest (antd theme,
 * GlobalStyle, AppStyle) from root.tsx. The colour variables are set on <body> before the first render.
 */
function start() {
  const admin = isAdminPath(window.location.pathname);
  applyTheme();
  // Everything the first screen needs is requested at the same moment, not one after the other: the code of the app (React.lazy in
  // root.tsx reuses this request) and the session check (the session provider takes the running request).
  void (admin ? import('./admin/AdminApp') : import('./App'));
  prefetchOne(admin ? adminLoaders : appLoaders, window.location.pathname.replace(/^\/(app|admin)(?=\/|$)/i, '')); // the chunk of the page being opened, in parallel
  if (admin) {
    document.title = 'Refund Backend - eStore Factory';
    startBootSession('admin', () => adminSend('GET', 'Authentication/session'));
  } else {
    startBootSession('app', () => appSend('GET', 'Authentication/session'));
    loadCustomerThirdParty(); // Stripe + Google tag: customer pages only, when the browser is idle
  }
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <Root pathname={window.location.pathname} />
      <StartupSplash />
    </React.StrictMode>,
  );
}
start();
