import type { AnnouncedReport } from '../../src/workers/stages.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { gzipSync } from 'node:zlib';
import { Redis } from 'ioredis';
import { bindModel, parseJson } from '../../src/http/json.js';
import { newPersonTokens, newPersons } from '../../src/db/schema/entities.js';
import { newAmazonRegionViewModel } from '../../src/models/viewModels.js';
import type { SpApiRequest } from '../../src/integrations/spapi.js';
import { TokenCache } from '../../src/workers/tokenCache.js';
import { Pacer } from '../../src/workers/pacer.js';
import { computeGroupPlan, currentSlots, executeTask, finishRuns, planDay, readyTasks, type EngineDeps } from '../../src/workers/fetchEngine.js';
import { splitReportText, streamReportPieces } from '../../src/workers/stages.js';
import { reportRowsFor } from '../../src/esf/reportRows.js';
import { MemorySharedDocumentStore, type SharedDocument } from '../../src/esf/store.js';
import { gzipSync as gz } from 'node:zlib';
import v8 from 'node:v8';
import vm from 'node:vm';
import { TEST_MYSQL_URL } from '../db/testDb.js';
import { createKit, U, type Kit } from '../repositories/kit.js';

const NL = '\r\n';
const tsv = (...rows: string[][]) => rows.map((r) => r.join('\t')).join(NL);
const P = U(101), TOK = U(201);
type Handler = (r: SpApiRequest) => { status?: number; body?: unknown } | undefined;

describe('computeGroupPlan (the batch formula)', () => {
  it('1000 sellers, 14 h, 1 h each, 5 workers: about 71 in flight, 15 per worker', () => {
    expect(computeGroupPlan(1000, 14, 3600, 5, 20, 1, 'fallback')).toMatchObject({ inFlight: 71.4, perWorker: 15, needWorkers: null });
  });
  it('above the cap: the cap is used and the plan says how many workers the day needs', () => {
    expect(computeGroupPlan(1000, 14, 3600, 5, 10, 1, 'fallback')).toMatchObject({ perWorker: 10, needWorkers: 8 });
  });
  it('the safety share shrinks the window, and a tiny load still gets one slot', () => {
    expect(computeGroupPlan(754, 14, 1644, 1, 50, 0.8, 'measured').perWorker).toBe(31); // 754 / 11.2 h x 0.4567 h = 30.7
    expect(computeGroupPlan(3, 1, 2, 1, 15, 0.8, 'fallback').perWorker).toBe(1);
  });
});

describe.skipIf(!TEST_MYSQL_URL)('stage fetch engine (real MySQL + Redis db 13, fake Amazon)', () => {
  let k: Kit;
  const redis = new Redis('redis://localhost:6379/13');
  beforeAll(async () => { k = await createKit(); });
  afterAll(async () => { await k?.t.drop(); await redis.flushdb(); redis.disconnect(); });
  beforeEach(async () => { await k.reset(); await redis.flushdb(); });
  const raw = async (q: string, args: unknown[] = []) => ((await k.t.pool.query(q, args)) as any)[0] as any[];

  const region = newAmazonRegionViewModel({ region: 'USA', apiEndpoint: 'https://sp.example', marketPlaceId: 'ATVPDKIKX0DER', requestSignedBy: 'NA' });
  async function seller(n = 1, over = {}) {
    const p = newPersons({ id: U(100 + n), name: `Person ${n}`, email: `p${n}@example.com`, password: Buffer.from('x'), isClient: 1 });
    await k.repos.persons.insert(p, U(0));
    const t = newPersonTokens({ id: U(200 + n), personId: p.id, region: 'USA', refreshToken: 'RT', lastAccessToken: 'OLD', sellerPartnerId: `SP${n}`, sellerName: `Seller ${n}`, createdBy: p.id, ...over });
    await k.repos.personTokens.insert(t, p.id);
    await raw('UPDATE PersonTokens SET CreatedOn = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 5 DAY) WHERE Id = ?', [t.id]);
    return t;
  }

  function engine(handler: Handler, over: { downloads?: Record<string, Buffer>; lwaFails?: boolean } = {}) {
    const calls: SpApiRequest[] = [];
    const logs: string[] = [];
    const alerts: { subject: string; body: string }[] = [];
    let lwaCalls = 0;
    const d: EngineDeps = {
      repos: k.repos,
      spapi: {
        async callWithStatus<T>(r: SpApiRequest) {
          calls.push(r);
          const out = handler(r) ?? {};
          const status = out.status ?? 200;
          const body = status >= 200 && status <= 299 ? out.body ?? {} : {};
          return { status, data: bindModel<T>(r.model, parseJson(JSON.stringify(body))) as T };
        },
      },
      tokens: new TokenCache({ redis, lwa: { getAccessToken: async () => { lwaCalls++; if (over.lwaFails) throw new Error('Unsuccessful LWA token exchange'); return { accessToken: 'AT', refreshToken: 'RT' }; } }, lwaCredentials: { clientId: 'c', clientSecret: 's' }, repos: k.repos }),
      pacer: new Pacer(redis, { orderMetrics: { perSecond: 1000, burst: 1000 }, listings: { perSecond: 1000, burst: 1000 } }),
      redis,
      http: { getBytes: async (url) => { const b = over.downloads?.[url]; if (!b) throw new Error(`404 ${url}`); return b; } },
      newSellerNameMethod: true,
      now: () => k.clock.now,
      today: () => new Date(Date.UTC(k.clock.now.getUTCFullYear(), k.clock.now.getUTCMonth(), k.clock.now.getUTCDate())),
      sleep: async () => undefined,
      log: (m) => logs.push(m),
      firstCollectDelayMs: 3.5 * 3_600_000,
      collectRetryMs: 2 * 3_600_000,
      reportGiveUpMs: 24 * 3_600_000,
      unitsSoldChunk: 1,
      regions: async () => [region],
      plan: { windowHours: { api: 14, reportRequest: 1, reportCollect: 9 }, maxConcurrency: { api: 15, reportRequest: 15, reportCollect: 5 },
        fallbackSeconds: { api: 600, reportRequest: 2, reportCollect: 30 }, workerCount: 1, safety: 0.8, probeEveryDays: 7 },
      sendOpsAlert: async (subject, body) => { alerts.push({ subject, body }); },
    };
    /** Plays the dispatcher + workers until nothing is open: when only future tasks remain, the clock jumps an hour. */
    async function drain(maxRounds = 80) {
      for (let round = 0; round < maxRounds; round++) {
        const ready = await readyTasks(d);
        if (ready.length === 0) {
          const runs = await k.repos.fetch.unfinishedRuns();
          let open = 0;
          for (const r of runs) open += await k.repos.fetch.openCount(r);
          if (open === 0) return;
          k.clock.now = new Date(k.clock.now.getTime() + 3_600_000);
          continue;
        }
        await k.repos.fetch.markQueued(ready.map((t) => t.id));
        for (const t of ready) await executeTask(t.id, d);
      }
      throw new Error('did not finish');
    }
    return { d, calls, logs, alerts, drain, lwa: () => lwaCalls };
  }

  const fixtures = () => {
    const doc = (text: string, gz = true) => (gz ? gzipSync(Buffer.from(text, 'utf8')) : Buffer.from(text, 'utf8'));
    const feesTsv = tsv(
      ['sku', 'fnsku', 'asin', 'longest-side', 'median-side', 'shortest-side', 'unit-of-dimension', 'item-package-weight', 'unit-of-weight', 'estimated-fee-total', 'currency', 'sales-price'],
      ['sku-1', 'FN1', 'A1', '10', '8', '2', 'inches', '1', 'pounds', '4', 'USD', '20'], ['sku-2', 'FN2', 'A2', '5', '5', '5', 'inches', '2', 'pounds', '3', 'USD', '10']);
    const ledgerTsv = tsv(['MSKU', 'FNSKU', 'ASIN', 'Found', 'Lost'], ['sku-1', 'FN1', 'A1', '1', '-6']);
    const fbaTsv = tsv(['approval-date', 'reimbursement-id', 'reason', 'sku', 'fnsku', 'asin', 'amount-per-unit', 'quantity-reimbursed-total', 'currency-unit'],
      ['2026-01-05T10:00:00+00:00', 'r1', 'Lost_Warehouse', 'sku-1', 'FN1', 'A1', '2', '1', 'USD'], ['2026-01-06T10:00:00+00:00', 'r2', 'CustomerReturn', 'sku-2', 'FN2', 'A2', '1', '1', 'USD']);
    const q = (s: string) => `"${s}"`;
    const detailTsv = tsv(['Date and Time', 'Reference ID', 'FNSKU', 'ASIN', 'Quantity', 'Unreconciled Quantity', 'Reason', 'Disposition', 'Country'].map(q),
      ['2026-01-02T03:04:05+00:00', 'ref1', 'FN1', 'A1', '-4', '0', 'D', 'SELLABLE', 'US'].map(q));
    const monthlyTsv = tsv(['case-id', 'amount-total', 'quantity-reimbursed-total'], ['NOCASE', '5', '1']);
    const removalsTsv = tsv(['request-date', 'order-id', 'order-type', 'order-status', 'last-updated-date', 'sku', 'fnsku', 'disposition', 'requested-quantity', 'cancelled-quantity', 'disposed-quantity', 'shipped-quantity', 'in-process-quantity', 'removal-fee', 'currency'],
      ['2026-01-10T00:00:00+00:00', 'ord-9', 'Return', 'Completed', '2026-01-20T00:00:00+00:00', 'sku-2', 'FN2', 'Sellable', '2', '0', '0', '1', '0', '1', 'USD']);
    // order o-2 came back; o-1 (refunded, see healthyAmazon) never did
    const returnsTsv = tsv(['return-date', 'order-id', 'sku', 'asin', 'fnsku', 'quantity', 'detailed-disposition', 'reason', 'status', 'license-plate-number'],
      ['2025-12-28T00:00:00+00:00', 'o-2', 'sku-1', 'A1', 'FN1', '1', 'SELLABLE', 'NOT_AS_DESCRIBED', 'Unit returned to inventory', 'LPN1']);
    return { 'https://s3/fees': doc(feesTsv), 'https://s3/ledger': doc(ledgerTsv), 'https://s3/fba': doc(fbaTsv), 'https://s3/detail': doc(detailTsv, false), 'https://s3/monthly': doc(monthlyTsv), 'https://s3/removals': doc(removalsTsv), 'https://s3/returns': doc(returnsTsv) };
  };

  /** A complete, healthy seller: 1 shipment with 2 SKUs, every report built on the second look. */
  function healthyAmazon(over: { reportStatus?: (id: string, checks: number) => string } = {}): Handler {
    const types: Record<string, string> = { GET_FBA_ESTIMATED_FBA_FEES_TXT_DATA: 'RF', GET_LEDGER_SUMMARY_VIEW_DATA: 'RL', GET_LEDGER_DETAIL_VIEW_DATA: 'RD', GET_FBA_FULFILLMENT_REMOVAL_ORDER_DETAIL_DATA: 'RR', GET_FBA_FULFILLMENT_CUSTOMER_RETURNS_DATA: 'RC' };
    let fbaCount = 0;
    const checks: Record<string, number> = {};
    return (r) => {
      if (r.resource === '/fba/inbound/v0/shipments') return { body: { payload: { ShipmentData: [{ ShipmentId: 'FBA1', ShipmentName: 'First', ShipmentStatus: 'CLOSED', DestinationFulfillmentCenterId: 'DC1' }] } } };
      if (r.resource === '/fba/inbound/v0/shipments/FBA1/items') return { body: { payload: { ItemData: [
        { ShipmentId: 'FBA1', SellerSKU: 'sku-1', FulfillmentNetworkSKU: 'FN1', QuantityShipped: 10, QuantityReceived: 6, QuantityInCase: 0 },
        { ShipmentId: 'FBA1', SellerSKU: 'sku-2', FulfillmentNetworkSKU: 'FN2', QuantityShipped: 3, QuantityReceived: 3, QuantityInCase: 0 }] } } };
      if (r.resource.startsWith('/listings/2021-08-01/items/')) {
        const sku = decodeURIComponent(r.resource.split('/').pop()!);
        return { body: { sku, summaries: [{ marketplaceId: 'M', asin: sku === 'sku-1' ? 'A1' : 'A2', productType: 'PT', conditionType: 'new_new', status: ['BUYABLE'], fnSku: sku === 'sku-1' ? 'FN1' : 'FN2', itemName: 'Item ' + sku, createdDate: '2026-01-01T00:00:00Z', lastUpdatedDate: '2026-01-02T00:00:00Z' }] } };
      }
      if (r.method === 'POST') {
        const type = (r.body as { reportType: string }).reportType;
        return { body: { reportId: type === 'GET_FBA_REIMBURSEMENTS_DATA' ? (fbaCount++ === 0 ? 'RB' : 'RM') : types[type] } };
      }
      const rep = /\/reports\/2021-06-30\/reports\/(\w+)$/.exec(r.resource);
      if (rep) {
        const id = rep[1]!;
        checks[id] = (checks[id] ?? 0) + 1;
        const status = over.reportStatus?.(id, checks[id]!) ?? (checks[id]! >= 2 ? 'DONE' : 'IN_PROGRESS');
        return { body: { reportId: id, processingStatus: status, reportDocumentId: status === 'DONE' ? 'D' + id.slice(1) : null } };
      }
      const dm = /\/reports\/2021-06-30\/documents\/(\w+)$/.exec(r.resource);
      if (dm) {
        const url = { DF: 'https://s3/fees', DL: 'https://s3/ledger', DB: 'https://s3/fba', DD: 'https://s3/detail', DM: 'https://s3/monthly', DR: 'https://s3/removals', DC: 'https://s3/returns' }[dm[1]!]!;
        return { body: { reportDocumentId: dm[1], url, compressionAlgorithm: dm[1] === 'DD' ? undefined : 'GZIP' } };
      }
      if (r.resource === '/sales/v1/orderMetrics') return { body: { payload: [{ unitCount: 12 }] } };
      if (r.resource === '/finances/v0/orders/o-1/financialEvents') // the order read: Amazon charged a fulfillment fee of 2 on o-1's unit
        return { body: { payload: { FinancialEvents: { ShipmentEventList: [{ AmazonOrderId: 'o-1', PostedDate: '2025-12-10T12:00:00Z', ShipmentItemList: [{ SellerSKU: 'sku-2', OrderItemId: 'oi-1', QuantityShipped: 1,
          ItemFeeList: [{ FeeType: 'FBAPerUnitFulfillmentFee', FeeAmount: { CurrencyCode: 'USD', CurrencyAmount: -2 } }] }] }] } } } };
      if (r.resource === '/finances/v0/financialEvents') {
        // two refunds in the window that holds 20 Dec 2025: o-1 (never returned) and o-2 (returned, see the customer returns report)
        const after = r.query?.find(([n]) => n === 'PostedAfter')?.[1] ?? '', before = r.query?.find(([n]) => n === 'PostedBefore')?.[1] ?? '';
        if (!(after <= '2025-12-20T12:00:00.000Z' && before > '2025-12-20T12:00:00.000Z')) return { body: { payload: { FinancialEvents: {} } } };
        const refund = (order: string, sku: string, amount: number) => ({ AmazonOrderId: order, PostedDate: '2025-12-20T12:00:00Z', ShipmentItemAdjustmentList: [{ SellerSKU: sku, OrderAdjustmentItemId: 'adj-' + order, QuantityShipped: 1,
          ItemChargeAdjustmentList: [{ ChargeType: 'Principal', ChargeAmount: { CurrencyCode: 'USD', CurrencyAmount: -amount } }, { ChargeType: 'Tax', ChargeAmount: { CurrencyCode: 'USD', CurrencyAmount: -1 } }] }] });
        return { body: { payload: { FinancialEvents: { RefundEventList: [refund('o-1', 'sku-2', 10), refund('o-2', 'sku-1', 20)] } } } };
      }
      return { body: {} };
    };
  }

  it('a whole day for one seller: every stage runs in dependency order, all data lands, the run closes with a summary email', async () => {
    const t = await seller();
    // the seller's cost of sku-1 (Product costs): pre-order claims are valued at it
    await raw("INSERT INTO ProductCosts (Id, PersonId, PersonTokenId, Region, SKU, FnSKU, ASIN, Cost, Currency, CreatedOn, ModifiedOn) VALUES (UUID(), ?, ?, 'USA', 'sku-1', 'FN1', 'A1', 16, 'USD', NOW(), NOW())", [t.personId.toLowerCase(), t.id.toLowerCase()]);
    const e = engine(healthyAmazon(), { downloads: fixtures() });
    const plan = (await planDay(e.d))!;
    expect(plan).toMatchObject({ runDate: '2026-03-04', sellers: 1, noAccess: 0 });
    expect(await planDay(e.d)).toBeNull(); // planning twice the same day does nothing
    await e.drain();

    const tasks = await raw(`SELECT Stage, Chunk, Status FROM FetchTasks ORDER BY Stage, Chunk`);
    expect(tasks.every((t) => t.Status === 'done')).toBe(true);
    expect(tasks.map((t) => t.Stage + (t.Chunk ? `[${t.Chunk}]` : ''))).toEqual([
      'backendFees', 'claimStatus', 'collectReport:CUSTOMER_RETURNS', 'collectReport:FBA_REIMB', 'collectReport:FEES', 'collectReport:LEDGER_DETAIL', 'collectReport:LEDGER_SUMMARY', 'collectReport:MONTHLY_REIMB', 'collectReport:REMOVAL_ORDERS',
      'lostCleanup', 'otherClaims', 'refunds',
      'requestReport:CUSTOMER_RETURNS', 'requestReport:FBA_REIMB', 'requestReport:FEES', 'requestReport:LEDGER_DETAIL', 'requestReport:LEDGER_SUMMARY', 'requestReport:MONTHLY_REIMB', 'requestReport:REMOVAL_ORDERS',
      'requestReport:STORAGE_FEES', 'salesSync', 'salesTotals', 'shipmentItems[FBA1]', 'shipments', 'unitsSold[0]', 'unitsSold[1]',
    ]);
    expect(await raw('SELECT * FROM ShipmentItems')).toHaveLength(2);
    expect((await raw('SELECT ItemName n FROM ListingItems ORDER BY ItemName')).map((r) => r.n)).toEqual(['Item sku-1', 'Item sku-2']);
    expect((await raw("SELECT Fees f, UnitsSold u FROM FeeProtector WHERE ASIN = 'A1'"))[0]).toEqual({ f: 4, u: 12 });
    expect((await raw("SELECT * FROM BackendShipments WHERE ShipmentId = 'FBA1'"))[0]).toMatchObject({ DiscrepancyQuantity: 4, ExpectedAmount: 64 });
    expect((await raw("SELECT * FROM BackendLostInventory WHERE ASIN = 'A1'"))[0]).toMatchObject({ DiscrepancyUnits: 4, ExpectedAmount: 64 });
    expect((await raw('SELECT ReimbursementId r FROM BackendUnderpaid ORDER BY r')).map((r) => r.r)).toEqual(['r1', 'r2']);
    expect(await raw('SELECT * FROM Reports')).toHaveLength(1);
    expect(await raw('SELECT OrderId o FROM RemovalOrders')).toEqual([{ o: 'ord-9' }]);
    // the new claim types: o-1 refunded and never returned (valued at the refund, tax left out), 1 unit of removal order ord-9 never arrived (no cost: Amazon's estimate)
    expect(await raw('SELECT ClaimType t, OrderId o, SKU s, Units u, UnitValue v, ExpectedAmount x, ValuationBasis b FROM BackendOtherClaims ORDER BY ClaimType')).toEqual([
      { t: 'removals', o: 'ord-9', s: 'sku-2', u: 1, v: null, x: null, b: 'amazon_estimate' },
      { t: 'returns', o: 'o-1', s: 'sku-2', u: 1, v: 8, x: 8, b: 'refund' }, // less the fee Amazon charged on the order
    ]);
    // both refunded orders were read by order: o-1's FBA line kept, o-2 (no sale from Amazon) marked so it isn't read again
    expect(await raw("SELECT EventType t, OrderId o, SKU s, Amount a, Detail d FROM ReturnEvents WHERE EventType IN ('sale', 'order_checked') ORDER BY OrderId")).toEqual([
      { t: 'sale', o: 'o-1', s: 'sku-2', a: 2, d: null }, { t: 'order_checked', o: 'o-2', s: '', a: null, d: 'no sale found' },
    ]);
    expect(e.lwa()).toBe(1); // one renewal shared by every task

    // a report was looked at after 3.5 h, found still building, and collected 2 h later: no worker sat waiting
    expect((await raw(`SELECT ProcessingStatus s, StoredAt IS NOT NULL st FROM ReportRequests WHERE ReportType = 'FEES'`))[0]).toEqual({ s: 'DONE', st: 1 });
    expect(await finishRuns(e.d)).toEqual(['2026-03-04']);
    expect(e.alerts[0]!.subject).toContain('daily fetch 2026-03-04');
    expect((await k.repos.fetch.getRun('2026-03-04'))!.finishedAt).not.toBeNull();
  });

  it('a seller refused on shipments AND reports is marked no-access, its run is skipped, it is left out of later plans and probed after 7 days', async () => {
    await seller();
    const e = engine((r) => (r.resource === '/fba/inbound/v0/shipments' || r.method === 'POST' ? { status: 403 } : undefined));
    await planDay(e.d);
    await e.drain();
    expect((await k.repos.fetch.noAccessSellers()).map((s) => s.personTokenId)).toEqual([TOK.toLowerCase()]);
    expect(e.calls.filter((c) => c.method === 'POST')).toHaveLength(1); // only the first report was tried
    const statuses = await raw(`SELECT Status, COUNT(*) n FROM FetchTasks GROUP BY Status ORDER BY Status`);
    expect(statuses).toEqual([{ Status: 'done', n: 2 }, { Status: 'skipped', n: 14 }]); // shipments (refused) and refunds (its own API)

    k.clock.now = new Date('2026-03-05T10:00:00Z');
    expect((await planDay(e.d))!).toMatchObject({ sellers: 0, noAccess: 1, probes: 0 });
    k.clock.now = new Date('2026-03-13T10:00:00Z');
    expect((await planDay(e.d))!).toMatchObject({ sellers: 0, probes: 1 });
    const probe = await raw(`SELECT Stage, Chunk FROM FetchTasks WHERE RunDate = '2026-03-13'`);
    expect(probe).toEqual([{ Stage: 'shipments', Chunk: 'probe' }]);
  });

  it('a probe that gets through gives the seller back its daily fetch', async () => {
    await seller();
    await k.repos.fetch.markNoAccess(TOK, 'old');
    await raw(`UPDATE SellerAccess SET LastCheckedAt = '2026-02-01 00:00:00'`);
    const e = engine(() => undefined);
    await planDay(e.d);
    await e.drain();
    expect(await k.repos.fetch.noAccessSellers()).toEqual([]);
  });

  it('a token Amazon will not renew stops the seller: one renewal attempt, token in error, everything skipped', async () => {
    await seller();
    const e = engine(() => undefined, { lwaFails: true });
    await planDay(e.d);
    await e.drain();
    expect(e.lwa()).toBe(1);
    expect(e.calls).toHaveLength(0);
    expect((await raw('SELECT IsInError e FROM PersonTokens'))[0].e).toBe(1);
    expect((await raw(`SELECT DISTINCT Status s FROM FetchTasks`)).map((r) => r.s)).toEqual(['skipped']);
  });

  it('a FATAL report is requested again, and after 3 tries goes on the review list instead of retrying forever', async () => {
    await seller();
    const e = engine(healthyAmazon({ reportStatus: (id) => (id === 'RD' ? 'FATAL' : 'DONE') }), { downloads: fixtures() });
    await planDay(e.d);
    await e.drain();
    const posts = e.calls.filter((c) => c.method === 'POST' && (c.body as { reportType: string }).reportType === 'GET_LEDGER_DETAIL_VIEW_DATA');
    expect(posts).toHaveLength(3);
    expect((await raw(`SELECT Status s FROM FetchTasks WHERE Stage = 'collectReport:LEDGER_DETAIL'`))[0].s).toBe('failed');
    const review = await k.repos.fetch.reportsNeedingReview('2026-03-04');
    expect(review.map((r) => r.reportType)).toEqual(['LEDGER_DETAIL']);
    expect((await raw(`SELECT Status s FROM FetchTasks WHERE Stage = 'backendFees'`))[0].s).toBe('done'); // one broken report never blocks the rest
  });

  it('a 403 on sales numbers ends every units-sold chunk of that seller, and the stored numbers are left alone', async () => {
    await seller();
    const base = healthyAmazon();
    const e = engine((r) => (r.resource === '/sales/v1/orderMetrics' ? { status: 403 } : base(r)), { downloads: fixtures() });
    await planDay(e.d);
    await e.drain();
    expect(e.calls.filter((c) => c.resource === '/sales/v1/orderMetrics')).toHaveLength(1); // 2 chunks, 1 call
    expect((await raw(`SELECT DISTINCT UnitsSold u FROM FeeProtector`)).map((r) => r.u)).toEqual([null]); // as imported, never overwritten with 0 by a refusal
  });

  it('the exact Amazon calls of an empty seller: shipments query, the six report bodies, last month for the monthly report', async () => {
    await seller();
    const e = engine(() => undefined);
    await planDay(e.d);
    await e.drain();
    expect(e.calls.find((c) => c.resource === '/fba/inbound/v0/shipments')!.query).toEqual([
      ['ShipmentStatusList', 'CLOSED'], ['LastUpdatedBefore', '2026-03-04T00:00:00+00:00'], ['LastUpdatedAfter', '2025-03-04T00:00:00+00:00'], ['QueryType', 'DATE_RANGE'], ['MarketplaceId', 'ATVPDKIKX0DER'],
    ]);
    const posts = e.calls.filter((c) => c.method === 'POST').map((c) => c.body as { reportType: string; dataStartTime: string; dataEndTime: string });
    // no report id comes back, so each type is tried 3 times before the next type starts (one report of a seller in flight at a time)
    // (the storage fee report waits for the 8th of the month: not asked for on the 4th)
    expect(posts).toHaveLength(21);
    expect(posts.filter((_, i) => i % 3 === 0).map((b) => b.reportType)).toEqual(['GET_FBA_ESTIMATED_FBA_FEES_TXT_DATA', 'GET_LEDGER_SUMMARY_VIEW_DATA', 'GET_FBA_REIMBURSEMENTS_DATA', 'GET_FBA_FULFILLMENT_REMOVAL_ORDER_DETAIL_DATA', 'GET_LEDGER_DETAIL_VIEW_DATA', 'GET_FBA_FULFILLMENT_CUSTOMER_RETURNS_DATA', 'GET_FBA_REIMBURSEMENTS_DATA']);
    expect([posts[18]!.dataStartTime, posts[18]!.dataEndTime]).toEqual(['2026-02-01T00:00:00+00:00', '2026-02-28T00:00:00+00:00']);
    expect(e.calls.every((c) => c.accessToken === 'AT' && c.context === 'SP1')).toBe(true);
    // no report id came back: each request is retried, then given up without blocking the cleanup / backend-fee stages
    expect((await raw(`SELECT Stage, Status FROM FetchTasks WHERE Stage IN ('lostCleanup', 'backendFees', 'requestReport:FEES')`)).map((r) => `${r.Stage}:${r.Status}`).sort())
      .toEqual(['backendFees:done', 'lostCleanup:done', 'requestReport:FEES:failed']);
  });

  it('seller name: the new method reads <h1 id="seller-name"> after retrying a JSON fallback page; the old one reads a gzip search page', async () => {
    await seller(1, { sellerName: '' });
    const e = engine(() => undefined);
    let hits = 0;
    e.d.http = { getBytes: async () => { hits++; return Buffer.from(hits === 1 ? '{"isEmpty":true}' : '<html><h1 class="x" id="seller-name"> Acme Co </h1></html>'); } };
    await planDay(e.d);
    await e.drain();
    expect(hits).toBe(2);
    expect((await raw('SELECT SellerName n FROM PersonTokens'))[0].n).toBe('Acme Co');

    await raw(`UPDATE PersonTokens SET SellerName = ''`);
    k.clock.now = new Date('2026-03-05T10:00:00Z');
    e.d.newSellerNameMethod = false;
    e.d.http = { getBytes: async () => gzipSync(Buffer.from('<a href="/s?me=SP1">Old Name</a>')) };
    await planDay(e.d);
    await e.drain();
    expect((await raw('SELECT SellerName n FROM PersonTokens'))[0].n).toBe('Old Name');
  });

  it('the shipments NextToken loop gives up after 3 failed calls in a row (fix #53)', async () => {
    await seller();
    let pageCalls = 0;
    const e = engine((r) => {
      if (r.resource !== '/fba/inbound/v0/shipments') return undefined;
      if (r.query?.some(([n]) => n === 'NextToken')) { pageCalls++; throw new Error('socket hang up'); }
      return { body: { payload: { ShipmentData: [{ ShipmentId: 'FBA1', ShipmentName: 'x', ShipmentStatus: 'CLOSED' }], NextToken: 'T2' } } };
    });
    await planDay(e.d);
    await e.drain();
    expect(pageCalls).toBe(3);
    expect((await raw(`SELECT Status s FROM FetchTasks WHERE Stage = 'shipments'`))[0].s).toBe('done');
  });

  it('listings: three 403s in a row skip the rest of that shipment\'s listings', async () => {
    await seller();
    const e = engine((r) => {
      if (r.resource.startsWith('/listings/')) return { status: 403 };
      if (r.resource === '/fba/inbound/v0/shipments') return { body: { payload: { ShipmentData: [{ ShipmentId: 'FBA1', ShipmentName: 'S', ShipmentStatus: 'CLOSED' }] } } };
      if (r.resource === '/fba/inbound/v0/shipments/FBA1/items') return { body: { payload: { ItemData: ['a', 'b', 'c', 'd', 'e'].map((s) => ({ ShipmentId: 'FBA1', SellerSKU: s, FulfillmentNetworkSKU: 'F' + s, QuantityShipped: 1, QuantityReceived: 1 })) } } };
      return undefined;
    });
    await planDay(e.d);
    await e.drain();
    expect(e.calls.filter((c) => c.resource.startsWith('/listings/'))).toHaveLength(3);
  });

  it('a 429 that outlasted the retries is not stored as 0 sold; the other ASINs still are', async () => {
    await seller();
    const base = healthyAmazon();
    const e = engine((r) => (r.resource === '/sales/v1/orderMetrics' && r.query?.some(([n, v]) => n === 'asin' && v === 'A1') ? { status: 429 } : base(r)), { downloads: fixtures() });
    await planDay(e.d);
    await e.drain();
    expect(await raw('SELECT ASIN a, UnitsSold u FROM FeeProtector ORDER BY ASIN')).toEqual([{ a: 'A1', u: null }, { a: 'A2', u: 12 }]);
  });

  it('a stage that keeps throwing is retried, then failed, and never blocks the rest of the seller', async () => {
    await seller();
    const e = engine((r) => { if (r.resource === '/fba/inbound/v0/shipments') throw new Error('socket hang up'); return undefined; });
    await planDay(e.d);
    await e.drain();
    expect((await raw(`SELECT Status s, Attempts a FROM FetchTasks WHERE Stage = 'shipments'`))[0]).toEqual({ s: 'failed', a: 3 });
    expect((await raw(`SELECT Status s FROM FetchTasks WHERE Stage = 'backendFees'`))[0].s).toBe('done');
  });

  it('tasks that wait for others never hide the ready ones (production: 5,129 pending, nothing ever started)', async () => {
    for (let n = 1; n <= 3; n++) await seller(n);
    const e = engine(() => undefined);
    await planDay(e.d);
    // with room for only ONE task per stage, every stage is still represented, so the always-ready shipments tasks are found
    const ready = await readyTasks(e.d, 1);
    expect(ready.map((t) => t.stage)).toContain('shipments');
    expect(ready.every((t) => ['shipments', 'sellerName', 'refunds'].includes(t.stage))).toBe(true);
  });

  it('CANCELLED is Amazon\'s "no data for this period": done at once, not requested again, not on the review list', async () => {
    await seller();
    const e = engine(healthyAmazon({ reportStatus: (id) => (id === 'RM' ? 'CANCELLED' : 'DONE') }), { downloads: fixtures() });
    await planDay(e.d);
    await e.drain();
    expect(e.calls.filter((c) => c.method === 'POST' && (c.body as { reportType: string }).reportType === 'GET_FBA_REIMBURSEMENTS_DATA')).toHaveLength(2); // FBA_REIMB + MONTHLY, no re-requests
    expect((await raw(`SELECT Status s, Error e FROM FetchTasks WHERE Stage = 'collectReport:MONTHLY_REIMB'`))[0]).toMatchObject({ s: 'done' });
    expect(await k.repos.fetch.reportsNeedingReview('2026-03-04')).toEqual([]);
  });

  it('slots are sized for every seller with open work: a day planning few sellers keeps the slots for the earlier day\'s backlog', async () => {
    for (let n = 1; n <= 3; n++) await seller(n);
    const e = engine(() => undefined);
    e.d.plan.fallbackSeconds.api = 36_000; // 10 h of work per seller: 3 sellers in a 14 h x 0.8 window need 3 slots
    expect((await planDay(e.d))!.groups.api.perWorker).toBe(3);
    // the next day nobody new is planned (all 3 still busy): the slots stay at 3 instead of dropping to 1
    k.clock.now = new Date('2026-03-05T00:00:05Z');
    const day2 = (await planDay(e.d))!;
    expect(day2).toMatchObject({ sellers: 0, skippedOpenWork: 3 });
    expect(day2.groups.api.perWorker).toBe(3);
    expect((await currentSlots(e.d)).api).toBe(3);
    // the backlog clears: the slots follow the open work, never below today's plan
    await raw(`UPDATE FetchTasks SET Status = 'done'`);
    await raw(`UPDATE FetchRuns SET PlanJson = JSON_SET(PlanJson, '$.groups.api.perWorker', 1) WHERE RunDate = '2026-03-05'`);
    expect((await currentSlots(e.d)).api).toBe(1);
  });

  it('only one sales-number chunk per seller is handed out at a time (Amazon gives each seller one line)', async () => {
    const run = '2026-03-04';
    await k.repos.fetch.addTasks([
      ...['0', '1', '2'].map((c) => ({ runDate: run, personTokenId: 'big', personId: 'p', stage: 'unitsSold', chunk: c, payload: ['A'] })),
      { runDate: run, personTokenId: 'small', personId: 'p', stage: 'unitsSold', chunk: '0', payload: ['B'] },
    ]);
    const e = engine(() => undefined);
    const first = await readyTasks(e.d);
    expect(first.map((t) => t.personTokenId).sort()).toEqual(['big', 'small']);
    await k.repos.fetch.markQueued(first.filter((t) => t.personTokenId === 'big').map((t) => t.id));
    expect((await readyTasks(e.d)).map((t) => t.personTokenId)).toEqual(['small']); // big's next chunk waits for the queued one
  });

  it('a sales-number chunk finding another chunk of the same seller running steps back without using up a try', async () => {
    await seller();
    await k.repos.fetch.addTasks([{ runDate: '2026-03-04', personTokenId: TOK, personId: P, stage: 'unitsSold', chunk: '1', payload: ['A1'] }]);
    const id = (await raw(`SELECT Id FROM FetchTasks`))[0].Id as string;
    await redis.set(`refunds:lock:unitsSold:${TOK.toLowerCase()}`, 'another-task');
    const e = engine(() => ({ body: { payload: [{ unitCount: 1 }] } }));
    await k.repos.fetch.markQueued([id]);
    expect(await executeTask(id, e.d)).toBe('later');
    expect(e.calls).toHaveLength(0);
    expect((await raw(`SELECT Status s, Attempts a FROM FetchTasks`))[0]).toEqual({ s: 'pending', a: 0 });
    await redis.del(`refunds:lock:unitsSold:${TOK.toLowerCase()}`);
    await k.repos.fetch.markQueued([id]);
    await raw(`UPDATE FetchTasks SET NotBefore = NULL`);
    expect(await executeTask(id, e.d)).toBe('done');
    expect(await redis.get(`refunds:lock:unitsSold:${TOK.toLowerCase()}`)).toBeNull(); // released
  });

  it('several worker processes closing the same day at once send one daily email', async () => {
    await seller();
    const e = engine(() => undefined);
    await planDay(e.d);
    await raw(`UPDATE FetchTasks SET Status = 'done'`);
    const results = await Promise.all([finishRuns(e.d), finishRuns(e.d), finishRuns(e.d)]);
    expect(results.flat()).toEqual(['2026-03-04']);
    expect(e.alerts).toHaveLength(1);
  });

  it('a task left running by a worker that died is taken over when BullMQ hands its job out again, not 3 hours later', async () => {
    await seller();
    const e = engine(healthyAmazon());
    await planDay(e.d);
    const id = (await raw(`SELECT Id FROM FetchTasks WHERE Stage = 'shipments'`))[0].Id as string;
    await raw(`UPDATE FetchTasks SET Status = 'running', Attempts = 1 WHERE Id = ?`, [id]); // the worker running it was killed by a deploy
    expect(await executeTask(id, e.d)).toBe('not claimable'); // a normal delivery never runs a task twice
    expect(await executeTask(id, e.d, { redelivered: true })).toBe('done');
    expect((await raw(`SELECT Status s, Attempts a FROM FetchTasks WHERE Id = ?`, [id]))[0]).toEqual({ s: 'done', a: 2 });
    expect(await executeTask(id, e.d, { redelivered: true })).toBe('not claimable'); // finished: never run again
  });

  it('a seller with a blank region fails once with a clear reason, the rest is skipped, Amazon is never called', async () => {
    await seller(1, { region: '' });
    const e = engine(() => undefined);
    await planDay(e.d);
    await e.drain();
    expect(e.calls).toHaveLength(0);
    const failed = await raw(`SELECT Stage, Error FROM FetchTasks WHERE Status = 'failed'`);
    expect(failed).toHaveLength(1);
    expect(failed[0].Error).toContain('no Amazon region for this seller');
    expect((await raw(`SELECT COUNT(*) n FROM FetchTasks WHERE Status NOT IN ('failed', 'skipped')`))[0].n).toBe(0);
  });

  it('a 429 on creating a report waits 45 minutes and is tried 6 times; a 400 is "not available" at once, and the next report still goes', async () => {
    await seller();
    const base = healthyAmazon();
    const e = engine((r) => {
      if (r.method === 'POST' && (r.body as { reportType: string }).reportType === 'GET_FBA_ESTIMATED_FBA_FEES_TXT_DATA') return { status: 429 };
      if (r.method === 'POST' && (r.body as { reportType: string }).reportType === 'GET_LEDGER_SUMMARY_VIEW_DATA') return { status: 400 };
      return base(r);
    }, { downloads: fixtures() });
    await planDay(e.d);
    const start = k.clock.now.getTime();
    await e.drain(200);
    const posts = (t: string) => e.calls.filter((c) => c.method === 'POST' && (c.body as { reportType: string }).reportType === t);
    expect(posts('GET_FBA_ESTIMATED_FBA_FEES_TXT_DATA')).toHaveLength(6);
    expect(posts('GET_LEDGER_SUMMARY_VIEW_DATA')).toHaveLength(1);
    expect(posts('GET_LEDGER_DETAIL_VIEW_DATA')).toHaveLength(1); // the chain went on
    const t = await raw(`SELECT Stage, Status, Error FROM FetchTasks WHERE Stage IN ('requestReport:FEES', 'requestReport:LEDGER_SUMMARY') ORDER BY Stage`);
    expect(t.map((r) => `${r.Stage}:${r.Status}`)).toEqual(['requestReport:FEES:failed', 'requestReport:LEDGER_SUMMARY:done']);
    expect(t[0].Error).toContain('429 6 times');
    expect(t[1].Error).toContain('not available for this seller');
    expect(k.clock.now.getTime() - start).toBeGreaterThanOrEqual(5 * 45 * 60_000); // spaced out, not 10 / 20 minutes
  });

  it('a damaged-inventory report too big for one string is stored in pieces, with the same result', async () => {
    await seller();
    const e = engine(healthyAmazon(), { downloads: fixtures() });
    e.d.reportPieceBytes = 10; // every data line becomes its own piece
    await planDay(e.d);
    await e.drain();
    expect((await raw(`SELECT Status s, Error e FROM FetchTasks WHERE Stage = 'collectReport:LEDGER_DETAIL'`))[0]).toEqual({ s: 'done', e: null });
    expect(await raw(`SELECT ASIN a, DiscrepancyUnits u, ReferenceId r FROM BackendDisposedInventory`)).toEqual([{ a: 'A1', u: 4, r: 'ref1' }]);
  });

  it('streamReportPieces: every piece starts with the header, lines are never cut, nothing is lost, gzip or plain', async () => {
    const all = async (b: Buffer, zip: boolean, max: number) => { const out: string[] = []; for await (const p of streamReportPieces(b, zip, max)) out.push(p); return out; };
    const body = Array.from({ length: 50 }, (_, i) => `row${i}\tvalue${i}`);
    const text = 'h1\th2\r\n' + body.join('\r\n') + '\r\n';
    for (const zip of [false, true]) {
      const pieces = await all(zip ? gz(Buffer.from(text)) : Buffer.from(text), zip, 40);
      expect(pieces.length).toBeGreaterThan(5);
      expect(pieces.every((p) => p.startsWith('h1\th2\n'))).toBe(true);
      expect(pieces.flatMap((p) => p.split('\n').slice(1))).toEqual(body);
    }
    expect(await all(Buffer.from(text), false, 64 * 1024 * 1024)).toEqual([`h1\th2\n${body.join('\n')}`]); // a small report: one piece
    expect(await all(Buffer.from('only a header'), false, 40)).toEqual(['only a header']);
    expect(await all(Buffer.from(''), false, 40)).toEqual(['']);
    expect(await all(Buffer.from('h\n' + 'x'.repeat(100) + '\ny\n'), false, 40)).toEqual(['h\n' + 'x'.repeat(100), 'h\ny']); // a line longer than a piece stays whole
    await expect(all(Buffer.from('not gzip at all'), true, 40)).rejects.toThrow();
  });

  it('streamReportPieces keeps memory low: a large gzip ledger never sits unpacked in memory', async () => {
    v8.setFlagsFromString('--expose_gc');
    const gc = vm.runInNewContext('gc') as () => void;
    const make = () => { // the 60 MB text only lives inside here, so it is not part of the baseline
      const line = '"2026-01-02T03:04:05+00:00"\t"ref"\t"FN1"\t"A1"\t"-4"\t"0"\t"Q"\t"SELLABLE"\t"US"\n';
      return gz(Buffer.from('header\n' + line.repeat(Math.ceil((60 * 1024 * 1024) / line.length)))); // about 60 MB unpacked
    };
    const zipped = make();
    const used = () => { gc(); gc(); const m = process.memoryUsage(); return m.heapUsed + m.arrayBuffers; };
    used();
    await new Promise((r) => setTimeout(r, 50));
    const before = used();
    let peak = 0, chars = 0, n = 0;
    for await (const p of streamReportPieces(zipped, true, 1024 * 1024)) {
      chars += p.length;
      if (++n % 5 === 0) peak = Math.max(peak, used() - before);
    }
    expect(chars).toBeGreaterThan(55 * 1024 * 1024);
    expect(peak).toBeLessThan(15 * 1024 * 1024); // about one 1 MB piece held, never the 60 MB unpacked report
  });

  // ---------------------------------------------------------------- sales numbers from the All Orders report
  const ORDERS_HEAD = ['amazon-order-id', 'purchase-date', 'order-status', 'sales-channel', 'asin', 'quantity', 'item-price'].join('\t');
  const ordersTsv = (...rows: string[][]) => [ORDERS_HEAD, ...rows.map((r) => r.join('\t'))].join('\r\n');
  /** A1: 5 units on 2026-03-01 and 3 on 2025-12-10 (one cancelled order and one Mexico order left out); A2 sold nothing on Amazon.com */
  const yearOfOrders = ordersTsv(
    ['o1', '2026-03-01T10:00:00+00:00', 'Shipped', 'Amazon.com', 'A1', '5', '20'],
    ['o2', '2025-12-10T10:00:00+00:00', 'Shipped', 'Amazon.com', 'A1', '3', '20'],
    ['o3', '2026-03-01T11:00:00+00:00', 'Cancelled', 'Amazon.com', 'A1', '9', '20'],
    ['o4', '2026-03-02T11:00:00+00:00', 'Shipped', 'Amazon.com.mx', 'A2', '4', '20'],
  );
  /** healthyAmazon plus the orders report: every orders request gets a new id; `orders(n)` is the n-th document (n from 1). */
  function ordersAmazon(o: { create?: (n: number) => number; status?: (n: number) => string; orders?: (n: number) => string } = {}) {
    const base = healthyAmazon();
    let n = 0;
    const handler: Handler = (r) => {
      if (r.method === 'POST' && (r.body as { reportType: string }).reportType === 'GET_FLAT_FILE_ALL_ORDERS_DATA_BY_ORDER_DATE_GENERAL') {
        n++;
        const status = o.create?.(n) ?? 202;
        return status === 202 ? { status, body: { reportId: `RO${n}` } } : { status };
      }
      const rep = /\/reports\/2021-06-30\/reports\/RO(\d+)$/.exec(r.resource);
      if (rep) { const st = o.status?.(Number(rep[1])) ?? 'DONE'; return { body: { reportId: `RO${rep[1]}`, processingStatus: st, reportDocumentId: st === 'DONE' ? `DO${rep[1]}` : null } }; }
      const doc = /\/reports\/2021-06-30\/documents\/DO(\d+)$/.exec(r.resource);
      if (doc) return { body: { reportDocumentId: `DO${doc[1]}`, url: `https://s3/orders/${doc[1]}`, compressionAlgorithm: 'GZIP' } };
      return base(r);
    };
    const downloads = new Proxy(fixtures() as Record<string, Buffer>, { get: (t, url: string) => (url.startsWith('https://s3/orders/') ? gzipSync(Buffer.from(o.orders?.(Number(url.split('/').pop())) ?? yearOfOrders)) : t[url]) });
    return { handler, downloads, requests: () => n };
  }
  const salesOn = (e: ReturnType<typeof engine>, source: 'shadow' | 'orders', over: Partial<NonNullable<EngineDeps['sales']>> = {}) => {
    e.d.sales = { source, pilot: new Set(), firstCollectMs: 10 * 60_000, retryMs: 15 * 60_000, maxReports: 60, resyncDays: 7, ...over };
  };
  const units = async () => Object.fromEntries((await raw(`SELECT ASIN a, UnitsSold u FROM FeeProtector WHERE IsActive = 1 ORDER BY ASIN`)).map((r) => [r.a, r.u]));
  const note = async (stage: string) => (await raw(`SELECT Error e FROM FetchTasks WHERE Stage = ?`, [stage]))[0]?.e as string | null;
  const metricsCalls = (e: ReturnType<typeof engine>) => e.calls.filter((c) => c.resource === '/sales/v1/orderMetrics').length;

  it('orders mode: one year of orders reports fills UnitsSold (12-month sums, 0 for unsold ASINs) with no per-product calls', async () => {
    await seller();
    const a = ordersAmazon();
    const e = engine(a.handler, { downloads: a.downloads });
    salesOn(e, 'orders');
    await planDay(e.d);
    await e.drain(200);
    expect(a.requests()).toBe(13); // 365 days in 30-day reports, a small seller
    expect(metricsCalls(e)).toBe(0);
    expect(await units()).toEqual({ A1: 8, A2: 0 });
    expect(await note('salesTotals')).toContain('sales numbers from orders');
    expect((await raw(`SELECT COUNT(*) n FROM SalesDaily WHERE Asin = ''`))[0].n).toBe(365); // every day marked fetched
    expect((await raw(`SELECT Status s FROM FetchTasks WHERE Stage = 'backendFees'`))[0].s).toBe('done');
    // the next day: only the last 7 days are fetched again
    k.clock.now = new Date(k.clock.now.getTime() + 86_400_000);
    await planDay(e.d);
    await e.drain(200);
    expect(a.requests()).toBe(14);
    expect((await raw(`SELECT Chunk c FROM FetchTasks WHERE RunDate = '2026-03-05' AND Stage = 'requestReport:ORDERS'`)).map((r) => r.c)).toEqual(['2026-02-26_2026-03-04']);
  });

  it('orders mode before the year is complete: UnitsSold is left as it is', async () => {
    await seller();
    const a = ordersAmazon();
    const e = engine(a.handler, { downloads: a.downloads });
    salesOn(e, 'orders', { maxReports: 2 });
    await planDay(e.d);
    await e.drain(200);
    expect(a.requests()).toBe(2);
    expect(await note('salesTotals')).toContain('catch-up: 60 of 365 days');
    expect(await units()).toEqual({ A1: null, A2: null }); // as imported, nothing written
  });

  it('shadow mode: the per-product step still writes, the orders sums are only compared', async () => {
    await seller();
    const a = ordersAmazon();
    const e = engine(a.handler, { downloads: a.downloads });
    salesOn(e, 'shadow');
    await planDay(e.d);
    await e.drain(200);
    expect(metricsCalls(e)).toBe(2);
    expect(await units()).toEqual({ A1: 12, A2: 12 }); // what orderMetrics answered
    expect(await note('salesTotals')).toBe('shadow: 0 ASINs equal, 2 differ (largest A2: stored 12, orders 0)');
  });

  it('a seller outside the pilot list keeps the per-product step only', async () => {
    await seller();
    const a = ordersAmazon();
    const e = engine(a.handler, { downloads: a.downloads });
    salesOn(e, 'orders', { pilot: new Set(['someone-else']) });
    await planDay(e.d);
    await e.drain(200);
    expect(a.requests()).toBe(0);
    expect(await units()).toEqual({ A1: 12, A2: 12 });
  });

  it('orders report refused (403): this run falls back to the per-product step', async () => {
    await seller();
    const a = ordersAmazon({ create: () => 403 });
    const e = engine(a.handler, { downloads: a.downloads });
    salesOn(e, 'orders');
    await planDay(e.d);
    await e.drain(200);
    expect(metricsCalls(e)).toBe(2);
    expect(await units()).toEqual({ A1: 12, A2: 12 });
    expect(await note('salesTotals')).toContain('catch-up: 0 of 365');
  });

  it('a CANCELLED orders report means no orders: the days are marked fetched and every ASIN gets 0', async () => {
    await seller();
    const a = ordersAmazon({ status: () => 'CANCELLED' });
    const e = engine(a.handler, { downloads: a.downloads });
    salesOn(e, 'orders');
    await planDay(e.d);
    await e.drain(200);
    expect(await units()).toEqual({ A1: 0, A2: 0 });
  });

  it('an empty orders report for a seller that sold the week before is requested again', async () => {
    await seller();
    // the year is fetched already except the last 7 days; A1 sold on the day before them
    const days = [];
    for (let t = Date.parse('2025-03-04'); t <= Date.parse('2026-03-03'); t += 86_400_000) days.push(new Date(t).toISOString().slice(0, 10));
    for (const d of days.slice(0, -7)) await raw(`INSERT INTO SalesDaily (PersonTokenId, Day, Asin, Units) VALUES (?, ?, '', 0)`, [TOK.toLowerCase(), d]);
    await raw(`INSERT INTO SalesDaily (PersonTokenId, Day, Asin, Units) VALUES (?, '2026-02-24', 'A1', 2)`, [TOK.toLowerCase()]);
    const a = ordersAmazon({ orders: (n) => (n === 1 ? ordersTsv() : yearOfOrders) });
    const e = engine(a.handler, { downloads: a.downloads });
    salesOn(e, 'orders');
    await planDay(e.d);
    await e.drain(200);
    expect(a.requests()).toBe(2); // the empty one, then the real one
    expect(await units()).toEqual({ A1: 7, A2: 0 }); // 2 (Feb 24) + 5 (Mar 1); Dec 10 is outside the range fetched now
  });

  const seedFetched = async (skip: (day: string) => boolean) => { // marker rows for every day of the window except those `skip` says
    for (let t = Date.parse('2025-03-04'); t <= Date.parse('2026-03-03'); t += 86_400_000) {
      const d = new Date(t).toISOString().slice(0, 10);
      if (!skip(d)) await raw(`INSERT INTO SalesDaily (PersonTokenId, Day, Asin, Units) VALUES (?, ?, '', 0)`, [TOK.toLowerCase(), d]);
    }
  };

  it('a completely EMPTY orders document is "no orders": the ranges are marked fetched, nothing fails, the numbers become 0', async () => {
    await seller();
    const a = ordersAmazon({ orders: () => '' });
    const e = engine(a.handler, { downloads: a.downloads });
    salesOn(e, 'orders');
    await planDay(e.d);
    await e.drain(200);
    expect(a.requests()).toBe(13); // no seller sales around, so no second try
    expect((await raw(`SELECT COUNT(*) n FROM FetchTasks WHERE Status = 'failed'`))[0].n).toBe(0);
    expect((await raw(`SELECT COUNT(*) n FROM SalesDaily WHERE Asin = ''`))[0].n).toBe(365);
    expect(await units()).toEqual({ A1: 0, A2: 0 });
  });

  it('an empty document next to sales is requested again (3 requests), also when the sales are in the days AFTER the range', async () => {
    await seller();
    // fetched: everything except Jan 2 .. Jan 31 and the last 7 days; A1 sold on Feb 1, right after the gap (catch-up runs newest first)
    await seedFetched((d) => (d >= '2026-01-02' && d <= '2026-01-31') || d >= '2026-02-25');
    await raw(`INSERT INTO SalesDaily (PersonTokenId, Day, Asin, Units) VALUES (?, '2026-02-01', 'A1', 3)`, [TOK.toLowerCase()]);
    const a = ordersAmazon({ orders: (n) => (n === 1 ? yearOfOrders : '') }); // 1st request = the last 7 days, the gap comes back empty every time
    const e = engine(a.handler, { downloads: a.downloads });
    salesOn(e, 'orders');
    await planDay(e.d);
    await e.drain(200);
    expect(a.requests()).toBe(1 + 3); // the gap: asked 3 times, then accepted as no orders
    expect((await raw(`SELECT COUNT(*) n FROM SalesDaily WHERE Asin = '' AND Day BETWEEN '2026-01-02' AND '2026-01-31'`))[0].n).toBe(30);
    expect((await raw(`SELECT COUNT(*) n FROM FetchTasks WHERE Status = 'failed'`))[0].n).toBe(0);
  });

  it('a year with no sales in the seller\'s own marketplace, while the stored numbers say it sold, is flagged instead of zeroing every product', async () => {
    await seller();
    const other = () => ordersTsv(['o9', '2026-03-01T10:00:00+00:00', 'Shipped', 'Amazon.com.mx', 'A1', '4', '20']); // only another marketplace's orders
    const a = ordersAmazon({ orders: other });
    const e = engine(a.handler, { downloads: a.downloads });
    salesOn(e, 'shadow'); // day 1: the old per-product step stores 12 / 12, the orders reports fill the year
    await planDay(e.d);
    await e.drain(200);
    expect(await units()).toEqual({ A1: 12, A2: 12 });
    k.clock.now = new Date(k.clock.now.getTime() + 86_400_000);
    salesOn(e, 'orders'); // day 2: the new method would write zeros
    await planDay(e.d);
    await e.drain(200);
    const t = (await raw(`SELECT Status s, Error e FROM FetchTasks WHERE RunDate = '2026-03-05' AND Stage = 'salesTotals'`))[0];
    expect(t.s).toBe('failed');
    expect(t.e).toContain('check the sales channel name for region USA');
    expect(t.e).toContain('nothing was written');
    expect(await units()).toEqual({ A1: 12, A2: 12 }); // untouched
    expect((await raw(`SELECT Status s FROM FetchTasks WHERE RunDate = '2026-03-05' AND Stage = 'backendFees'`))[0].s).toBe('done'); // the day goes on
  });

  it('a 429 on the orders report waits and is tried 6 times', async () => {
    await seller();
    const a = ordersAmazon({ create: () => 429 });
    const e = engine(a.handler, { downloads: a.downloads });
    salesOn(e, 'orders', { maxReports: 1 });
    await planDay(e.d);
    await e.drain(300);
    expect(a.requests()).toBe(6);
    expect((await raw(`SELECT Status s FROM FetchTasks WHERE Stage = 'requestReport:ORDERS'`))[0].s).toBe('failed');
  });

  // ---------------------------------------------------------------- orders files eStore Factory shares (ESF_SHARED_ORDERS)
  const ESF = 'https://esf.example/app/platform';
  /** A SellerQI window of the US marketplace day 2026-03-01 (Pacific, 08:00 UTC to 07:59:59 next day) plus a day: whole UTC day 2026-03-01 only. */
  const sharedDoc = (n: number, over: Partial<SharedDocument> = {}): SharedDocument => ({
    documentId: `${'a'.repeat(23)}${n}`, type: 'orders', marketplaceId: 'ATVPDKIKX0DER', from: '2026-02-28T08:00:00.000Z', to: '2026-03-02T07:59:59.999Z',
    rows: 2, path: `/internal/v1/data/documents/${'a'.repeat(23)}${n}`, token: 'shared-token-xxxxxxxxxxxxxxxx', expiresAt: '2999-01-01T00:00:00.000Z', gzip: true, ...over,
  });
  function sharedOn(e: ReturnType<typeof engine>, mode: 'compare' | 'shared', files: Record<string, string | Error>) {
    const store = new MemorySharedDocumentStore();
    e.d.shared = { mode, store, baseUrl: ESF };
    const own = e.d.http.getBytes;
    const fetched: { url: string; auth?: string }[] = [];
    e.d.http = { getBytes: async (url, headers) => {
      if (!url.startsWith(ESF)) return own(url, headers);
      fetched.push({ url, auth: headers?.Authorization });
      const f = files[url.slice(ESF.length)];
      if (f instanceof Error) throw f;
      if (f === undefined) throw new Error(`no file ${url}`);
      return gzipSync(Buffer.from(f));
    } };
    return { store, fetched };
  }

  it('compare: Amazon is still asked, each shared file is compared day by day and ASIN with what was stored, then forgotten', async () => {
    const t = await seller();
    const a = ordersAmazon();
    const e = engine(a.handler, { downloads: a.downloads });
    salesOn(e, 'orders');
    const same = sharedDoc(1), other = sharedDoc(2, { to: '2026-03-02T08:00:00.000Z' });
    const sh = sharedOn(e, 'compare', {
      [same.path]: ordersTsv(['o1', '2026-03-01T10:00:00+00:00', 'Shipped', 'Amazon.com', 'A1', '5', '20']),
      [other.path]: ordersTsv(['o1', '2026-03-01T10:00:00+00:00', 'Shipped', 'Amazon.com', 'A1', '6', '20']),
    });
    await sh.store.addShared(t.id, same);
    await sh.store.addShared(t.id, other);
    await planDay(e.d);
    await e.drain(200);
    expect(a.requests()).toBe(13); // Refunzo's own fetch as before
    const n = await note('sharedOrders');
    expect(n).toContain(`${same.documentId}: 1 days compared, 1 same, 0 differ`);
    expect(n).toContain(`${other.documentId}: 1 days compared, 0 same, 1 differ (2026-03-01 A1 shared 6 own 5)`);
    expect(sh.fetched.map((f) => f.auth)).toEqual(['Bearer shared-token-xxxxxxxxxxxxxxxx', 'Bearer shared-token-xxxxxxxxxxxxxxxx']);
    expect(await sh.store.sharedFor(t.id)).toEqual([]);
    expect(await units()).toEqual({ A1: 8, A2: 0 }); // compare writes nothing
  });

  it('shared: a waiting file is saved first; Amazon is asked only for the days still missing, never for the file\'s days', async () => {
    const t = await seller();
    const a = ordersAmazon();
    const e = engine(a.handler, { downloads: a.downloads });
    salesOn(e, 'orders');
    const doc = sharedDoc(1);
    const sh = sharedOn(e, 'shared', { [doc.path]: ordersTsv(
      ['o1', '2026-03-01T10:00:00+00:00', 'Shipped', 'Amazon.com', 'A1', '5', '20'],
      ['o2', '2026-02-28T20:00:00+00:00', 'Shipped', 'Amazon.com', 'A1', '2', '20'], // UTC day 02-28 is only partly in the file: left alone
    ) });
    await sh.store.addShared(t.id, doc);
    await planDay(e.d);
    await e.drain(400);
    expect(await note('salesSync')).toContain(`${doc.documentId}: 1 days saved (7 units in the file)`);
    expect(a.requests()).toBeGreaterThan(0); // the rest of the 12 months
    // the file's day is kept as the file said: Amazon's reports cover only the other days
    expect(await raw(`SELECT Asin a, Units u FROM SalesDaily WHERE Day = '2026-03-01' ORDER BY Asin`)).toEqual([{ a: '', u: 0 }, { a: 'A1', u: 5 }]);
    expect(await sh.store.sharedFor(t.id)).toEqual([]);
  });

  it('shared: a file never overwrites a day Refunzo fetched itself after the file was made', async () => {
    const t = await seller();
    const a = ordersAmazon();
    const e = engine(a.handler, { downloads: a.downloads });
    salesOn(e, 'orders', { resyncDays: 0 }); // no re-fetch of recent days from Amazon in this test
    const id = '600000000000000000000003'; // made in 2021
    const doc = sharedDoc(3, { documentId: id, path: `/internal/v1/data/documents/${id}` });
    const sh = sharedOn(e, 'shared', { [doc.path]: ordersTsv(['o1', '2026-03-01T10:00:00+00:00', 'Shipped', 'Amazon.com', 'A1', '5', '20']) });
    await raw(`INSERT INTO SalesDaily (PersonTokenId, Day, Asin, Units, FetchedAt) VALUES (?, '2026-03-01', '', 0, '2026-03-03 10:00:00'), (?, '2026-03-01', 'A1', 9, NULL)`, [TOK.toLowerCase(), TOK.toLowerCase()]);
    await sh.store.addShared(t.id, doc);
    await planDay(e.d);
    await e.drain(400);
    expect(await note('salesSync')).toContain(`${id}: 0 days saved (5 units in the file), 1 fetched by Refunzo after the file was made kept`);
    expect(await raw(`SELECT Units u FROM SalesDaily WHERE Day = '2026-03-01' AND Asin = 'A1'`)).toEqual([{ u: 9 }]);
  });

  it('shared with no file waiting asks Amazon as before', async () => {
    await seller();
    const a = ordersAmazon();
    const e = engine(a.handler, { downloads: a.downloads });
    salesOn(e, 'orders');
    sharedOn(e, 'shared', {});
    await planDay(e.d);
    await e.drain(200);
    expect(a.requests()).toBe(13);
    expect(await note('salesSync')).toContain('shared files: none waiting, Amazon asked');
    expect(await units()).toEqual({ A1: 8, A2: 0 });
  });

  it('a shared file eStore Factory no longer has (410) is forgotten; a passing download error is tried again', async () => {
    const t = await seller();
    const a = ordersAmazon();
    const e = engine(a.handler, { downloads: a.downloads });
    salesOn(e, 'orders');
    const gone = sharedDoc(1), flaky = sharedDoc(2);
    const sh = sharedOn(e, 'compare', {
      [gone.path]: new Error('Response status code does not indicate success: 410 (Gone).'),
      [flaky.path]: new Error('No data received for 60 seconds: esf.example'),
    });
    await sh.store.addShared(t.id, gone);
    await sh.store.addShared(t.id, flaky);
    await planDay(e.d);
    await e.drain(200);
    expect((await sh.store.sharedFor(t.id)).map((x) => x.documentId)).toEqual([flaky.documentId]);
    expect(sh.fetched.filter((f) => f.url.endsWith(flaky.path)).length).toBe(3); // MAX_ATTEMPTS
    expect(await note('sharedOrders')).toContain('download failed');
  });

  // ---------------------------------------------------------------- ledger / reimbursement reports told to eStore Factory (ESF_SHARE_REFUNDS)
  const SF = '6f1c2d3e-4b5a-4c6d-8e9f-0a1b2c3d4e5f';
  it('tells eStore Factory about each ledger and reimbursement report of an eStore Factory customer, once', async () => {
    const t = await seller();
    await raw('UPDATE Persons SET SfUserId = ? WHERE Id = ?', [SF, t.personId]);
    const e = engine(healthyAmazon(), { downloads: fixtures() });
    const told: AnnouncedReport[] = [];
    e.d.announce = async (r) => { told.push(r); };
    await planDay(e.d);
    await e.drain(200);
    expect(told.map((r) => r.type).sort()).toEqual(['ledger_detail', 'ledger_summary', 'reimbursements']);
    for (const r of told) {
      expect(r).toMatchObject({ sfUserId: SF, region: 'NA', marketplaceId: 'ATVPDKIKX0DER' });
      expect(r.reportId).toBeTruthy();
      expect(r.reportDocumentId).toBeTruthy();
      expect(new Date(r.from).getTime()).toBeLessThan(new Date(r.to).getTime());
    }
    expect(await note('collectReport:LEDGER_SUMMARY')).toContain('shared with eStore Factory');
  });

  it('tells nothing about a Refunzo-only person', async () => {
    await seller();
    const e = engine(healthyAmazon(), { downloads: fixtures() });
    const told: AnnouncedReport[] = [];
    e.d.announce = async (r) => { told.push(r); };
    await planDay(e.d);
    await e.drain(200);
    expect(told).toEqual([]);
    expect(await note('collectReport:LEDGER_SUMMARY') ?? '').not.toContain('eStore Factory');
  });

  it('a refused announcement never fails the report', async () => {
    const t = await seller();
    await raw('UPDATE Persons SET SfUserId = ? WHERE Id = ?', [SF, t.personId]);
    const e = engine(healthyAmazon(), { downloads: fixtures() });
    e.d.announce = async () => { throw new Error('eStore Factory answered HTTP 503'); };
    await planDay(e.d);
    await e.drain(200);
    expect((await raw(`SELECT Status s FROM FetchTasks WHERE Stage = 'collectReport:LEDGER_SUMMARY'`))[0].s).toBe('done');
    expect(await note('collectReport:LEDGER_SUMMARY')).toContain('not shared with eStore Factory (eStore Factory answered HTTP 503)');
  });

  // ---------------------------------------------------------------- raw ledger / reimbursement lines kept for eStore Factory (ESF_KEEP_REPORT_ROWS)
  const keptSets = () => raw(`SELECT Id id, ReportType t, Status s, Header h, \`RowCount\` n FROM EsfReportSets ORDER BY ReportType, CreatedAt`);
  const keptLines = async (type: string) => (await raw(`SELECT r.Line l FROM EsfReportRows r JOIN EsfReportSets s ON s.Id = r.SetId
    WHERE s.ReportType = ? AND s.Status = 'current' ORDER BY r.Id`, [type])).map((r: { l: string }) => r.l);

  it('keeps each ledger and reimbursement report of an eStore Factory customer line by line, as Amazon sent it', async () => {
    const t = await seller();
    await raw('UPDATE Persons SET SfUserId = ? WHERE Id = ?', [SF, t.personId]);
    const e = engine(healthyAmazon(), { downloads: fixtures() });
    e.d.keepReportRows = true;
    await planDay(e.d);
    await e.drain(200);
    const sets = await keptSets();
    expect(sets.map((x: { t: string; s: string }) => `${x.t}:${x.s}`)).toEqual(['FBA_REIMB:current', 'LEDGER_DETAIL:current', 'LEDGER_SUMMARY:current']);
    expect(sets.find((x: { t: string }) => x.t === 'LEDGER_SUMMARY')).toMatchObject({ h: 'MSKU\tFNSKU\tASIN\tFound\tLost', n: 1 });
    expect(await keptLines('LEDGER_SUMMARY')).toEqual(['sku-1\tFN1\tA1\t1\t-6']);
    expect(await keptLines('FBA_REIMB')).toHaveLength(2);
    expect(await keptLines('LEDGER_DETAIL')).toEqual(['"2026-01-02T03:04:05+00:00"\t"ref1"\t"FN1"\t"A1"\t"-4"\t"0"\t"D"\t"SELLABLE"\t"US"']);
    expect(await note('collectReport:LEDGER_SUMMARY')).toContain('raw lines kept for eStore Factory');
    // the claim writers ran as before
    expect(await raw(`SELECT ASIN a, DiscrepancyUnits u FROM BackendDisposedInventory`)).toEqual([{ a: 'A1', u: 4 }]);
  });

  it('eStore Factory reads the kept lines back through POST /data/report-rows, paged, exactly as stored', async () => {
    const t = await seller();
    await raw('UPDATE Persons SET SfUserId = ? WHERE Id = ?', [SF, t.personId]);
    const e = engine(healthyAmazon(), { downloads: fixtures() });
    e.d.keepReportRows = true;
    await planDay(e.d);
    await e.drain(200);
    const page1 = await reportRowsFor(e.d.repos, { sfUserId: SF, type: 'reimbursements', sellerPartnerId: 'SP1', limit: 1 });
    expect(page1.set?.header).toContain('approval-date');
    expect(page1.lines).toHaveLength(1);
    const page2 = await reportRowsFor(e.d.repos, { sfUserId: SF, type: 'reimbursements', sellerPartnerId: 'SP1', setId: page1.set!.id, after: page1.next!, limit: 1 });
    expect([...page1.lines, ...page2.lines]).toEqual(await keptLines('FBA_REIMB'));
    const page3 = await reportRowsFor(e.d.repos, { sfUserId: SF, type: 'reimbursements', sellerPartnerId: 'SP1', setId: page1.set!.id, after: page2.next ?? 999, limit: 1 });
    expect(page3.lines).toEqual([]);
  });

  it('a big ledger kept in pieces has every line once; the next day replaces it, never duplicates', async () => {
    const t = await seller();
    await raw('UPDATE Persons SET SfUserId = ? WHERE Id = ?', [SF, t.personId]);
    const e = engine(healthyAmazon(), { downloads: fixtures() });
    e.d.keepReportRows = true;
    e.d.reportPieceBytes = 10;
    await planDay(e.d);
    await e.drain(200);
    const first = await keptLines('LEDGER_DETAIL');
    expect(first).toHaveLength(1);
    // the same report kept again (a re-run): one current set, same lines
    await raw(`UPDATE FetchTasks SET Status = 'pending', Attempts = 0, NotBefore = NULL WHERE Stage = 'collectReport:LEDGER_DETAIL'`);
    await e.drain(200);
    expect(await keptLines('LEDGER_DETAIL')).toEqual(first);
    const detail = (await keptSets()).filter((x: { t: string }) => x.t === 'LEDGER_DETAIL');
    expect(detail.map((x: { s: string }) => x.s).sort()).toEqual(['current', 'replaced']);
    expect((await raw(`SELECT COUNT(*) c FROM EsfReportRows r JOIN EsfReportSets s ON s.Id = r.SetId WHERE s.Status = 'replaced'`))[0].c).toBe(0);
  });

  it('keeps nothing for a Refunzo-only person, or with the switch off', async () => {
    await seller();
    const e = engine(healthyAmazon(), { downloads: fixtures() });
    e.d.keepReportRows = true;
    await planDay(e.d);
    await e.drain(200);
    expect(await keptSets()).toEqual([]);
  });

  it('a failed line write never fails the report and leaves no half set to read', async () => {
    const t = await seller();
    await raw('UPDATE Persons SET SfUserId = ? WHERE Id = ?', [SF, t.personId]);
    const e = engine(healthyAmazon(), { downloads: fixtures() });
    e.d.keepReportRows = true;
    const real = e.d.repos.esfReportRows.appendLines.bind(e.d.repos.esfReportRows);
    e.d.repos.esfReportRows.appendLines = async (id, lines) => { if (lines.some((l) => l.startsWith('sku-1\tFN1\tA1\t1'))) throw new Error('disk full'); return real(id, lines); };
    await planDay(e.d);
    await e.drain(200);
    expect((await raw(`SELECT Status s FROM FetchTasks WHERE Stage = 'collectReport:LEDGER_SUMMARY'`))[0].s).toBe('done');
    expect(await note('collectReport:LEDGER_SUMMARY')).toContain('raw lines not kept');
    expect((await keptSets()).filter((x: { t: string; s: string }) => x.t === 'LEDGER_SUMMARY' && x.s === 'current')).toEqual([]);
  });

  it('splitReportText: header, then lines without line ends or blanks', () => {
    expect(splitReportText('a\tb\r\n1\t2\r\n\r\n3\t4')).toEqual({ header: 'a\tb', lines: ['1\t2', '3\t4'] });
    expect(splitReportText('')).toEqual({ header: null, lines: [] });
  });

  // ---------------------------------------------------------------- fee estimate files eStore Factory shares (ESF_SHARED_FEES)
  const sharedFeesTsv = (fee1: string) => [
    ['sku', 'fnsku', 'asin', 'longest-side', 'median-side', 'shortest-side', 'unit-of-dimension', 'item-package-weight', 'unit-of-weight', 'estimated-fee-total', 'currency', 'sales-price'],
    ['sku-1', 'FN1', 'A1', '10', '8', '2', 'inches', '1', 'pounds', fee1, 'USD', '20'], ['sku-2', 'FN2', 'A2', '5', '5', '5', 'inches', '2', 'pounds', '3', 'USD', '10'],
  ].map((r) => r.join('\t')).join('\n');
  const feesDoc = (n: number) => sharedDoc(n, { type: 'fees', from: '2025-03-04T00:00:00.000Z', to: '2026-03-04T00:00:00.000Z' });
  const feePosts = (e: ReturnType<typeof engine>) => e.calls.filter((c) => c.method === 'POST' && (c.body as { reportType: string }).reportType === 'GET_FBA_ESTIMATED_FBA_FEES_TXT_DATA').length;

  it('fees shared: the newest waiting fees file is stored instead of asking Amazon, and the day goes on as usual', async () => {
    const t = await seller();
    const e = engine(healthyAmazon(), { downloads: fixtures() });
    const older = feesDoc(1), newer = feesDoc(2);
    const sh = sharedOn(e, 'shared', { [older.path]: sharedFeesTsv('9'), [newer.path]: sharedFeesTsv('7') });
    e.d.shared!.mode = 'own';
    e.d.shared!.fees = 'shared';
    await sh.store.addShared(t.id, older);
    await sh.store.addShared(t.id, { ...newer, to: '2026-03-04T00:00:01.000Z' });
    await planDay(e.d);
    await e.drain(200);
    expect(feePosts(e)).toBe(0);
    expect(await note('requestReport:FEES')).toBe('fees file shared by eStore Factory: Amazon not asked');
    expect(await note('collectReport:FEES')).toBe(`fees file ${newer.documentId} shared by eStore Factory: Amazon not asked`);
    expect((await raw("SELECT Fees f, UnitsSold u FROM FeeProtector WHERE ASIN = 'A1'"))[0]).toEqual({ f: 7, u: 12 });
    expect(await sh.store.sharedFor(t.id)).toEqual([]); // the older file is dropped too
    expect((await raw(`SELECT Status s FROM FetchTasks WHERE Stage = 'backendFees'`))[0].s).toBe('done');
  });

  it('fees shared: a seller whose shipments Amazon refused is still asked for the report, so "no access" is found', async () => {
    const t = await seller();
    const e = engine((r) => (r.resource === '/fba/inbound/v0/shipments' || r.method === 'POST' ? { status: 403 } : undefined));
    const doc = feesDoc(1);
    const sh = sharedOn(e, 'shared', { [doc.path]: sharedFeesTsv('7') });
    e.d.shared!.mode = 'own';
    e.d.shared!.fees = 'shared';
    await sh.store.addShared(t.id, doc);
    await planDay(e.d);
    await e.drain(200);
    expect((await k.repos.fetch.noAccessSellers()).map((s) => s.personTokenId)).toEqual([TOK.toLowerCase()]);
  });

  it('fees shared with no file waiting, or a file that cannot be downloaded, asks Amazon as before', async () => {
    const t = await seller();
    const e = engine(healthyAmazon(), { downloads: fixtures() });
    const gone = feesDoc(1);
    const sh = sharedOn(e, 'shared', { [gone.path]: new Error('Response status code does not indicate success: 410 (Gone).') });
    e.d.shared!.mode = 'own';
    e.d.shared!.fees = 'shared';
    await sh.store.addShared(t.id, gone);
    await planDay(e.d);
    await e.drain(200);
    expect(feePosts(e)).toBe(1);
    expect((await raw("SELECT Fees f FROM FeeProtector WHERE ASIN = 'A1'"))[0]).toEqual({ f: 4 });
    expect(await sh.store.sharedFor(t.id)).toEqual([]);
  });

  it('fees compare: Amazon is still asked and stored; the shared file is compared SKU by SKU, written nowhere', async () => {
    const t = await seller();
    const e = engine(healthyAmazon(), { downloads: fixtures() });
    const doc = feesDoc(1);
    const sh = sharedOn(e, 'compare', { [doc.path]: sharedFeesTsv('7') });
    e.d.shared!.mode = 'own';
    e.d.shared!.fees = 'compare';
    await sh.store.addShared(t.id, doc);
    await planDay(e.d);
    await e.drain(200);
    expect(feePosts(e)).toBe(1);
    expect(await note('collectReport:FEES')).toBe(`fees compare ${doc.documentId}: 2 SKUs in both, 0 only in shared, 0 only in Refunzo, 1 fees differ (sku-1 fee shared 7 own 4)`);
    expect((await raw("SELECT Fees f FROM FeeProtector WHERE ASIN = 'A1'"))[0]).toEqual({ f: 4 });
  });

  it('an EMPTY report document is "no data": done, no error, not on the review list, and the day goes on', async () => {
    await seller();
    const docs = { ...fixtures(), 'https://s3/detail': Buffer.alloc(0), 'https://s3/fees': gzipSync(Buffer.from('')), 'https://s3/fba': gzipSync(Buffer.from('  \r\n')) };
    const e = engine(healthyAmazon(), { downloads: docs });
    await planDay(e.d);
    await e.drain();
    const notes = await raw(`SELECT Stage, Status, Error FROM FetchTasks WHERE Stage IN ('collectReport:LEDGER_DETAIL', 'collectReport:FEES', 'collectReport:FBA_REIMB') ORDER BY Stage`);
    expect(notes).toEqual(['collectReport:FBA_REIMB', 'collectReport:FEES', 'collectReport:LEDGER_DETAIL'].map((Stage) => ({ Stage, Status: 'done', Error: 'empty report: Amazon has no data for this period' })));
    expect(await k.repos.fetch.reportsNeedingReview('2026-03-04')).toEqual([]);
    expect((await raw(`SELECT COUNT(*) n FROM ReportRequests WHERE ReportType IN ('LEDGER_DETAIL', 'FEES', 'FBA_REIMB') AND StoredAt IS NOT NULL AND Error IS NULL`))[0].n).toBe(3);
    expect((await raw(`SELECT Status s FROM FetchTasks WHERE Stage = 'backendFees'`))[0].s).toBe('done');
  });

  it('an Ireland seller (Region "IE", as the database stores it) imports its reports without a currency error', async () => {
    await seller(1, { region: 'IE' });
    const e = engine(healthyAmazon(), { downloads: fixtures() });
    e.d.regions = async () => [newAmazonRegionViewModel({ region: 'IE', apiEndpoint: 'https://sp.example', marketPlaceId: 'A28R8C7NBKEWEA', requestSignedBy: 'EU' })];
    await planDay(e.d);
    await e.drain();
    const withProblems = await raw(`SELECT Stage, Error FROM FetchTasks WHERE Error LIKE 'stored with problems%'`);
    expect(withProblems).toEqual([]);
    expect((await raw(`SELECT COUNT(*) n FROM FetchTasks WHERE Stage LIKE 'collectReport:%' AND Status = 'done'`))[0].n).toBe(7); // the seven reports but the storage fee one (not before the 8th)
  });

  it('a seller still busy from an earlier run is not planned again', async () => {
    await seller();
    const e = engine(() => undefined);
    await planDay(e.d);
    k.clock.now = new Date('2026-03-05T00:00:05Z');
    expect((await planDay(e.d))!).toMatchObject({ sellers: 0, skippedOpenWork: 1 });
  });
});
