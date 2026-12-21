/**
 * Refunzo's internal API, called only by eStore Factory's worker (never a browser), with a 5-minute RS256 token eStore Factory signs
 * for audience 'refunzo'. Mounted at /internal/v1 (outside the customer session). Answers { data } or { error }.
 *
 *   GET  /ping            system:ping       the whole path works
 *   POST /accounts        accounts:write    create or link the person, store their Amazon tokens, start the first fetch
 *   POST /billing-state   billing:write     commission paid up or not: pause / resume the person
 *   POST /accounts/first-fetch-release  accounts:write  SellerQI's first fetch is done: start the first fetch held for the person
 *   POST /accounts/data-status  accounts:read    first Amazon fetch in yet? (esf/dataStatus.ts)
 *   POST /accounts/export       accounts:export  the move of existing customers (esf/move.ts), with /accounts/link and /accounts/connections
 *   POST /data/documents        data:write       a report eStore Factory fetched and shares (esf/sharedDocuments.ts)
 *   POST /data/state            data:write       the shared "data up to" day per marketplace (esf/dataThrough.ts)
 *   POST /data/reimbursements   data:read        Refunzo's findings per claim kind, for SellerQI's reimbursement pages (esf/reimbursements.ts)
 */
import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { receiveDataState } from './dataThrough.js';
import { HttpError } from '../http/httpError.js';
import { applyBillingState, closeAccount, provisionAccount, releaseFirstFetch, setServed, type EsfAccountDeps } from './accounts.js';
import { dataStatus } from './dataStatus.js';
import { EsfAuthError } from './esfAuth.js';
import { exportAccounts, exportConnections, linkAccount } from './move.js';
import { receiveSharedDocument } from './sharedDocuments.js';
import { shipmentItemsFor } from './sharedShipments.js';
import { reportRowsFor } from './reportRows.js';
import { reimbursementsFor } from './reimbursements.js';
import type { EsfPlatform } from './platform.js';

const MAX_BODY = 256 * 1024;

/** The app reads every body raw (app.ts); these routes take JSON only. */
function jsonBody(req: Request): unknown {
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (raw.length > MAX_BODY) throw new HttpError(413, 'Request body too large.');
  if (raw.length === 0) return {};
  try {
    return JSON.parse(raw.toString('utf8'));
  } catch {
    throw new HttpError(400, 'Request body is not valid JSON.');
  }
}

/**
 * eStore Factory's worker sends each outbox message wrapped: { id, type, seq, createdAt, data: <the request> }. The request is
 * its data; a body without that wrapper (the move script, tests) is taken as it is.
 */
function messageBody(req: Request): unknown {
  const body = jsonBody(req);
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const b = body as Record<string, unknown>;
    if (typeof b.type === 'string' && b.data && typeof b.data === 'object' && !Array.isArray(b.data)) return b.data;
  }
  return body;
}

const requireService = (platform: EsfPlatform, scope: string): RequestHandler => async (req, res, next) => {
  const header = req.get('authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  try {
    await platform.auth.verifyServiceToken(token, scope);
    next();
  } catch (error) {
    const code = error instanceof EsfAuthError ? error.code : 'TOKEN';
    const status = code === 'SCOPE' ? 403 : code === 'JWKS' ? 503 : 401;
    if (status === 401) res.setHeader('WWW-Authenticate', 'Bearer error="invalid_token"');
    res.status(status).json({ error: status === 403 ? 'insufficient_scope' : status === 503 ? 'temporarily_unavailable' : 'invalid_token' });
  }
};

const handle = (fn: (req: Request) => Promise<unknown>): RequestHandler => async (req: Request, res: Response, _next: NextFunction) => {
  try {
    res.json({ data: await fn(req) });
  } catch (error) {
    if (error instanceof HttpError) {
      res.status(error.status).json({ error: error.message });
      return;
    }
    console.error(`${new Date().toISOString()} ${req.method} /internal/v1${req.path} failed: ${(error as Error).stack ?? error}`);
    res.status(500).json({ error: 'Internal error' });
  }
};

export function esfInternalRoutes(platform: EsfPlatform, deps: EsfAccountDeps, now: () => Date = () => new Date()): Router {
  const r = Router();
  r.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  const ping = handle(async (req) => ({ app: 'refunzo', received: req.method === 'POST' ? jsonBody(req) : null }));
  r.get('/ping', requireService(platform, 'system:ping'), ping);
  r.post('/ping', requireService(platform, 'system:ping'), ping);
  r.post('/accounts', requireService(platform, 'accounts:write'), handle((req) => provisionAccount(deps, messageBody(req))));
  r.post('/accounts/first-fetch-release', requireService(platform, 'accounts:write'), handle((req) => releaseFirstFetch(deps, messageBody(req))));
  r.post('/accounts/close', requireService(platform, 'accounts:write'), handle((req) => closeAccount(deps, messageBody(req))));
  r.post('/accounts/served', requireService(platform, 'accounts:write'), handle((req) => setServed(deps, messageBody(req))));
  r.post('/accounts/data-status', requireService(platform, 'accounts:read'), handle((req) => dataStatus(deps.repos, jsonBody(req), deps.clock, deps.store)));
  r.post('/accounts/export', requireService(platform, 'accounts:export'), handle((req) => exportAccounts(deps.repos, jsonBody(req))));
  r.post('/accounts/link', requireService(platform, 'accounts:write'), handle((req) => linkAccount(deps.repos, jsonBody(req))));
  r.post('/accounts/connections', requireService(platform, 'accounts:export'), handle((req) => exportConnections(deps.repos, jsonBody(req))));
  r.post('/data/documents', requireService(platform, 'data:write'), handle(async (req) => {
    const body = messageBody(req);
    if (!deps.shared) return { stored: false, reason: 'shared reports are not used here' };
    return receiveSharedDocument({ repos: deps.repos, shared: deps.shared, mode: deps.sharedOrders ?? 'own', feesMode: deps.sharedFees ?? 'own', log: deps.log }, body);
  }));
  r.post('/data/state', requireService(platform, 'data:write'), handle((req) => receiveDataState(deps, messageBody(req))));
  r.post('/data/shipment-items', requireService(platform, 'data:read'), handle((req) => shipmentItemsFor(deps.repos, jsonBody(req))));
  r.post('/data/report-rows', requireService(platform, 'data:read'), handle((req) => reportRowsFor(deps.repos, jsonBody(req))));
  r.post('/data/reimbursements', requireService(platform, 'data:read'), handle((req) => reimbursementsFor(deps.repos, jsonBody(req))));
  r.post('/billing-state', requireService(platform, 'billing:write'), handle((req) => applyBillingState(deps, messageBody(req), now())));
  r.use((_req, res) => { res.status(404).json({ error: 'Not found' }); });
  return r;
}
