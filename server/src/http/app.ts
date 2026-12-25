import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import express, { type ErrorRequestHandler, type Express, type Router } from 'express';
import session from 'express-session';
import { authenticationRoutes } from '../controllers/authenticationController.js';
import { settingsRoutes } from '../controllers/settingsController.js';
import { dashboardRoutes, feeRoutes, notificationRoutes, productCostRoutes, removalProblemRoutes, reportsRoutes, shipmentRoutes, ticketRoutes } from '../controllers/otherControllers.js';
import type { AppDeps } from './deps.js';
import type { AdminDeps } from '../admin/deps.js';
import { adminRoutes } from '../admin/routes.js';
import { esfInternalRoutes } from '../esf/internalRoutes.js';
import { esfSessionRoutes } from '../esf/sessionRoutes.js';

/** The admin back office, served by the same app under /admin with its own session cookie and store (a customer cookie never opens an admin route). */
export interface AdminAppOptions {
  deps: AdminDeps;
  /** Defaults to the customer sessionSecret. */
  sessionSecret?: string;
  sessionStore?: session.Store;
  /** Default /admin/api. */
  basePath?: string;
}

export interface AppOptions {
  /** Present = the admin tool is mounted. */
  admin?: AdminAppOptions;
  /** Where the API is mounted: the IIS virtual directory /app plus the controllers' `api/` prefix. */
  basePath?: string;
  sessionSecret: string;
  /** Server-side session store (Redis in production; the default MemoryStore is for tests). */
  sessionStore?: session.Store;
  /** AddSession(): IdleTimeout 20 minutes, sliding. */
  idleMinutes?: number;
  /** Large enough for the base64 file uploads (the original runs with the Kestrel/IIS defaults of about 30 MB; the plan asks for >= 40 MB). */
  bodyLimit?: string;
  secureCookie?: boolean;
  /**
   * Built React client (client/dist): ONE app for both doors. Its files are served under /app; its index page is the fallback for the customer routes (/app/...)
   * and, when the admin tool is mounted, for the back-office routes (/admin/...). The API paths are never answered with the page.
   */
  clientDir?: string;
  /** FILE_STORAGE_ROOT: listing images are served from it under /app/imageupload (images only; report CSVs there stay private). */
  imageDir?: string;
  /** Log every API request that takes at least this many ms (method, path, status, time). 0 or absent = no log. */
  slowRequestMs?: number;
}

export const SESSION_COOKIE = '.AspNetCore.Session';
/** The admin tool's cookie: a different name and path, so the two sessions never mix. */
export const ADMIN_SESSION_COOKIE = '.Refunds.Admin.Session';
const isAdminPath = (path: string) => /^\/admin(?:\/|$)/i.test(path);

export function createApp(deps: AppDeps, opts: AppOptions): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);
  const slowMs = opts.slowRequestMs ?? 0;
  if (slowMs > 0) {
    app.use((req, res, next) => {
      const t0 = process.hrtime.bigint();
      res.on('finish', () => {
        const ms = Number(process.hrtime.bigint() - t0) / 1e6;
        if (ms >= slowMs) console.log(`${new Date().toISOString()} slow request ${req.method} ${req.path} ${res.statusCode} ${Math.round(ms)} ms`);
      });
      next();
    });
  }
  app.use(express.raw({ type: () => true, limit: opts.bodyLimit ?? '40mb' }));
  // eStore Factory's calls to Refunzo (service tokens, no session): mounted before the sessions so they never start one.
  if (deps.esf) {
    const log = (m: string) => console.log(`${new Date().toISOString()} ${m}`);
    app.use('/internal/v1', esfInternalRoutes(deps.esf.platform, { repos: deps.repos, clock: deps.now, store: deps.esf.store, kickNewClients: deps.esf.kickNewClients, email: deps.email, log, sellerQiOldConfigured: Boolean(deps.lwaCredentials.sellerQiOld), shared: deps.esf.shared, sharedOrders: deps.esf.sharedOrders, sharedFees: deps.esf.sharedFees }));
  }
  const customerSession = session({
    name: SESSION_COOKIE,
    secret: opts.sessionSecret,
    store: opts.sessionStore,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: { httpOnly: true, path: '/', sameSite: 'lax', secure: opts.secureCookie ?? false }, // no maxAge: a browser-session cookie, like ASP.NET's
  });
  if (opts.admin) {
    const adminSession = session({
      name: ADMIN_SESSION_COOKIE,
      secret: opts.admin.sessionSecret || opts.sessionSecret,
      store: opts.admin.sessionStore,
      resave: false,
      saveUninitialized: false,
      rolling: true,
      cookie: { httpOnly: true, path: '/admin', sameSite: 'lax', secure: opts.secureCookie ?? false },
    });
    app.use((req, res, next) => (isAdminPath(req.path) ? adminSession(req, res, next) : customerSession(req, res, next)));
  } else {
    app.use(customerSession);
  }

  const api: Router = express.Router();
  api.use('/authentication', authenticationRoutes(deps));
  api.use('/dashboard', dashboardRoutes(deps));
  api.use('/esf', esfSessionRoutes(deps));
  api.use('/fee', feeRoutes(deps));
  api.use('/notification', notificationRoutes(deps));
  api.use('/costs', productCostRoutes(deps));
  api.use('/removals', removalProblemRoutes(deps));
  api.use('/reports', reportsRoutes(deps));
  api.use('/settings', settingsRoutes(deps));
  api.use('/shipment', shipmentRoutes(deps));
  api.use('/ticket', ticketRoutes(deps));
  app.use(opts.basePath ?? '/app/api', api);

  if (opts.admin) {
    app.use(opts.admin.basePath ?? '/admin/api', adminRoutes(opts.admin.deps));
  }

  if (opts.imageDir) {
    const images = express.static(resolve(opts.imageDir), { index: false, fallthrough: false });
    app.use('/app/imageupload', (req, res, next) => (/\.(jpe?g|png|gif|webp|bmp)$/i.test(req.path) ? images(req, res, next) : res.status(404).end()));
  }

  if (opts.clientDir) {
    const dir = resolve(opts.clientDir);
    if (!existsSync(join(dir, 'index.html'))) throw new Error(`CLIENT_DIST_DIR has no index.html: ${dir}`);
    // The build's files whose name carries a content hash (assets/name-XXXXXXXX.ext, Vite's 8-character hash) may be kept by a browser for a year. Anything
    // else - index.html, and files copied from public/ without a hash, even under assets/ - is re-checked, so a new deployment is picked up at once.
    // Same rule as the nginx door (client/nginx.conf.template).
    const hashed = /[\\/]assets[\\/](?:.+[\\/])?[^\\/]+-[A-Za-z0-9_-]{8}\.[A-Za-z0-9]+$/;
    app.use('/app', express.static(dir, { index: false, setHeaders: (res, file) => { if (hashed.test(file)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable'); } }));
    const sendIndex = (res: import('express').Response) => { res.setHeader('Cache-Control', 'no-cache'); res.sendFile(join(dir, 'index.html')); };
    app.get(/^\/app(?:\/.*)?$/, (req, res, next) => (req.path.startsWith(`${opts.basePath ?? '/app/api'}`) ? next() : sendIndex(res)));
    if (opts.admin) {
      const adminApi = opts.admin.basePath ?? '/admin/api';
      app.get(/^\/admin(?:\/.*)?$/i, (req, res, next) => (req.path.toLowerCase().startsWith(adminApi.toLowerCase()) ? next() : sendIndex(res)));
    }
  }

  const onError: ErrorRequestHandler = (err: { status?: number; statusCode?: number }, req, res, next) => {
    if (res.headersSent) { next(err); return; }
    const status = err.status ?? err.statusCode ?? 500;
    if (status >= 500) {
      // the visitor only gets the generic page, so the real reason must be in the log (path only: a query string may carry tokens, and no body is logged).
      // A database error arrives wrapped ("Failed query: ..."): its own code and message are in `cause`.
      let text = err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err);
      let cause = (err as { cause?: unknown }).cause;
      for (let depth = 0; cause && depth < 3; depth++) {
        const c = cause as { code?: string; errno?: number; sqlMessage?: string; message?: string; cause?: unknown };
        text += `\nCaused by: ${[c.code, c.errno, c.sqlMessage ?? c.message].filter((x) => x !== undefined).join(' ')}`;
        cause = c.cause;
      }
      console.error(`${new Date().toISOString()} ${req.method} ${req.path} answered ${status}: ${text}`);
    }
    res.status(status >= 400 && status < 600 ? status : 500).type('html').end('<!DOCTYPE html><html><body><h1>Error.</h1><h2>An error occurred while processing your request.</h2></body></html>');
  };
  app.use(onError);
  return app;
}
