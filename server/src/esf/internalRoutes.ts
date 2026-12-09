/**
 * Refunzo's internal API, called only by eStore Factory's worker (never a browser), with a 5-minute RS256 token eStore Factory signs
 * for audience 'refunzo'. Mounted at /internal/v1 (outside the customer session). Answers { data } or { error }.
 *
 *   GET  /ping            system:ping       the whole path works
 *   POST /accounts        accounts:write    create or link the person, store their Amazon tokens, start the first fetch
 *   POST /billing-state   billing:write     commission paid up or not: pause / resume the person
 */
import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { HttpError } from '../http/httpError.js';
import { applyBillingState, provisionAccount, type EsfAccountDeps } from './accounts.js';
import { EsfAuthError } from './esfAuth.js';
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
  r.post('/accounts', requireService(platform, 'accounts:write'), handle((req) => provisionAccount(deps, jsonBody(req))));
  r.post('/billing-state', requireService(platform, 'billing:write'), handle((req) => applyBillingState(deps, jsonBody(req), now())));
  r.use((_req, res) => { res.status(404).json({ error: 'Not found' }); });
  return r;
}
