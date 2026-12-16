/**
 * Refunzo's connection to eStore Factory, built from the environment. eStore Factory signs people up, holds their card and bills
 * Refunzo's commission; Refunzo keeps doing the Amazon work. See docs/ESF_INTEGRATION.md.
 */
import type { Env } from '../config/env.js';
import { createEsfAuth, EsfAuthError, type EsfAuth } from './esfAuth.js';

export const ESF_APP = 'refunzo';
/** ModifiedBy stamped on changes eStore Factory makes (a fixed id, so they can be told apart from a person's or an admin's). */
export const ESF_SYSTEM_ID = 'e5f00000-0000-4000-8000-000000000001';

/** eStore Factory refused a call, or could not be reached. `code` is eStore Factory's own error code when it gave one. */
export class EsfCallError extends Error {
  constructor(readonly status: number, message: string, readonly code: string | null = null) {
    super(message);
    this.name = 'EsfCallError';
  }
}

export type EsfCall = (method: 'GET' | 'POST', path: string, body?: Record<string, unknown>) => Promise<unknown>;

export interface EsfPlatform {
  auth: Pick<EsfAuth, 'verifyServiceToken' | 'verifyUserToken'>;
  /** Calls eStore Factory's internal API (/internal/v1<path>) and answers its `data`; null without client credentials. */
  call: EsfCall | null;
  /** Where the person manages their card and sees their invoices. */
  accountUrl: string;
  /** eStore Factory's sign-in page, coming back to Refunzo afterwards. */
  signInUrl: string;
  /** Renews an expired esf_at (the browser calls it with credentials; eStore Factory allows Refunzo's origin when shared login is on). */
  refreshUrl: string;
  /** The person's eStore Factory login also signs them in here. */
  sharedLogin: boolean;
  /** eStore Factory's sign-up page (where new people go once sign-up here is closed). */
  signUpUrl: string;
  /** eStore Factory's forgot-password page. */
  forgotUrl: string;
  /** eStore Factory's services page (every tool). */
  servicesUrl: string;
  /** Signs the person out of eStore Factory too (the browser POSTs it with credentials). */
  logoutUrl: string;
  /** New accounts are created on eStore Factory only (ESF_SELF_SERVE_CLOSED). */
  selfServeClosed: boolean;
}

/** Every eStore Factory page the Refunzo client links to (session `esf` block and the esf/session error answers). */
export const esfLinks = (p: EsfPlatform) => ({
  accountUrl: p.accountUrl, signInUrl: p.signInUrl, refreshUrl: p.refreshUrl, forgotUrl: p.forgotUrl, servicesUrl: p.servicesUrl, logoutUrl: p.logoutUrl,
});

export function createEsfPlatform(env: Pick<Env, 'ESF_BASE_URL' | 'ESF_CLIENT_ID' | 'ESF_CLIENT_SECRET' | 'ESF_APP_URL' | 'ESF_SHARED_LOGIN'> & Partial<Pick<Env, 'ESF_SELF_SERVE_CLOSED'>>,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch): EsfPlatform | null {
  if (!env.ESF_BASE_URL) return null;
  const auth = createEsfAuth({ baseUrl: env.ESF_BASE_URL, audience: ESF_APP, fetchImpl });
  const app = (env.ESF_APP_URL || env.ESF_BASE_URL).replace(/\/+$/, '');
  let call: EsfCall | null = null;
  if (env.ESF_CLIENT_ID && env.ESF_CLIENT_SECRET) {
    const tokens = auth.tokenClient({ clientId: env.ESF_CLIENT_ID, clientSecret: env.ESF_CLIENT_SECRET });
    const once = async (method: string, path: string, body?: Record<string, unknown>) => {
      let token: string;
      try {
        token = await tokens.getAccessToken();
      } catch (e) {
        throw new EsfCallError(503, e instanceof EsfAuthError ? e.message : 'eStore Factory could not be reached.');
      }
      return fetchImpl(`${auth.baseUrl}/internal/v1${path}`, {
        method, signal: AbortSignal.timeout(20_000),
        headers: { authorization: `Bearer ${token}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    };
    call = async (method, path, body) => {
      let res = await once(method, path, body);
      if (res.status === 401) { tokens.reset(); res = await once(method, path, body); } // a token eStore Factory no longer accepts: get a new one
      const json = await res.json().catch(() => ({})) as { data?: unknown; error?: string; error_description?: string; message?: string; code?: string };
      if (!res.ok) {
        // Two shapes: { error: <message>, code } (eStore Factory's handlers) and { error: <code>, error_description } (token checks).
        const message = json.error_description ?? json.error ?? json.message ?? `eStore Factory answered HTTP ${res.status}`;
        throw new EsfCallError(res.status, message, json.code ?? (json.error_description ? json.error ?? null : null));
      }
      return json.data;
    };
  }
  return { auth, call, accountUrl: `${app}/account/`, signInUrl: `${app}/sign-in/?service=refunzo`, refreshUrl: `${auth.baseUrl}/auth/refresh`, sharedLogin: env.ESF_SHARED_LOGIN,
    signUpUrl: `${app}/sign-up/`, forgotUrl: `${app}/forgot-password/`, servicesUrl: `${app}/service-selection/`, logoutUrl: `${auth.baseUrl}/auth/logout`,
    selfServeClosed: env.ESF_SELF_SERVE_CLOSED ?? false };
}
