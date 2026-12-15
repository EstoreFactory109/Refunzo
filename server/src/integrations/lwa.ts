import { SecretsManagerClient, GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';
import { isNullOrWhiteSpace } from '../common/dotnetString.js';
import type { Env } from '../config/env.js';
import type { CredentialSet } from '../db/schema/entities.js';

export const LWA_ENDPOINT = 'https://api.amazon.com/auth/o2/token';

/** LWAAuthorizationCredentials */
export interface LwaCredentials {
  clientId: string;
  clientSecret: string;
  refreshToken?: string | null;
  code?: string | null;
  grantType?: string | null;
  endpoint?: string;
  scopes?: string[];
}
export interface TokenResults { accessToken: string; refreshToken: string }

/** LWAAccessTokenRequestMetaBuilder.Build: code -> authorization_code, else refresh token -> refresh_token, else client_credentials (+ scopes). */
export function buildTokenRequest(c: LwaCredentials): Record<string, string> {
  const meta: Record<string, string> = {};
  const set = (k: string, v: string | null | undefined) => { if (v !== null && v !== undefined) meta[k] = v; }; // null properties are not serialised
  set('grant_type', c.grantType);
  set('code', c.code);
  set('refresh_token', c.refreshToken);
  set('client_id', c.clientId);
  set('client_secret', c.clientSecret);
  if (!isNullOrWhiteSpace(c.code)) meta.grant_type = 'authorization_code';
  else if (!isNullOrWhiteSpace(c.refreshToken)) meta.grant_type = 'refresh_token';
  else { meta.scope = (c.scopes ?? []).join(' '); meta.grant_type = 'client_credentials'; }
  return meta;
}

export interface LwaClient {
  getAccessToken(c: LwaCredentials): Promise<TokenResults>;
}

/** LWAClient.GetAccessToken: POST the request as JSON; any failure surfaces as "Error getting LWA Access Token". */
export class HttpLwaClient implements LwaClient {
  constructor(private readonly fetchImpl: typeof fetch = fetch) {}
  async getAccessToken(c: LwaCredentials): Promise<TokenResults> {
    try {
      const res = await this.fetchImpl(c.endpoint ?? LWA_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(buildTokenRequest(c)),
      });
      if (res.status < 200 || res.status > 299) throw new Error('Unsuccessful LWA token exchange');
      const json = (await res.json()) as Record<string, unknown>;
      const access = json.access_token;
      const refresh = json.refresh_token;
      if (access === undefined || access === null || refresh === undefined || refresh === null) throw new Error('Object reference not set to an instance of an object.');
      return { accessToken: String(access), refreshToken: String(refresh) };
    } catch (e) {
      throw new Error('Error getting LWA Access Token', { cause: e });
    }
  }
}

/** SPConfigurationManager.LoadCredentialsAsync: use the configured client id/secret, else read the JSON secret {ClientId, ClientSecret}. */
/** Refunzo's SP-API client, plus SellerQI's original client when it is set (only for tokens eStore Factory pushes marked old). */
export interface AppLwaCredentials {
  clientId: string;
  clientSecret: string;
  sellerQiOld?: { clientId: string; clientSecret: string };
}

/** The client a token must be renewed with: the one that made it. A 'sellerqi-old' token without that client set throws. */
export function lwaCredentialsFor(token: { credentialSet?: CredentialSet | null }, creds: AppLwaCredentials): { clientId: string; clientSecret: string } {
  if (token.credentialSet === 'sellerqi-old') {
    if (!creds.sellerQiOld) throw new Error('This token was made with SellerQI\'s original SP-API client: set SELLERQI_OLD_LWA_CLIENT_ID and SELLERQI_OLD_LWA_CLIENT_SECRET.');
    return creds.sellerQiOld;
  }
  return { clientId: creds.clientId, clientSecret: creds.clientSecret };
}

export async function loadLwaCredentials(env: Pick<Env, 'LWA_CLIENT_ID' | 'LWA_CLIENT_SECRET' | 'SPAPI_SECRET_NAME' | 'SPAPI_SECRET_REGION'> & Partial<Pick<Env, 'SELLERQI_OLD_LWA_CLIENT_ID' | 'SELLERQI_OLD_LWA_CLIENT_SECRET'>>,
  secretsFetch?: (name: string, region: string) => Promise<string | undefined>): Promise<AppLwaCredentials> {
  const base = await loadOwnLwaCredentials(env, secretsFetch);
  return env.SELLERQI_OLD_LWA_CLIENT_ID && env.SELLERQI_OLD_LWA_CLIENT_SECRET
    ? { ...base, sellerQiOld: { clientId: env.SELLERQI_OLD_LWA_CLIENT_ID, clientSecret: env.SELLERQI_OLD_LWA_CLIENT_SECRET } }
    : base;
}

async function loadOwnLwaCredentials(env: Pick<Env, 'LWA_CLIENT_ID' | 'LWA_CLIENT_SECRET' | 'SPAPI_SECRET_NAME' | 'SPAPI_SECRET_REGION'>,
  secretsFetch?: (name: string, region: string) => Promise<string | undefined>): Promise<{ clientId: string; clientSecret: string }> {
  if (env.LWA_CLIENT_ID && env.LWA_CLIENT_SECRET) return { clientId: env.LWA_CLIENT_ID, clientSecret: env.LWA_CLIENT_SECRET };
  if (!env.SPAPI_SECRET_NAME || !env.SPAPI_SECRET_REGION) throw new Error('SecretName or Region is missing in configuration.');
  const get = secretsFetch ?? (async (name, region) => {
    const r = await new SecretsManagerClient({ region }).send(new GetSecretValueCommand({ SecretId: name }));
    return r.SecretString;
  });
  const secretString = await get(env.SPAPI_SECRET_NAME, env.SPAPI_SECRET_REGION);
  if (!secretString) throw new Error('SecretString is empty.');
  const root = JSON.parse(secretString) as { ClientId: string; ClientSecret: string };
  return { clientId: root.ClientId, clientSecret: root.ClientSecret };
}
