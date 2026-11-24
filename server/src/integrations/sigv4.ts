import { createHash, createHmac } from 'node:crypto';
import { compareCulture } from '../common/dotnetString.js';

/**
 * Port of Amazon.SellingPartnerAPIAA's AWSSigV4Signer / AWSSignerHelper (SigV4, service `execute-api`). Differences from the textbook algorithm that
 * the original has and this keeps: the path is URL-encoded TWICE per segment; query keys are sorted with the culture comparer; ONLY the headers added
 * to the request object are signed (host, x-amz-access-token, x-amz-date, x-amz-security-token); the payload hash is that of the body text.
 */
const VALID = /[A-Za-z0-9\-_.~]/;

/** Utils.UrlEncode: RFC 3986, applied to the UTF-8 bytes, upper-case hex. */
export function urlEncode(data: string): string {
  let out = '';
  for (const b of Buffer.from(data, 'utf8')) {
    const ch = String.fromCharCode(b);
    out += VALID.test(ch) ? ch : '%' + b.toString(16).toUpperCase().padStart(2, '0');
  }
  return out;
}

const sha256Hex = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
const hmac = (key: Buffer | string, value: string) => createHmac('sha256', key).update(value, 'utf8').digest();

export function canonicalUri(resource: string): string {
  if (resource === '') return '/';
  const prefix = resource.startsWith('/') ? '' : '/';
  return prefix + resource.split('/').map((s) => urlEncode(urlEncode(s))).join('/');
}

/** SortedDictionary<string,string> over the query parameters (a repeated name throws like ToDictionary does). */
export function canonicalQuery(query: readonly (readonly [string, string])[]): string {
  const dict = new Map<string, string>();
  for (const [k, v] of query) {
    const key = k.trim();
    if (dict.has(key)) throw new Error(`An item with the same key has already been added. Key: ${key}`);
    dict.set(key, v);
  }
  return [...dict.keys()].sort(compareCulture).map((k) => `${urlEncode(k)}=${urlEncode(dict.get(k)!)}`).join('&');
}

export interface AwsSigningCredentials { accessKeyId: string; secretKey: string; region: string }
export interface SignInput {
  method: string;
  /** Path of the request, e.g. `/fba/inbound/v0/shipments` */
  resource: string;
  query: readonly (readonly [string, string])[];
  body?: string;
  host: string;
  /** Headers already on the request (x-amz-access-token, x-amz-security-token) */
  headers: Record<string, string>;
  credentials: AwsSigningCredentials;
  now: Date;
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
const basicDate = (d: Date) => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
const basicDateTime = (d: Date) => `${basicDate(d)}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;

/** Returns every header to send (the originals plus host, X-Amz-Date and Authorization). */
export function signRequest(i: SignInput): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(i.headers)) if (k !== 'X-Amz-Date' && k !== 'host') headers[k] = v;
  headers['X-Amz-Date'] = basicDateTime(i.now);
  headers.host = i.host;

  const lower = Object.entries(headers).map(([k, v]) => [k.trim().toLowerCase(), v] as const);
  const sortedNames = lower.map(([k]) => k).sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : 0));
  const signedHeaders = sortedNames.join(';');
  const canonicalHeaders = [...lower].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}:${v.trim().replace(/\s+/g, ' ')}\n`).join('');

  const canonicalRequest = `${i.method.toUpperCase()}\n${canonicalUri(i.resource)}\n${canonicalQuery(i.query)}\n${canonicalHeaders}\n${signedHeaders}\n${sha256Hex(i.body ?? '')}`;
  const scope = `${basicDate(i.now)}/${i.credentials.region}/execute-api/aws4_request`;
  const stringToSign = `AWS4-HMAC-SHA256\n${basicDateTime(i.now)}\n${scope}\n${sha256Hex(canonicalRequest)}`;
  const kDate = hmac(Buffer.from('AWS4' + i.credentials.secretKey, 'utf8'), basicDate(i.now));
  const kSigning = hmac(hmac(hmac(kDate, i.credentials.region), 'execute-api'), 'aws4_request');
  const signature = hmac(kSigning, stringToSign).toString('hex');
  headers.Authorization = `AWS4-HMAC-SHA256 Credential=${i.credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return headers;
}
