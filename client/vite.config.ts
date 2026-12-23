/// <reference types="vitest" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import type { AcceptedPlugin, Plugin as PostcssPlugin } from 'postcss';
import purgeCSSPlugin from '@fullhuman/postcss-purgecss';

/**
 * `vite build` only: drops the rules of the bought-in stylesheets (src/app/theme/vendor: Metronic 8 and Font Awesome 5, 2.2 MB) that no source file uses.
 * It looks for class names, ids and tags written in index.html and src, so a theme class must appear there in full: `'badge-light-primary'` or
 * `` `fa ${shown ? 'fa-eye-slash' : 'fa-eye'}` `` work, `` `badge-light-${tone}` `` does NOT (that rule would be dropped and the element unstyled).
 * The app's own CSS (refunzo.css, antd, styled-components) is never touched. `npm run dev` serves the vendor files whole.
 */
const purgeTheme = (): AcceptedPlugin => {
  const purge = purgeCSSPlugin({
    content: ['./index.html', './src/**/*.{ts,tsx}'],
    fontFace: true, // @font-face of icon sets nothing uses any more (Line Awesome, Bootstrap Icons): their font files are not emitted either
    keyframes: true,
    variables: false, // keep every custom property (--bs-*): the theme reads them through var() chains the scan cannot follow
    safelist: {
      // the dark theme and the page's own ids/classes, set in index.html and src/app/theme/tokens.ts
      standard: ['dark-mode', 'kt_body', /^data-bs-theme$/],
      // toggled with classList by src/lib/bootstrapBehaviour.ts (the Bootstrap collapse animation)
      greedy: [/(^|\.)show$/, /(^|\.)collapse$/, /(^|\.)collapsing$/, /(^|\.)collapsed$/],
    },
  }) as PostcssPlugin;
  return {
    postcssPlugin: 'purge-theme-vendor',
    OnceExit(root, helpers) {
      const file = root.source?.input.file ?? '';
      if (!/[\\/]src[\\/]app[\\/]theme[\\/]vendor[\\/]/.test(file)) return;
      return (purge.OnceExit as NonNullable<PostcssPlugin['OnceExit']>)(root, helpers);
    },
  };
};

/**
 * The back office lives at /admin, outside the /app base the customer app and every asset use. Vite's dev server refuses any URL outside its base (404 "did you mean /app/..."),
 * so page loads of /admin and /admin/<page> are served the same index.html; the browser URL stays /admin/..., which is what src/root.tsx looks at to pick the back office.
 * (The Node server does the same in production: server/src/http/app.ts.) The /admin/api calls are proxied below and are left alone.
 */
const adminDoor = (): Plugin => ({
  name: 'admin-door',
  configureServer(server) {
    server.middlewares.use((req, _res, next) => {
      const url = req.url ?? '';
      if ((req.method === 'GET' || req.method === 'HEAD') && /^\/admin(?:[/?#]|$)/i.test(url) && !/^\/admin\/api(?:[/?#]|$)/i.test(url)) req.url = '/app/';
      next();
    });
  },
});

// One app: the customer pages under /app, the back office under /admin (both served from this build by the Node server).
// Assets live under /app; the API is /app/api (customers) and /admin/api (back office).
export default defineConfig(({ command }) => ({
  base: '/app/',
  plugins: [react(), adminDoor()],
  css: { postcss: { plugins: command === 'build' ? [purgeTheme()] : [] } },
  server: {
    port: 5173,
    proxy: {
      '/app/api': { target: process.env.API_URL ?? 'http://localhost:5000', changeOrigin: false },
      // product pictures: the Node server serves them from FILE_STORAGE_ROOT (a request for one must not be answered by Vite's own page)
      '/app/imageupload': { target: process.env.API_URL ?? 'http://localhost:5000', changeOrigin: false },
      '/admin/api': { target: process.env.API_URL ?? 'http://localhost:5000', changeOrigin: false },
    },
  },
  build: {
    rollupOptions: {
      output: {
        // React + the router are one long-lived chunk; Highcharts is its own chunk that only the two dashboards fetch (it used to ride along with every page)
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (/node_modules\/highcharts\//.test(id)) return 'chart';
          if (/node_modules\/(react|react-dom|react-router|react-router-dom|scheduler|@remix-run)\//.test(id)) return 'react';
          return undefined;
        },
      },
    },
  },
  // testTimeout: a test may take up to 15 s (vitest's default is 5 s), above the 5 s that findBy/waitFor wait (test/setup.ts), so a slow CI machine does not fail them
  test: { environment: 'jsdom', globals: true, setupFiles: ['./test/setup.ts'], css: false, testTimeout: 15_000 },
}));
