/**
 * eStore Factory platform auth, the TypeScript twin of estorefactory-site/server/auth-reference/esf-auth.cjs (same rules), written on
 * node:crypto so Refunzo needs no JWT library:
 *
 *   verifyServiceToken  a call from eStore Factory to /internal/v1 (aud 'refunzo', token_use 'service', sub 'estorefactory', scope)
 *   verifyUserToken     the person's eStore Factory login, cookie esf_at on the shared parent domain (aud 'estorefactory-apps', token_use 'user')
 *   tokenClient         Refunzo's own access token for calling eStore Factory's internal API (client credentials + rotating refresh token)
 *
 * RS256 only, keys from eStore Factory's JWKS (cached, reloaded when an unknown key id shows up, at most every 30 s), issuer, audience,
 * expiry (5 s tolerance), token_use and a maximum lifetime. Errors carry a `code`: CONFIG, TOKEN, SCOPE, JWKS, AUTH.
 */
import { createPublicKey, verify as verifySignature, type KeyObject } from 'node:crypto';

export class EsfAuthError extends Error {
  constructor(readonly code: 'CONFIG' | 'TOKEN' | 'SCOPE' | 'JWKS' | 'AUTH', message: string) {
    super(message);
    this.name = 'EsfAuthError';
  }
}

export interface EsfClaims {
  iss: string;
  sub: string;
  aud: string | string[];
  iat: number;
  exp: number;
  jti: string;
  token_use: string;
  scope?: string;
  email?: string;
  /** 'admin' for eStore Factory's own admins (esf_at). */
  role?: string;
  [claim: string]: unknown;
}

type Fetch = typeof globalThis.fetch;

const MAX_SERVICE_LIFETIME_SEC = 15 * 60;
const MAX_USER_LIFETIME_SEC = 60 * 60;
const CLOCK_TOLERANCE_SEC = 5;
export const USER_AUDIENCE = 'estorefactory-apps';
const ESF_SUBJECT = 'estorefactory';

const b64url = (part: string) => Buffer.from(part, 'base64url');
const parsePart = (part: string): Record<string, unknown> | null => {
  try {
    const value = JSON.parse(b64url(part).toString('utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
};

export interface EsfAuthOptions {
  /** The eStore Factory API, e.g. https://app.example.com */
  baseUrl: string;
  /** This app's name, as eStore Factory signs it. */
  audience: string;
  issuer?: string;
  fetchImpl?: Fetch;
  jwksCacheMs?: number;
  now?: () => number;
}

export function createEsfAuth(o: EsfAuthOptions) {
  if (!o.baseUrl) throw new EsfAuthError('CONFIG', 'baseUrl (the eStore Factory API URL) is required');
  if (!o.audience) throw new EsfAuthError('CONFIG', 'audience (this app\'s name) is required');
  const base = o.baseUrl.replace(/\/+$/, '');
  const issuer = o.issuer ?? 'estorefactory';
  const fetchImpl = o.fetchImpl ?? globalThis.fetch;
  const cacheMs = o.jwksCacheMs ?? 10 * 60_000;
  const now = o.now ?? (() => Date.now());

  // ---- JWKS cache
  let keys = new Map<string, KeyObject>();
  let loadedAt = 0;
  let lastForcedLoad = 0;
  let loading: Promise<void> | null = null;
  const loadKeys = () => {
    loading ??= (async () => {
      try {
        const res = await fetchImpl(`${base}/.well-known/jwks.json`, { signal: AbortSignal.timeout(5000) });
        if (!res.ok) throw new EsfAuthError('JWKS', `JWKS answered HTTP ${res.status}`);
        const body = await res.json() as { keys?: Record<string, unknown>[] };
        const next = new Map<string, KeyObject>();
        for (const jwk of body?.keys ?? []) {
          if (jwk.kty !== 'RSA' || typeof jwk.kid !== 'string' || (jwk.alg && jwk.alg !== 'RS256')) continue;
          next.set(jwk.kid, createPublicKey({ key: jwk as never, format: 'jwk' }));
        }
        keys = next;
        loadedAt = now();
      } catch (error) {
        throw error instanceof EsfAuthError ? error : new EsfAuthError('JWKS', `Could not load eStore Factory keys: ${(error as Error).message}`);
      } finally {
        loading = null;
      }
    })();
    return loading;
  };
  const keyFor = async (kid: unknown): Promise<KeyObject> => {
    if (typeof kid !== 'string' || !kid) throw new EsfAuthError('TOKEN', 'token has no key id');
    if (!loadedAt || now() - loadedAt > cacheMs) await loadKeys();
    if (!keys.has(kid) && now() - lastForcedLoad > 30_000) {
      // a key not seen yet: eStore Factory may have rotated. Reload, but rarely, so junk tokens cannot hammer it.
      lastForcedLoad = now();
      await loadKeys();
    }
    const key = keys.get(kid);
    if (!key) throw new EsfAuthError('TOKEN', 'token signed with an unknown key');
    return key;
  };

  const verify = async (token: unknown, want: { aud: string; tokenUse: string; maxLifetime: number }): Promise<EsfClaims> => {
    if (typeof token !== 'string' || !token || token.length > 4096) throw new EsfAuthError('TOKEN', 'missing or malformed token');
    const parts = token.split('.');
    if (parts.length !== 3) throw new EsfAuthError('TOKEN', 'malformed token');
    const header = parsePart(parts[0]!);
    const claims = parsePart(parts[1]!) as EsfClaims | null;
    if (!header || !claims || header.alg !== 'RS256') throw new EsfAuthError('TOKEN', 'malformed token');
    const key = await keyFor(header.kid);
    const ok = verifySignature('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), key, b64url(parts[2]!));
    if (!ok) throw new EsfAuthError('TOKEN', 'invalid signature');
    const nowSec = Math.floor(now() / 1000);
    if (typeof claims.exp !== 'number' || nowSec > claims.exp + CLOCK_TOLERANCE_SEC) throw new EsfAuthError('TOKEN', 'token expired');
    if (typeof claims.nbf === 'number' && nowSec + CLOCK_TOLERANCE_SEC < claims.nbf) throw new EsfAuthError('TOKEN', 'token not active yet');
    if (claims.iss !== issuer) throw new EsfAuthError('TOKEN', 'wrong issuer');
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!audiences.includes(want.aud)) throw new EsfAuthError('TOKEN', 'wrong audience');
    if (claims.token_use !== want.tokenUse) throw new EsfAuthError('TOKEN', 'wrong kind of token');
    if (!claims.sub || !claims.jti || typeof claims.iat !== 'number') throw new EsfAuthError('TOKEN', 'token is missing required claims');
    if (claims.exp - claims.iat > want.maxLifetime) throw new EsfAuthError('TOKEN', 'token lifetime is too long');
    return claims;
  };

  /** A call from eStore Factory to this app. `scope` (optional) must be one of the token's scopes. */
  const verifyServiceToken = async (token: unknown, scope?: string): Promise<EsfClaims & { scopes: string[] }> => {
    const claims = await verify(token, { aud: o.audience, tokenUse: 'service', maxLifetime: MAX_SERVICE_LIFETIME_SEC });
    if (claims.sub !== ESF_SUBJECT) throw new EsfAuthError('TOKEN', 'token was not issued for eStore Factory calls');
    const scopes = String(claims.scope ?? '').split(/\s+/).filter(Boolean);
    if (scope && !scopes.includes(scope)) throw new EsfAuthError('SCOPE', `token does not allow ${scope}`);
    return { ...claims, scopes };
  };

  /** The person's eStore Factory login (common login on the shared parent domain). `sub` = eStore Factory user id. */
  const verifyUserToken = (token: unknown) => verify(token, { aud: USER_AUDIENCE, tokenUse: 'user', maxLifetime: MAX_USER_LIFETIME_SEC });

  /** Refunzo's own access token for eStore Factory's internal API, renewed before it expires. */
  const tokenClient = (c: { clientId: string; clientSecret: string; refreshEarlySec?: number }) => {
    if (!c.clientId || !c.clientSecret) throw new EsfAuthError('CONFIG', 'clientId and clientSecret are required');
    const early = (c.refreshEarlySec ?? 60) * 1000;
    let accessToken: string | null = null;
    let accessExpiresAt = 0;
    let refreshToken: string | null = null;
    let refreshExpiresAt = 0;
    let pending: Promise<void> | null = null;
    const request = async (params: Record<string, string>) => {
      const res = await fetchImpl(`${base}/oauth/token`, {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params).toString(), signal: AbortSignal.timeout(10_000),
      });
      const body = await res.json().catch(() => ({})) as { access_token?: string; expires_in?: number; refresh_token?: string; refresh_token_expires_in?: number; error?: string };
      if (!res.ok || !body.access_token) throw new EsfAuthError('AUTH', `token endpoint refused: ${body.error ?? res.status}`);
      accessToken = body.access_token;
      accessExpiresAt = now() + Number(body.expires_in ?? 0) * 1000;
      refreshToken = body.refresh_token ?? null;
      refreshExpiresAt = now() + Number(body.refresh_token_expires_in ?? 0) * 1000;
    };
    const login = () => request({ grant_type: 'client_credentials', client_id: c.clientId, client_secret: c.clientSecret });
    const renew = async () => {
      if (refreshToken && now() < refreshExpiresAt - 60_000) {
        try {
          await request({ grant_type: 'refresh_token', client_id: c.clientId, refresh_token: refreshToken });
          return;
        } catch {
          refreshToken = null; // refused (revoked, expired): fall back to the client credentials
        }
      }
      await login();
    };
    return {
      async getAccessToken(): Promise<string> {
        if (accessToken && now() < accessExpiresAt - early) return accessToken;
        pending ??= renew().finally(() => { pending = null; });
        await pending;
        return accessToken!;
      },
      /** Forget the token, e.g. after eStore Factory answered 401. */
      reset() { accessToken = null; accessExpiresAt = 0; },
    };
  };

  return { verifyServiceToken, verifyUserToken, tokenClient, baseUrl: base };
}
export type EsfAuth = ReturnType<typeof createEsfAuth>;
