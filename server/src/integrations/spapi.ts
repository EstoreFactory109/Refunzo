import { AssumeRoleCommand, STSClient } from '@aws-sdk/client-sts';
import { randomUUID } from 'node:crypto';
import { bindModel, parseJson } from '../http/json.js';
import * as viewModels from '../models/viewModels.js';
import type { AmazonRegionViewModel } from '../models/viewModels.js';
import { signRequest, urlEncode } from './sigv4.js';

export interface AssumedCredentials { accessKeyId: string; secretAccessKey: string; sessionToken: string; expiresAt: number }
export type SignedBy = 'NA' | 'EU' | 'FE';

/** AWSSigningService: the STS endpoint region and the signing region are the same per marketplace group. */
export const SIGNING_REGION: Record<SignedBy, string> = { NA: 'us-east-1', EU: 'eu-west-1', FE: 'us-west-2' };

export interface RoleAssumer { assume(signedBy: SignedBy): Promise<AssumedCredentials> }

/** AssumeRole(RoleArn, DurationSeconds = 950, RoleSessionName = new Guid) with the IAM user's key pair. */
export function createStsRoleAssumer(opts: { roleArn: string; accessKeyId: string; secretAccessKey: string }): RoleAssumer {
  return {
    async assume(signedBy) {
      const region = SIGNING_REGION[signedBy];
      const sts = new STSClient({ region, credentials: { accessKeyId: opts.accessKeyId, secretAccessKey: opts.secretAccessKey } });
      const r = await sts.send(new AssumeRoleCommand({ RoleArn: opts.roleArn, DurationSeconds: 950, RoleSessionName: randomUUID() }));
      const c = r.Credentials!;
      return { accessKeyId: c.AccessKeyId!, secretAccessKey: c.SecretAccessKey!, sessionToken: c.SessionToken!, expiresAt: (c.Expiration ?? new Date(Date.now() + 950_000)).getTime() };
    },
  };
}

export interface SpApiRequest {
  region: AmazonRegionViewModel;
  accessToken: string;
  method: 'GET' | 'POST';
  /** e.g. `/fba/inbound/v0/shipments` */
  resource: string;
  query?: readonly (readonly [string, string])[];
  body?: object;
  /** View model the JSON response is bound to (System.Text.Json web defaults, like RestSharp). */
  model: string;
  /** Who the call is for (the seller partner id): printed in the error log line. */
  context?: string;
}

/** Drop null properties like RestSharp's JSON serializer does. */
const stripNulls = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(stripNulls)
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null && x !== undefined).map(([k, x]) => [k, stripNulls(x)]))
      : v;

const emptyModel = (name: string): unknown => {
  const f = (viewModels as unknown as Record<string, (() => unknown) | undefined>)[`new${name}`];
  if (!f) throw new Error(`No factory for ${name}`);
  return f();
};

/**
 * SP-API access. 429 / 5xx answers are retried with back-off (fix #33); after that, a non-2xx answer is logged and the caller gets an EMPTY model
 * (the callers expect `Data ?? new T()`), as does an unreadable body. Network failures throw.
 * Every call carries `x-amz-access-token`. With SPAPI_SIGV4_ENABLED (off by default: Amazon dropped the SigV4 requirement in 2023) the NA / EU / FE
 * regions also get an AssumeRole session (cached until shortly before it expires; the original assumed the role on every request) and an AWS SigV4 signature.
 */
export class SpApiClient {
  private readonly cache = new Map<SignedBy, AssumedCredentials>();
  constructor(private readonly opts: {
    sigV4Enabled: boolean; assumer: RoleAssumer; fetchImpl?: typeof fetch; now?: () => number;
    /** waits between retries (tests pass a fake) */
    sleep?: (ms: number) => Promise<void>;
    log?: (message: string) => void;
    /** retries after a 429 / 5xx answer (fix #33); default 4 */
    maxRetries?: number;
  }) {}

  /** Retry-After in seconds or as an HTTP date; otherwise 1 s, 2 s, 4 s, 8 s (capped at 60 s). */
  static retryDelayMs(res: { headers: { get(name: string): string | null } }, attempt: number, nowMs = Date.now()): number {
    const h = res.headers.get('retry-after');
    if (h !== null) {
      const secs = Number(h);
      if (Number.isFinite(secs)) return Math.min(Math.max(secs, 0) * 1000, 60_000);
      const at = Date.parse(h);
      if (!Number.isNaN(at)) return Math.min(Math.max(at - nowMs, 0), 60_000);
    }
    return Math.min(1000 * 2 ** attempt, 60_000);
  }

  private async credentials(signedBy: SignedBy): Promise<AssumedCredentials> {
    const now = (this.opts.now ?? Date.now)();
    const hit = this.cache.get(signedBy);
    if (hit && hit.expiresAt - 60_000 > now) return hit;
    const fresh = await this.opts.assumer.assume(signedBy);
    this.cache.set(signedBy, fresh);
    return fresh;
  }

  async call<T>(r: SpApiRequest): Promise<T> {
    return (await this.callWithStatus<T>(r)).data;
  }

  /** As `call`, plus the final HTTP status, so a caller can tell a refusal (403 / 429) from a genuinely empty answer. */
  async callWithStatus<T>(r: SpApiRequest): Promise<{ status: number; data: T }> {
    const query = r.query ?? [];
    const url = new URL(r.region.apiEndpoint);
    const host = url.hostname;
    const queryString = query.map(([k, v]) => `${urlEncode(k)}=${urlEncode(v)}`).join('&');
    const body = r.body === undefined ? undefined : JSON.stringify(stripNulls(r.body));
    const send = async () => {
      // fix #54: the LWA access token is always sent (the original sent no authentication at all for an unknown RequestSignedBy)
      let headers: Record<string, string> = { 'x-amz-access-token': r.accessToken };
      const signedBy = r.region.requestSignedBy as SignedBy;
      if ((signedBy === 'NA' || signedBy === 'EU' || signedBy === 'FE') && this.opts.sigV4Enabled) {
        const c = await this.credentials(signedBy);
        headers['x-amz-security-token'] = c.sessionToken;
        headers = signRequest({ // signed again for every attempt: the signature carries the time
          method: r.method, resource: r.resource, query, body, host, headers,
          credentials: { accessKeyId: c.accessKeyId, secretKey: c.secretAccessKey, region: SIGNING_REGION[signedBy] }, now: new Date((this.opts.now ?? Date.now)()),
        });
      }
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      return (this.opts.fetchImpl ?? fetch)(`${url.origin}${r.resource}${queryString ? '?' + queryString : ''}`, { method: r.method, headers, body });
    };
    // fix #33: 429 and 5xx are retried with back-off (Retry-After honoured); other failures are logged instead of disappearing silently
    const maxRetries = this.opts.maxRetries ?? 4;
    let res = await send();
    for (let attempt = 0; (res.status === 429 || res.status >= 500) && attempt < maxRetries; attempt++) {
      const wait = SpApiClient.retryDelayMs(res, attempt);
      await res.text().catch(() => undefined);
      await (this.opts.sleep ?? ((ms) => new Promise<void>((done) => setTimeout(done, ms))))(wait);
      res = await send();
    }
    const text = await res.text();
    const status = res.status;
    const empty = () => ({ status, data: emptyModel(r.model) as T });
    if (status < 200 || status > 299) {
      const who = r.context ? ` [${r.context}]` : '';
      (this.opts.log ?? ((m) => console.error(m)))(`SP-API ${r.method} ${r.resource}${who} answered ${status}: ${text.slice(0, 300)}`);
      return empty();
    }
    if (text.trim() === '') return empty();
    try {
      return { status, data: bindModel<T>(r.model, parseJson(text)) ?? (emptyModel(r.model) as T) };
    } catch {
      return empty();
    }
  }
}
