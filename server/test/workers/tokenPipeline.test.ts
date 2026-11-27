import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { gzipSync } from 'node:zlib';
import { processToken, type PipelineDeps } from '../../src/workers/tokenPipeline.js';
import { bindModel, parseJson } from '../../src/http/json.js';
import { newFeeProtector, newPersonTokens, type PersonTokens } from '../../src/db/schema/entities.js';
import { newAmazonRegionViewModel } from '../../src/models/viewModels.js';
import type { SpApiRequest } from '../../src/integrations/spapi.js';
import { TEST_MYSQL_URL } from '../db/testDb.js';
import { createKit, U, at, uid, type Kit } from '../repositories/kit.js';

const NL = '\r\n';
const tsv = (...rows: string[][]) => rows.map((r) => r.join('\t')).join(NL);
const P = U(1), TOK = U(10);

interface Api { handler: (r: SpApiRequest) => unknown; calls: SpApiRequest[]; status: (r: SpApiRequest) => number }

describe.skipIf(!TEST_MYSQL_URL)('processToken (steps 0-11, real MySQL, fake SP-API / LWA / downloads)', () => {
  let k: Kit;
  beforeAll(async () => { k = await createKit(); });
  afterAll(async () => { await k?.t.drop(); });
  beforeEach(() => k.reset());

  const region = newAmazonRegionViewModel({ region: 'USA', apiEndpoint: 'https://sp.example', marketPlaceId: 'ATVPDKIKX0DER', requestSignedBy: 'NA' });
  const insertToken = async (over: Partial<PersonTokens> = {}) => {
    const t = newPersonTokens({ id: TOK, personId: P, region: 'USA', refreshToken: 'RT', lastAccessToken: 'OLD', sellerPartnerId: 'SP1', sellerName: 'Seller One', createdBy: P, ...over });
    await k.repos.personTokens.insert(t, P);
    return t;
  };

  function harness(over: Partial<{ refreshFails: boolean; downloads: Record<string, Buffer> }> = {}) {
    const api: Api = { handler: () => ({}), calls: [], status: () => 200 };
    const sleeps: number[] = [];
    const logs: string[] = [];
    const lwaCalls: unknown[] = [];
    const downloads = over.downloads ?? {};
    const deps: PipelineDeps = {
      repos: k.repos,
      spapi: {
        async callWithStatus<T>(r: SpApiRequest) {
          api.calls.push(r);
          const status = api.status(r);
          const raw = status >= 200 && status <= 299 ? api.handler(r) : null;
          if (raw === undefined || raw === null) return { status, data: bindModel<T>(r.model, {}) as T };
          return { status, data: bindModel<T>(r.model, parseJson(JSON.stringify(raw))) as T };
        },
      },
      lwa: { getAccessToken: async (c) => { lwaCalls.push(c); if (over.refreshFails) throw new Error('LWA down'); return { accessToken: 'NEW-AT', refreshToken: 'RT' }; } },
      lwaCredentials: { clientId: 'cid', clientSecret: 'cs' },
      http: { getBytes: async (url) => { const b = downloads[url]; if (!b) throw new Error(`404 ${url}`); return b; } },
      newSellerNameMethod: true,
      now: () => k.clock.now,
      today: () => new Date(Date.UTC(k.clock.now.getUTCFullYear(), k.clock.now.getUTCMonth(), k.clock.now.getUTCDate())),
      nowMs: () => k.clock.now.getTime(),
      sleep: async (ms) => { sleeps.push(ms); },
      log: (m) => logs.push(m),
    };
    return { api, deps, sleeps, logs, lwaCalls };
  }
  const raw = async (sql: string, args: unknown[] = []) => ((await k.t.pool.query(sql, args)) as any)[0] as any[];

  it('step 0: a failing token refresh marks the token IsInError and stops before any API call', async () => {
    const t = await insertToken();
    const h = harness({ refreshFails: true });
    await processToken(t, region, h.deps);
    expect(h.api.calls).toHaveLength(0);
    expect((await raw('SELECT IsInError e FROM PersonTokens'))[0].e).toBe(1);
    expect(h.logs.some((l) => l.includes('Error in re-generating token'))).toBe(true);
  });

  it('the access token is refreshed at the start, saved to the database (fix #53), and again only after 58 minutes', async () => {
    const t = await insertToken({ sellerName: 'x' });
    const h = harness();
    h.api.handler = () => ({});
    await processToken(t, region, h.deps);
    expect(h.lwaCalls).toHaveLength(1);
    expect(h.lwaCalls[0]).toMatchObject({ refreshToken: 'RT', grantType: 'refresh_token', clientId: 'cid' });
    expect(t.lastAccessToken).toBe('NEW-AT');
    expect(h.api.calls.every((c) => c.accessToken === 'NEW-AT')).toBe(true);
    expect((await raw('SELECT LastAccessToken a FROM PersonTokens'))[0].a).toBe('NEW-AT'); // written back now (fix #53)
  });

  it('empty answers from every endpoint still run the whole pipeline: the call sequence of an empty seller', async () => {
    const t = await insertToken({ sellerName: 'Named' });
    const h = harness();
    await processToken(t, region, h.deps);
    const seq = h.api.calls.map((c) => `${c.method} ${c.resource}`);
    expect(seq).toEqual([
      'GET /fba/inbound/v0/shipments',
      'POST /reports/2021-06-30/reports', // step 5: no document call without a report (fix #53)
      'POST /reports/2021-06-30/reports', 'POST /reports/2021-06-30/reports', // step 7
      'POST /reports/2021-06-30/reports', // step 9
      'POST /reports/2021-06-30/reports', // step 11: monthly report (day >= 4)
    ]);
    const bodies = h.api.calls.filter((c) => c.method === 'POST').map((c) => (c.body as { reportType: string }).reportType);
    expect(bodies).toEqual(['GET_FBA_ESTIMATED_FBA_FEES_TXT_DATA', 'GET_LEDGER_SUMMARY_VIEW_DATA', 'GET_FBA_REIMBURSEMENTS_DATA', 'GET_LEDGER_DETAIL_VIEW_DATA', 'GET_FBA_REIMBURSEMENTS_DATA']);
    expect(h.api.calls[0]!.query).toEqual([
      ['ShipmentStatusList', 'CLOSED'], ['LastUpdatedBefore', '2026-03-04T00:00:00+00:00'], ['LastUpdatedAfter', '2025-03-04T00:00:00+00:00'], ['QueryType', 'DATE_RANGE'], ['MarketplaceId', 'ATVPDKIKX0DER'],
    ]);
    const monthly = h.api.calls.filter((c) => c.method === 'POST').pop()!.body as { dataStartTime: string; dataEndTime: string };
    expect([monthly.dataStartTime, monthly.dataEndTime]).toEqual(['2026-02-01T00:00:00+00:00', '2026-02-28T00:00:00+00:00']);
  });

  it('full run: shipments (2 pages), items, listings, fees, units sold, ledger, underpaid, damaged, backend fees and the monthly report all land in the database', async () => {
    const t = await insertToken({ sellerName: 'Named' });
    const doc = (text: string, gz = true) => (gz ? gzipSync(Buffer.from(text, 'utf8')) : Buffer.from(text, 'utf8'));
    const feesTsv = tsv(
      ['sku', 'fnsku', 'asin', 'longest-side', 'median-side', 'shortest-side', 'unit-of-dimension', 'item-package-weight', 'unit-of-weight', 'estimated-fee-total', 'currency', 'sales-price'],
      ['sku-1', 'FN1', 'A1', '10', '8', '2', 'inches', '1', 'pounds', '4', 'USD', '20'], ['sku-2', 'FN2', 'A2', '5', '5', '5', 'inches', '2', 'pounds', '3', 'USD', '10']);
    const ledgerTsv = tsv(['MSKU', 'FNSKU', 'ASIN', 'Found', 'Lost'], ['sku-1', 'FN1', 'A1', '1', '-6']);
    const fbaTsv = tsv(['approval-date', 'reimbursement-id', 'reason', 'sku', 'fnsku', 'asin', 'amount-per-unit', 'quantity-reimbursed-total', 'currency-unit'],
      ['2026-01-05T10:00:00+00:00', 'r1', 'Lost_Warehouse', 'sku-1', 'FN1', 'A1', '2', '1', 'USD'], ['2026-01-06T10:00:00+00:00', 'r2', 'Lost', 'sku-2', 'FN2', 'A2', '1', '1', 'USD']);
    const q = (s: string) => `"${s}"`;
    const detailTsv = tsv(['Date and Time', 'Reference ID', 'FNSKU', 'ASIN', 'Quantity', 'Unreconciled Quantity', 'Reason', 'Disposition', 'Country'].map(q),
      ['2026-01-02T03:04:05+00:00', 'ref1', 'FN1', 'A1', '-4', '0', 'D', 'SELLABLE', 'US'].map(q));
    const monthlyTsv = tsv(['case-id', 'amount-total', 'quantity-reimbursed-total'], ['NOCASE', '5', '1']);
    const downloads: Record<string, Buffer> = {
      'https://s3/fees': doc(feesTsv), 'https://s3/ledger': doc(ledgerTsv), 'https://s3/fba': doc(fbaTsv), 'https://s3/detail': doc(detailTsv, false), 'https://s3/monthly': doc(monthlyTsv),
    };
    const h = harness({ downloads });
    const reportDocs: Record<string, string> = { RF: 'DF', RL: 'DL', RB: 'DB', RD: 'DD', RM: 'DM' };
    let created = 0;
    h.api.handler = (r) => {
      if (r.resource === '/fba/inbound/v0/shipments') {
        const next = r.query?.find(([key]) => key === 'NextToken');
        return next
          ? { payload: { ShipmentData: [{ ShipmentId: 'FBA2', ShipmentName: 'Second', ShipmentStatus: 'CLOSED', DestinationFulfillmentCenterId: 'DC2' }] } }
          : { payload: { ShipmentData: [{ ShipmentId: 'FBA1', ShipmentName: 'First', ShipmentStatus: 'CLOSED', DestinationFulfillmentCenterId: 'DC1' }], NextToken: 'TOK2' } };
      }
      if (r.resource === '/fba/inbound/v0/shipments/FBA1/items') return { payload: { ItemData: [{ ShipmentId: 'FBA1', SellerSKU: 'sku-1', FulfillmentNetworkSKU: 'FN1', QuantityShipped: 10, QuantityReceived: 6, QuantityInCase: 0 }] } };
      if (r.resource === '/fba/inbound/v0/shipments/FBA2/items') return { payload: { ItemData: [{ ShipmentId: 'FBA2', SellerSKU: 'sku-2', FulfillmentNetworkSKU: 'FN2', QuantityShipped: 3, QuantityReceived: 3, QuantityInCase: 0 }] } };
      if (r.resource.startsWith('/listings/2021-08-01/items/SP1/')) {
        const sku = r.resource.split('/').pop()!;
        return { sku, summaries: [{ marketplaceId: 'M', asin: sku === 'sku-1' ? 'A1' : 'A2', productType: 'PT', conditionType: 'new_new', status: ['BUYABLE'], fnSku: sku === 'sku-1' ? 'FN1' : 'FN2', itemName: 'Item ' + sku, createdDate: '2026-01-01T00:00:00Z', lastUpdatedDate: '2026-01-02T00:00:00Z', mainImage: { link: 'https://img/' + sku + '.jpg', height: 5, width: 6 } }] };
      }
      if (r.method === 'POST') {
        const id = ['RF', 'RL', 'RB', 'RD', 'RM'][created++]!;
        return { reportId: id };
      }
      const rep = /\/reports\/2021-06-30\/reports\/(\w+)$/.exec(r.resource);
      if (rep) return { reportId: rep[1], processingStatus: 'DONE', reportDocumentId: reportDocs[rep[1]!] };
      const dm = /\/reports\/2021-06-30\/documents\/(\w+)$/.exec(r.resource);
      if (dm) {
        const url = { DF: 'https://s3/fees', DL: 'https://s3/ledger', DB: 'https://s3/fba', DD: 'https://s3/detail', DM: 'https://s3/monthly' }[dm[1]!]!;
        return { reportDocumentId: dm[1], url, compressionAlgorithm: dm[1] === 'DD' ? undefined : 'GZIP' };
      }
      if (r.resource === '/sales/v1/orderMetrics') return { payload: [{ unitCount: 12 }] };
      return {};
    };
    h.deps.http = { getBytes: async (url) => { if (url.startsWith('https://img/')) return Buffer.from('img'); const b = downloads[url]; if (!b) throw new Error('404 ' + url); return b; } };
    // listing images go through the repository's ImageStore (the kit's fake), reports through the same store
    await processToken(t, region, h.deps);
    expect(h.logs.filter((l) => /Error/.test(l))).toEqual([]);

    expect((await raw('SELECT ShipmentId s FROM AllShipments ORDER BY ShipmentId')).map((r) => r.s)).toEqual(['FBA1', 'FBA2']);
    expect(h.api.calls.filter((c) => c.resource === '/fba/inbound/v0/shipments').map((c) => c.query!.find(([n]) => n === 'QueryType')![1])).toEqual(['DATE_RANGE', 'NEXT_TOKEN']);
    expect(await raw('SELECT * FROM ShipmentItems')).toHaveLength(2);
    expect((await raw('SELECT ItemName n, Base64ImageUrl b FROM ListingItems ORDER BY ItemName')).map((r) => r.n)).toEqual(['Item sku-1', 'Item sku-2']);
    expect((await raw('SELECT Base64ImageUrl b FROM ListingItems ORDER BY ItemName')).map((r) => r.b)).toEqual(['https://img/sku-1.jpg', 'https://img/sku-2.jpg']); // Amazon's link is stored, not downloaded
    expect(k.images.downloads).toEqual([]);
    expect((await raw("SELECT Fees f, UnitsSold u FROM FeeProtector WHERE ASIN = 'A1'"))[0]).toEqual({ f: 4, u: 12 });
    expect((await raw("SELECT * FROM BackendShipments WHERE ShipmentId = 'FBA1'"))[0]).toMatchObject({ ShippedQuantity: 10, LocatedQuantity: 6, DiscrepancyQuantity: 4, ExpectedAmount: 64 }); // 4 x (20 - 4)
    const lost = (await raw("SELECT * FROM BackendLostInventory WHERE ASIN = 'A1'"))[0];
    expect(lost).toMatchObject({ FoundUnits: 1, LostUnits: 6, ReimbursedUnits: 1, DiscrepancyUnits: 4, ExpectedAmount: 64, Currency: 'USD' }); // 6 - 1 - 1 = 4 units x 16
    expect((await raw('SELECT * FROM BackendUnderpaid')).map((r) => r.ReimbursementId)).toEqual(['r1', 'r2']);
    expect((await raw('SELECT * FROM BackendDisposedInventory'))[0]).toMatchObject({ ASIN: 'A1', DiscrepancyUnits: 4, ExpectedAmount: 64 });
    expect(h.sleeps.filter((s) => s === 100)).toHaveLength(2); // one pause per listing
    expect(h.sleeps.filter((s) => s === 2000)).toHaveLength(2); // one 2 s pause per ASIN (Amazon's orderMetrics pace)
    expect(h.api.calls.every((c) => c.context === 'SP1')).toBe(true); // every call names its seller for the error log
    const reports = await raw('SELECT * FROM Reports');
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ ReportName: 'FBA Reimbursements', TotalReimbursedAmount: 0 });
  });

  it('a FATAL report ends that step without fetching a document, and polling sleeps 10 s while not DONE', async () => {
    const t = await insertToken({ sellerName: 'Named' });
    const h = harness();
    let polls = 0;
    h.api.handler = (r) => {
      if (r.method === 'POST') return { reportId: 'RX' };
      if (/reports\/RX$/.test(r.resource)) { polls++; return polls < 3 ? { processingStatus: 'IN_PROGRESS' } : { processingStatus: 'FATAL' }; }
      return {};
    };
    await processToken(t, region, h.deps);
    expect(h.sleeps.filter((s) => s === 10_000).length).toBeGreaterThanOrEqual(4);
    expect(h.api.calls.some((c) => c.resource.includes('/documents/'))).toBe(false);
    expect(h.logs.some((l) => l.includes('FATAL/CANCELLED'))).toBe(true);
  });

  it('seller name scrape: new method reads <h1 id="seller-name"> and stops after the first success (fix #15); JSON fallback pages are retried with 1 s / 2 s back-off', async () => {
    const t = await insertToken({ sellerName: '' });
    const h = harness();
    let hits = 0;
    h.deps.http = { getBytes: async () => { hits++; return Buffer.from(hits === 1 ? '{"isEmpty":true}' : '<html><h1 class="x" id="seller-name"> Acme Co </h1></html>'); } };
    await processToken(t, region, h.deps);
    expect(hits).toBe(2); // fallback page, then the real page: no third attempt
    expect(h.sleeps.slice(0, 1)).toEqual([1000]);
    expect((await raw('SELECT SellerName n FROM PersonTokens'))[0].n).toBe('Acme Co');
  });

  it('the old scrape method needs a gzip page; anything else is logged and skipped', async () => {
    const t = await insertToken({ sellerName: '' });
    const h = harness();
    h.deps.newSellerNameMethod = false;
    h.deps.http = { getBytes: async () => Buffer.from('plain html') };
    await processToken(t, region, h.deps);
    expect(h.logs.some((l) => l.includes('Error in getting seller name'))).toBe(true);
    const page = '<a href="/s?me=SP1">Old Name</a>';
    h.deps.http = { getBytes: async () => gzipSync(Buffer.from(page)) };
    await processToken(t, region, h.deps);
    expect((await raw('SELECT SellerName n FROM PersonTokens'))[0].n).toBe('Old Name');
  });

  it('an API exception does not stop later steps: each step is isolated', async () => {
    const t = await insertToken({ sellerName: 'Named' });
    const h = harness();
    h.deps.spapi = { callWithStatus: async () => { throw new Error('socket hang up'); } };
    await processToken(t, region, h.deps);
    expect(h.logs.filter((l) => l.includes('Error in calling shipments API'))).toHaveLength(1);
    expect(h.logs.some((l) => l.includes('Error in calling fee protector APIs'))).toBe(true);
    expect(h.logs.some((l) => l.includes('Error in calling damaged inventory APIs'))).toBe(true);
    expect(h.logs[h.logs.length - 1]).toContain('Exiting Thread');
    void at; void uid;
  });
  it('sales numbers: a 403 stops the seller\'s ASIN loop and a refusal never overwrites the stored UnitsSold', async () => {
    const t = await insertToken({ sellerName: 'Named' });
    const fee = (asin: string) => newFeeProtector({ id: uid(), personId: P, personTokenId: TOK, region: 'USA', sku: 's-' + asin, fnSKU: 'f-' + asin, asin, feeProtectorType: 'Amazon', category: 'Other', longest: 10, median: 8, shortest: 2, dimensionUnits: 'inches', weight: 16, weightUnits: 'ounces', fees: 5, feesCurrency: 'USD', unitsSold: 7, moneyLost: 0 });
    await k.repos.feeProtector.insertRange([fee('A1'), fee('A2'), fee('A3')], P);
    const h = harness();
    h.api.status = (r) => (r.resource === '/sales/v1/orderMetrics' ? 403 : 200);
    await processToken(t, region, h.deps);
    expect(h.api.calls.filter((c) => c.resource === '/sales/v1/orderMetrics')).toHaveLength(1);
    expect(h.logs.some((l) => l.includes('Sales numbers answered 403: the remaining 2 ASINs of this seller are skipped'))).toBe(true);
    expect((await raw('SELECT DISTINCT UnitsSold u FROM FeeProtector')).map((r) => r.u)).toEqual([7]);
  });

  it('sales numbers: a 429 that outlasted the retries is not stored as 0 sold, and the loop carries on', async () => {
    const t = await insertToken({ sellerName: 'Named' });
    const fee = (asin: string) => newFeeProtector({ id: uid(), personId: P, personTokenId: TOK, region: 'USA', sku: 's-' + asin, fnSKU: 'f-' + asin, asin, feeProtectorType: 'Amazon', category: 'Other', longest: 10, median: 8, shortest: 2, dimensionUnits: 'inches', weight: 16, weightUnits: 'ounces', fees: 5, feesCurrency: 'USD', unitsSold: 7, moneyLost: 0 });
    await k.repos.feeProtector.insertRange([fee('A1'), fee('A2')], P);
    const h = harness();
    h.api.status = (r) => (r.resource === '/sales/v1/orderMetrics' && r.query?.some(([n, v]) => n === 'asin' && v === 'A1') ? 429 : 200);
    h.api.handler = (r) => (r.resource === '/sales/v1/orderMetrics' ? { payload: [{ unitCount: 12 }] } : {});
    await processToken(t, region, h.deps);
    expect(h.api.calls.filter((c) => c.resource === '/sales/v1/orderMetrics')).toHaveLength(2);
    expect(await raw('SELECT ASIN a, UnitsSold u FROM FeeProtector ORDER BY ASIN')).toEqual([{ a: 'A1', u: 7 }, { a: 'A2', u: 12 }]);
  });

  it('listings: three 403s in a row skip the rest of that seller\'s listings', async () => {
    const t = await insertToken({ sellerName: 'Named' });
    const h = harness();
    h.api.status = (r) => (r.resource.startsWith('/listings/') ? 403 : 200);
    h.api.handler = (r) => {
      if (r.resource === '/fba/inbound/v0/shipments') return { payload: { ShipmentData: [{ ShipmentId: 'FBA1', ShipmentName: 'S', ShipmentStatus: 'CLOSED' }] } };
      if (r.resource === '/fba/inbound/v0/shipments/FBA1/items') return { payload: { ItemData: ['a', 'b', 'c', 'd', 'e'].map((s) => ({ ShipmentId: 'FBA1', SellerSKU: s, FulfillmentNetworkSKU: 'F' + s, QuantityShipped: 1, QuantityReceived: 1 })) } };
      return {};
    };
    await processToken(t, region, h.deps);
    expect(h.api.calls.filter((c) => c.resource.startsWith('/listings/'))).toHaveLength(3);
    expect(h.logs.some((l) => l.includes('Listings answered 403 three times in a row'))).toBe(true);
  });

  it('the NextToken loop gives up after 3 failed calls in a row instead of retrying forever (fix #53)', async () => {
    const t = await insertToken({ sellerName: 'Named' });
    const h = harness();
    let pageCalls = 0;
    h.api.handler = (r) => {
      if (r.resource === '/fba/inbound/v0/shipments') {
        if (r.query?.some(([k]) => k === 'NextToken')) { pageCalls++; throw new Error('socket hang up'); }
        return { payload: { ShipmentData: [{ ShipmentId: 'FBA1', ShipmentName: 'x', ShipmentStatus: 'CLOSED' }], NextToken: 'T2' } };
      }
      return {};
    };
    await processToken(t, region, h.deps);
    expect(pageCalls).toBe(3);
    expect(h.logs[h.logs.length - 1]).toContain('Exiting Thread');
  });
});
