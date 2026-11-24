import { describe, expect, it } from 'vitest';
import { createHash, createHmac } from 'node:crypto';
import { SignatureV4 } from '@smithy/signature-v4';
import { HttpRequest } from '@smithy/protocol-http';
import { canonicalQuery, canonicalUri, signRequest, urlEncode } from '../../src/integrations/sigv4.js';
import { SpApiClient } from '../../src/integrations/spapi.js';
import { newAmazonRegionViewModel } from '../../src/models/viewModels.js';

class Sha256 {
  private chunks: Uint8Array[] = [];
  constructor(private readonly secret?: Uint8Array | string) {}
  update(d: Uint8Array | string) { this.chunks.push(typeof d === 'string' ? Buffer.from(d) : d); }
  async digest() {
    const data = Buffer.concat(this.chunks);
    return new Uint8Array(this.secret ? createHmac('sha256', Buffer.from(this.secret as never)).update(data).digest() : createHash('sha256').update(data).digest());
  }
  reset() { this.chunks = []; }
}

describe('sigv4 (port of AWSSigV4Signer)', () => {
  it('encodes like Utils.UrlEncode (UTF-8 bytes, upper-case hex, unreserved kept)', () => {
    expect(urlEncode('a b/c~d_e-f.g')).toBe('a%20b%2Fc~d_e-f.g');
    expect(urlEncode('é+:')).toBe('%C3%A9%2B%3A');
  });
  it('double-encodes every path segment', () => {
    expect(canonicalUri('/fba/inbound/v0/shipments/FBA1/items')).toBe('/fba/inbound/v0/shipments/FBA1/items');
    expect(canonicalUri('/a/b c')).toBe('/a/b%2520c');
    expect(canonicalUri('')).toBe('/');
    expect(canonicalUri('a/b')).toBe('/a/b');
  });
  it('sorts query keys and encodes keys and values; a duplicate key throws', () => {
    expect(canonicalQuery([['QueryType', 'DATE_RANGE'], ['LastUpdatedAfter', '2025-01-01T00:00:00+00:00'], ['MarketplaceId', 'M']]))
      .toBe('LastUpdatedAfter=2025-01-01T00%3A00%3A00%2B00%3A00&MarketplaceId=M&QueryType=DATE_RANGE');
    expect(() => canonicalQuery([['a', '1'], ['a', '2']])).toThrow();
  });

  it('produces the same Authorization header as the AWS SDK signer for GET and POST (double-encoded path, 4 signed headers)', async () => {
    const now = new Date('2026-03-04T10:11:12Z');
    const credentials = { accessKeyId: 'AKIDEXAMPLE', secretKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', region: 'eu-west-1' };
    const common = { host: 'sellingpartnerapi-eu.amazon.com', headers: { 'x-amz-access-token': 'Atza|token value', 'x-amz-security-token': 'SESSIONTOKEN' }, credentials, now };
    for (const c of [
      { method: 'GET', resource: '/fba/inbound/v0/shipments', query: [['ShipmentStatusList', 'CLOSED'], ['MarketplaceId', 'A1'], ['LastUpdatedBefore', '2026-03-04T00:00:00+00:00']] as [string, string][], body: undefined },
      { method: 'POST', resource: '/reports/2021-06-30/reports', query: [] as [string, string][], body: '{"reportType":"X","marketplaceIds":["A1"]}' },
      { method: 'GET', resource: '/listings/2021-08-01/items/SELLER/SKU-1', query: [['marketplaceIds', 'A1']] as [string, string][], body: undefined },
    ]) {
      const mine = signRequest({ ...c, ...common });
      const signer = new SignatureV4({ service: 'execute-api', region: credentials.region, sha256: Sha256 as never, applyChecksum: false, credentials: { accessKeyId: credentials.accessKeyId, secretAccessKey: credentials.secretKey } });
      const req = new HttpRequest({
        method: c.method, protocol: 'https:', hostname: common.host, path: c.resource,
        query: Object.fromEntries(c.query), headers: { host: common.host, 'x-amz-access-token': common.headers['x-amz-access-token'], 'x-amz-security-token': common.headers['x-amz-security-token'] },
        body: c.body,
      });
      const theirs = (await signer.sign(req, { signingDate: now })) as unknown as { headers: Record<string, string> };
      expect(mine.Authorization).toBe(theirs.headers.authorization);
      expect(mine['X-Amz-Date']).toBe(theirs.headers['x-amz-date']);
    }
  });
});

describe('SpApiClient', () => {
  const region = newAmazonRegionViewModel({ region: 'USA', apiEndpoint: 'https://sellingpartnerapi-na.amazon.com', marketPlaceId: 'ATVPDKIKX0DER', requestSignedBy: 'NA' });
  const assumer = { assume: async () => ({ accessKeyId: 'AK', secretAccessKey: 'SK', sessionToken: 'ST', expiresAt: Date.now() + 900_000 }) };
  const reply = (status: number, body: string) => async () => new Response(body, { status });

  it('signs NA requests with access token + session token + SigV4 and builds the URL from the endpoint', async () => {
    let seen: { url: string; headers: Record<string, string> } | undefined;
    const c = new SpApiClient({ sigV4Enabled: true, assumer, fetchImpl: (async (url: string, init: RequestInit) => { seen = { url, headers: init.headers as Record<string, string> }; return new Response('{"payload":{"ShipmentData":[]}}'); }) as never });
    await c.call({ region, accessToken: 'AT', method: 'GET', resource: '/fba/inbound/v0/shipments', query: [['MarketplaceId', 'ATVPDKIKX0DER']], model: 'ShipmentResponseViewModel' });
    expect(seen!.url).toBe('https://sellingpartnerapi-na.amazon.com/fba/inbound/v0/shipments?MarketplaceId=ATVPDKIKX0DER');
    expect(seen!.headers['x-amz-access-token']).toBe('AT');
    expect(seen!.headers['x-amz-security-token']).toBe('ST');
    expect(seen!.headers.Authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AK\/\d{8}\/us-east-1\/execute-api\/aws4_request, SignedHeaders=host;x-amz-access-token;x-amz-date;x-amz-security-token, Signature=[0-9a-f]{64}$/);
  });
  it('an unknown RequestSignedBy still sends the access token, unsigned (fix #54)', async () => {
    let headers: Record<string, string> = {};
    const c = new SpApiClient({ sigV4Enabled: true, assumer, fetchImpl: (async (_u: string, init: RequestInit) => { headers = init.headers as Record<string, string>; return new Response('{}'); }) as never });
    await c.call({ region: newAmazonRegionViewModel({ ...region, requestSignedBy: '' }), accessToken: 'AT', method: 'GET', resource: '/x', model: 'ShipmentResponseViewModel' });
    expect(headers).toEqual({ 'x-amz-access-token': 'AT' });
  });
  it('POST sends the JSON body without null properties', async () => {
    let body = '';
    const c = new SpApiClient({ sigV4Enabled: false, assumer, fetchImpl: (async (_u: string, init: RequestInit) => { body = String(init.body); return new Response('{"reportId":"R1"}'); }) as never });
    const r = await c.call<{ reportId: string }>({ region, accessToken: 'AT', method: 'POST', resource: '/reports/2021-06-30/reports', body: { reportOptions: null, reportType: 'T', dataStartTime: 'a', dataEndTime: 'b', marketplaceIds: ['M'] }, model: 'CreateReportResponseViewModel' });
    expect(body).toBe('{"reportType":"T","dataStartTime":"a","dataEndTime":"b","marketplaceIds":["M"]}');
    expect(r.reportId).toBe('R1');
  });
  it('non-2xx, empty and unreadable bodies give an empty model instead of throwing', async () => {
    for (const f of [reply(429, '{"errors":[{"code":"QuotaExceeded"}]}'), reply(200, ''), reply(200, 'not json'), reply(200, '{"reportId": 5}')]) {
      const c = new SpApiClient({ sigV4Enabled: false, assumer, fetchImpl: f as never, sleep: async () => undefined, log: () => undefined });
      expect(await c.call({ region, accessToken: 'AT', method: 'GET', resource: '/x', model: 'CreateReportResponseViewModel' })).toEqual({ reportId: null });
    }
  });
  it('role credentials are cached until shortly before they expire', async () => {
    let n = 0;
    const counting = { assume: async () => { n++; return { accessKeyId: 'AK', secretAccessKey: 'SK', sessionToken: 'ST', expiresAt: 1_000_000 + 900_000 }; } };
    let now = 1_000_000;
    const c = new SpApiClient({ sigV4Enabled: true, assumer: counting, now: () => now, fetchImpl: reply(200, '{}') as never });
    for (let i = 0; i < 3; i++) await c.call({ region, accessToken: 'AT', method: 'GET', resource: '/x', model: 'CreateReportResponseViewModel' });
    expect(n).toBe(1);
    now += 850_000;
    await c.call({ region, accessToken: 'AT', method: 'GET', resource: '/x', model: 'CreateReportResponseViewModel' });
    expect(n).toBe(2);
  });
  it('retries 429 / 5xx with Retry-After and back-off, then gives up with an empty model and a log line (fix #33)', async () => {
    const statuses = [429, 503, 200];
    const waits: number[] = [];
    const logs: string[] = [];
    let n = 0;
    const f = async () => { const st = statuses[n++]!; return new Response(st === 200 ? '{"reportId":"R9"}' : 'busy', { status: st, headers: st === 429 ? { 'Retry-After': '3' } : {} }); };
    const c = new SpApiClient({ sigV4Enabled: false, assumer, fetchImpl: f as never, sleep: async (ms) => { waits.push(ms); }, log: (m) => logs.push(m) });
    expect(await c.call({ region, accessToken: 'AT', method: 'POST', resource: '/r', body: {}, model: 'CreateReportResponseViewModel' })).toEqual({ reportId: 'R9' });
    expect(waits).toEqual([3000, 2000]);
    const always = new SpApiClient({ sigV4Enabled: false, assumer, fetchImpl: (async () => new Response('x', { status: 500 })) as never, sleep: async () => undefined, log: (m) => logs.push(m), maxRetries: 2 });
    expect(await always.call({ region, accessToken: 'AT', method: 'GET', resource: '/r', model: 'CreateReportResponseViewModel' })).toEqual({ reportId: null });
    expect(logs.some((l) => l.includes('answered 500'))).toBe(true);
    const forbidden = new SpApiClient({ sigV4Enabled: false, assumer, fetchImpl: (async () => new Response('no', { status: 403 })) as never, sleep: async () => { throw new Error('no retry expected'); }, log: (m) => logs.push(m) });
    await forbidden.call({ region, accessToken: 'AT', method: 'GET', resource: '/x', model: 'CreateReportResponseViewModel' });
    expect(logs.at(-1)).toContain('answered 403');
  });
});
