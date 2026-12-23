/**
 * The list endpoints answer a page when asked with `?page=`, and exactly as before (the whole list, a bare array) without it. A page is a slice of that same list.
 * Real MySQL (TEST_MYSQL_URL), the list cache on an in-memory store.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/http/app.js';
import { EmailService } from '../../src/services/emailService.js';
import { MemoryOtpStore } from '../../src/services/otpStore.js';
import { MemoryRateLimiter } from '../../src/http/rateLimit.js';
import { EmailCommon, type EmailTransport, type OutgoingEmail } from '../../src/integrations/ses.js';
import type { LwaClient } from '../../src/integrations/lwa.js';
import type { StripeApi } from '../../src/integrations/stripeGateway.js';
import { loadEnv } from '../../src/config/env.js';
import { newAllShipments, newAmazonRegions, newBackendShipments, newFeeProtector, newListingItems, newShipmentItems, newTickets } from '../../src/db/schema/entities.js';
import { GridCache, MemoryCacheStore } from '../../src/cache/gridCache.js';
import { setWriteObserver } from '../../src/cache/writeObserver.js';
import { TEST_MYSQL_URL } from '../db/testDb.js';
import { createKit, uid, U, type Kit } from '../repositories/kit.js';

const env = loadEnv({
  DB_HOST: 'x', DB_USER: 'x', DB_PASSWORD: '', DB_NAME: 'x', REDIS_URL: 'redis://x', SESSION_SECRET: 's', AES_KEY: 'k'.repeat(24), AES_IV: 'i'.repeat(16),
  IS_EMAIL_SEND: 'true', EMAIL_TOGGLE_SendVerifyEmail: 'true',
});
class FakeTransport implements EmailTransport { sent: OutgoingEmail[] = []; async send(m: OutgoingEmail) { this.sent.push(m); } }

describe.skipIf(!TEST_MYSQL_URL)('paged list endpoints (real MySQL)', () => {
  let k: Kit;
  let transport: FakeTransport, store: MemoryCacheStore, cache: GridCache;
  let app: ReturnType<typeof createApp>;
  beforeAll(async () => { k = await createKit(); });
  afterAll(async () => { setWriteObserver(null); await k?.t.drop(); });
  beforeEach(async () => {
    await k.reset();
    transport = new FakeTransport();
    store = new MemoryCacheStore();
    cache = new GridCache(store);
    setWriteObserver(cache);
    const otp = new MemoryOtpStore();
    const stripe: StripeApi = { createCustomer: async () => ({ id: 'c' }), getPaymentIntent: async () => ({ paymentMethodId: null }), getPaymentMethod: async () => null, attachPaymentMethod: async () => undefined, createPaymentIntent: async () => ({ clientSecret: 's' }) };
    const lwa: LwaClient = { getAccessToken: async () => ({ accessToken: 'a', refreshToken: 'r' }) };
    app = createApp({
      env, repos: k.repos, otp, lwa, stripe, limiter: new MemoryRateLimiter(), now: () => k.clock.now, lwaCredentials: { clientId: 'c', clientSecret: 's' }, cache,
      email: new EmailService({ repos: k.repos, env, common: new EmailCommon(transport, env) }),
    }, { sessionSecret: 's' });
    await k.generic('amazonRegions').insert(newAmazonRegions({ id: uid(), region: 'USA', visibleName: 'United States', sellerCentralUrl: 'https://sellercentral.amazon.com', apiEndpoint: 'x', marketPlaceId: 'M', requestSignedBy: 'NA' }), uid());
  });

  const BASE = '/app/api';
  /** a signed-up, signed-in customer; returns the agent and the person id */
  async function customer(email: string) {
    const a = request.agent(app);
    await a.post(`${BASE}/Authentication/Send/VerifyEmail`).send({ email }).expect(200);
    const mail = [...transport.sent].reverse().find((m) => m.toAddresses[0]!.includes(email))!;
    await a.post(`${BASE}/Authentication/Person/VerifyEmailOTP`).send({ email, otp: Number(/class='pin'>(\d{6})</.exec(mail.html)![1]) }).expect(200);
    const id = (await a.post(`${BASE}/Authentication/account/create`).send({ name: 'jane doe', email, password: 'S3cret!xy', countryCode: '+1', mobileNumber: '555' }).expect(200)).body as string;
    return { a, id };
  }
  const T1 = U(901), T2 = U(902);
  async function seedShipments(personId: string, n = 12) {
    for (let i = 1; i <= n; i++) {
      const sid = `S${String(i).padStart(2, '0')}`;
      await k.repos.allShipments.insert(newAllShipments({ id: uid(), personId, region: 'USA', personTokenId: i % 3 === 0 ? T2 : T1, shipmentId: sid, shipmentName: `Ship ${i % 4 === 0 ? 'Äpfel' : 'name'} ${i}`, shipmentStatus: 'CLOSED', fromAddressCity: 'A', fromAddressState: 'B', destinationCentreId: 'DC' }), personId);
      await k.repos.shipmentItems.insert(newShipmentItems({ id: uid(), personId, region: 'USA', personTokenId: i % 3 === 0 ? T2 : T1, shipmentId: sid, sellerSKU: `k${i}`, fulfillmentNetworkSKU: `f${i}`, quantityShipped: 10 + (i % 5), quantityReceived: 10 }), personId);
    }
  }
  type Row = { shipmentId: string; personTokenId: string; shipmentName: string; highlightColor: number; allShipmentId: string };
  const paged = (a: ReturnType<typeof request.agent>, path: string, qs = '') => a.get(`${BASE}/${path}?${qs}`);

  it('without `page` the answer is the whole list as a bare array, exactly as before; with `page` it is an object with a slice of that same list', async () => {
    const { a, id } = await customer('a@x.com');
    await seedShipments(id);
    const all = (await a.get(`${BASE}/Shipment/load/grid`).expect(200)).body as Row[];
    expect(Array.isArray(all)).toBe(true);
    expect(all).toHaveLength(12);
    const p1 = (await paged(a, 'Shipment/load/grid', 'page=1&pageSize=5').expect(200)).body;
    expect(p1).toMatchObject({ total: 12, unfiltered: 12, page: 1, pageSize: 5 });
    expect(p1.rows).toEqual(all.slice(0, 5));
    const p3 = (await paged(a, 'Shipment/load/grid', 'page=3&pageSize=5').expect(200)).body;
    expect(p3.rows).toEqual(all.slice(10, 12));
    // a page past the end is clamped to the last page, which the answer says
    const far = (await paged(a, 'Shipment/load/grid', 'page=99&pageSize=5').expect(200)).body;
    expect(far).toMatchObject({ page: 3, total: 12 });
    expect(far.rows).toEqual(all.slice(10, 12));
  });

  it('seller filter, search, column filter and sort give what the browser grid gives', async () => {
    const { a, id } = await customer('b@x.com');
    await seedShipments(id);
    const all = (await a.get(`${BASE}/Shipment/load/grid`).expect(200)).body as Row[];
    const t2 = all.filter((r) => r.personTokenId === T2);
    const byToken = (await paged(a, 'Shipment/load/grid', `page=1&pageSize=25&token=${T2.toUpperCase()}`).expect(200)).body;
    expect(byToken).toMatchObject({ total: t2.length, unfiltered: t2.length });
    expect(byToken.rows).toEqual(t2);
    const search = (await paged(a, 'Shipment/load/grid', 'page=1&pageSize=25&search=%C3%A4pfel').expect(200)).body; // "äpfel": case-insensitive, accent-sensitive
    expect(search.rows.map((r: Row) => r.shipmentName).every((n: string) => /Äpfel/.test(n))).toBe(true);
    expect(search.total).toBe(all.filter((r) => /äpfel/i.test(r.shipmentName)).length);
    const filtered = (await paged(a, 'Shipment/load/grid', 'page=1&pageSize=25&f.ShipmentId=S1').expect(200)).body; // S10 S11 S12 contain "S1"
    expect(filtered.rows.map((r: Row) => r.shipmentId).sort()).toEqual(['S10', 'S11', 'S12']);
    const sorted = (await paged(a, 'Shipment/load/grid', 'page=1&pageSize=5&sort=ShipmentId&dir=desc').expect(200)).body;
    expect(sorted.rows.map((r: Row) => r.shipmentId)).toEqual(['S12', 'S11', 'S10', 'S09', 'S08']);
    expect(sorted.unfiltered).toBe(12);
  });

  it('the shared date range: rows inside it and rows without a date stay; half a range is a 400', async () => {
    const { a, id } = await customer('dates@x.com');
    await seedShipments(id, 3); // names without a date: always shown
    const ship = async (name: string, region: string) => {
      const sid = `D-${name.length}-${region}`;
      await k.repos.allShipments.insert(newAllShipments({ id: uid(), personId: id, region, personTokenId: T1, shipmentId: sid, shipmentName: name, shipmentStatus: 'CLOSED', fromAddressCity: 'A', fromAddressState: 'B', destinationCentreId: 'DC' }), id);
      await k.repos.shipmentItems.insert(newShipmentItems({ id: uid(), personId: id, region, personTokenId: T1, shipmentId: sid, sellerSKU: 'k', fulfillmentNetworkSKU: 'f', quantityShipped: 1, quantityReceived: 1 }), id);
    };
    await ship('FBA STA (03/10/2026 12:00)-A', 'USA'); // 10 March 2026
    await ship('FBA STA (01/05/2025 12:00)-AB', 'USA'); // 5 January 2025
    const all = (await paged(a, 'Shipment/load/grid', 'page=1&pageSize=25').expect(200)).body;
    expect(all.total).toBe(5);
    const march = (await paged(a, 'Shipment/load/grid', 'page=1&pageSize=25&from=2026-03-01&to=2026-03-31').expect(200)).body;
    expect(march).toMatchObject({ total: 4, unfiltered: 4 });
    expect(march.rows.map((r: Row) => r.shipmentName)).not.toContain('FBA STA (01/05/2025 12:00)-AB');

    // cases: the day the case was last saved; a case never saved stays
    const caseRow = (caseId: string, saved: string | null) => newBackendShipments({ id: uid(), personId: id, personTokenId: T1, region: 'USA', shipmentId: caseId, caseId, caseStatus: 'Open', caseLastSavedOn: saved ? new Date(saved) : null });
    for (const r of [caseRow('C-MAR', '2026-03-05T10:00:00Z'), caseRow('C-JAN', '2026-01-05T10:00:00Z'), caseRow('C-NONE', null)]) await k.repos.backendShipments.insert(r, id);
    const cases = (await paged(a, 'Reports/grid/cases', 'page=1&pageSize=25&from=2026-03-01&to=2026-03-31').expect(200)).body;
    expect(cases.rows.map((r: { caseId: string }) => r.caseId).sort()).toEqual(['C-MAR', 'C-NONE']);
    expect((await paged(a, 'Reports/grid/cases', 'page=1&pageSize=25').expect(200)).body.total).toBe(3);

    // tickets: the day they were created
    for (const [n, day] of [['T-FEB', '2026-02-10'], ['T-MAR', '2026-03-10']] as const) {
      k.clock.now = new Date(`${day}T10:00:00Z`);
      await k.repos.tickets.insert(newTickets({ id: uid(), personId: id, ticketSubject: n, status: 'OPEN', isArchivedByUser: false, isArchivedByAdmin: false, createdOn: new Date(`${day}T10:00:00Z`) }), id);
    }
    const tickets = (await paged(a, 'Ticket/my/active', 'page=1&pageSize=25&from=2026-03-01&to=2026-03-31').expect(200)).body;
    expect(tickets.rows.map((r: { ticketSubject: string }) => r.ticketSubject)).toEqual(['T-MAR']);

    for (const qs of ['from=2026-03-01', 'to=2026-03-01', 'from=2026-02-30&to=2026-03-01', 'from=2026-03-02&to=2026-03-01']) {
      await paged(a, 'Shipment/load/grid', `page=1&${qs}`).expect(400);
      await paged(a, 'Reports/grid/cases', `page=1&${qs}`).expect(400);
    }
  });

  it('bad query parameters are refused with 400 (nothing is guessed)', async () => {
    const { a } = await customer('c@x.com');
    for (const qs of ['page=0', 'page=abc', 'page=1&pageSize=7', 'page=1&sort=Nope', 'page=1&sort=HighlightColor&dir=up', 'page=1&f.Nope=x', 'page=1&search=' + 'x'.repeat(201), 'page=1&page=2']) {
      await paged(a, 'Shipment/load/grid', qs).expect(400);
    }
    await paged(a, 'Reports/grid/cases', 'page=1&sort=Id').expect(400); // the Action column cannot be sorted
    await request(app).get(`${BASE}/Shipment/load/grid?page=1`).expect(401); // still needs a session
  });

  it('Fee Protector: Amazon rows only, Money Lost taken from the paired Actual row, and the related rows of the shown page come along', async () => {
    const { a, id } = await customer('d@x.com');
    const fee = (over = {}) => newFeeProtector({ id: uid(), personId: id, personTokenId: T1, region: 'USA', sku: 's', fnSKU: 'f1', asin: 'A1', feeProtectorType: 'Amazon', category: 'Other', longest: 10, median: 8, shortest: 2, dimensionUnits: 'inches', weight: 16, weightUnits: 'ounces', fees: 5, feesCurrency: 'USD', unitsSold: 10, moneyLost: 0, ...over });
    const rows = [fee({ asin: 'A1', fnSKU: 'f1' }), fee({ asin: 'A1', fnSKU: 'f1', feeProtectorType: 'Actual', moneyLost: 1234.5 }), fee({ asin: 'A2', fnSKU: 'f2' }), fee({ asin: 'A3', fnSKU: 'f3' })];
    await k.repos.feeProtector.insertRange(rows, id);
    for (const r of rows.filter((x) => x.feeProtectorType === 'Amazon')) await k.repos.listingItems.insert(newListingItems({ id: uid(), personId: id, personTokenId: T1, region: 'USA', shipmentId: 'S', sku: r.sku, fnSKU: r.fnSKU, asin: r.asin, itemName: `Item ${r.asin}`, base64ImageUrl: 'x.jpg', itemCreated: new Date('2026-01-01'), itemLastUpdated: new Date('2026-01-02') }), id);
    const legacy = (await a.get(`${BASE}/Fee/fees/grid`).expect(200)).body as Record<string, unknown>[];
    expect(legacy).toHaveLength(4); // the legacy list still holds the Actual row, with moneyLost as stored
    const res = (await paged(a, 'Fee/fees/grid', 'page=1&pageSize=5&sort=Title&dir=asc').expect(200)).body;
    expect(res).toMatchObject({ total: 3, unfiltered: 3 });
    expect(res.rows.map((r: { asin: string }) => r.asin)).toEqual(['A1', 'A2', 'A3']);
    expect(res.rows[0].moneyLost).toBe(1234.5); // recomputed from the Actual row of the pair
    expect(res.rows[1].moneyLost).toBe(0);
    expect(res.related.map((r: { asin: string; feeType: string }) => `${r.asin}/${r.feeType}`).sort()).toEqual(['A1/Actual', 'A1/Amazon', 'A2/Amazon', 'A3/Amazon']);
    // the summary describes the products behind the page (A1 has an Actual row; its money lost is 1234.5 over 10 units sold; currency USD), not the filtered page
    expect(res.summary).toEqual({ products: 3, withActual: 1, overcharged: 1, moneyLostByCurrency: { USD: 1234.5 } });
    const one = (await paged(a, 'Fee/fees/grid', 'page=1&pageSize=5&f.Title=a2').expect(200)).body;
    expect(one.summary.products).toBe(3);
    expect(one.rows.map((r: { asin: string }) => r.asin)).toEqual(['A2']);
    expect(one.related.map((r: { asin: string }) => r.asin)).toEqual(['A2']);
  });

  describe('the 30-minute cache', () => {
    it('serves the second request from the cache, and a write through the app is visible at once', async () => {
      const { a, id } = await customer('e@x.com');
      await seedShipments(id, 6);
      const first = (await paged(a, 'Shipment/load/grid', 'page=1&pageSize=25').expect(200)).body;
      expect(cache.stats).toMatchObject({ hits: 0, misses: 1 });
      await paged(a, 'Shipment/load/grid', 'page=1&pageSize=5&sort=ShipmentId').expect(200);
      expect(cache.stats).toMatchObject({ hits: 1, misses: 1 });
      // the customer colours a row: the very next page shows it
      const target = (first.rows as Row[])[0]!;
      await a.post(`${BASE}/Shipment/highlight/${target.allShipmentId}/3`).send({}).expect(200);
      const after = (await paged(a, 'Shipment/load/grid', 'page=1&pageSize=25').expect(200)).body;
      expect(after.rows.find((r: Row) => r.allShipmentId === target.allShipmentId).highlightColor).toBe(3);
      expect(cache.stats.misses).toBe(2);
    });

    it('a write made by anything that goes through the repositories (the worker, an import) invalidates too, but only for that person', async () => {
      const A = await customer('f@x.com'), B = await customer('g@x.com');
      await seedShipments(A.id, 3); await seedShipments(B.id, 3);
      await paged(A.a, 'Shipment/load/grid', 'page=1').expect(200);
      await paged(B.a, 'Shipment/load/grid', 'page=1').expect(200);
      expect(cache.stats.misses).toBe(2);
      // A's data is imported
      await k.repos.allShipments.insert(newAllShipments({ id: uid(), personId: A.id, region: 'USA', personTokenId: T1, shipmentId: 'NEW', shipmentName: 'new', shipmentStatus: 'CLOSED' }), A.id);
      const a2 = (await paged(A.a, 'Shipment/load/grid', 'page=1&pageSize=25').expect(200)).body;
      expect(a2.total).toBe(4);
      expect(cache.stats.misses).toBe(3); // A recomputed
      await paged(B.a, 'Shipment/load/grid', 'page=1').expect(200);
      expect(cache.stats.misses).toBe(3); // B still served from the cache
      expect(cache.stats.hits).toBe(1);
    });

    it('a customer never gets another customer\'s cached list', async () => {
      const A = await customer('h@x.com'), B = await customer('i@x.com');
      await seedShipments(A.id, 4);
      const a = (await paged(A.a, 'Shipment/load/grid', 'page=1').expect(200)).body;
      const b = (await paged(B.a, 'Shipment/load/grid', 'page=1').expect(200)).body;
      expect(a.total).toBe(4);
      expect(b.total).toBe(0);
    });

    it('with the cache down every list is still correct (computed live)', async () => {
      const { a, id } = await customer('j@x.com');
      await seedShipments(id, 5);
      store.fail = true;
      const res = (await paged(a, 'Shipment/load/grid', 'page=1&pageSize=25').expect(200)).body;
      expect(res.total).toBe(5);
      expect(cache.stats.errors).toBeGreaterThan(0);
    });

    it('Notifications and Tickets are paged but never cached (real-time tables)', async () => {
      const { a, id } = await customer('k@x.com');
      for (let i = 0; i < 7; i++) await k.repos.tickets.insert(newTickets({ id: uid(), personId: id, ticketSubject: `T${i}`, status: 'OPEN', isArchivedByUser: false, isArchivedByAdmin: false, createdOn: new Date(`2026-03-0${i + 1}T10:00:00Z`) }), id);
      const res = (await paged(a, 'Ticket/my/active', 'page=1&pageSize=5').expect(200)).body;
      expect(res).toMatchObject({ total: 7, unfiltered: 7, page: 1 });
      expect(res.rows).toHaveLength(5);
      expect((await paged(a, 'Ticket/my/archived', 'page=1').expect(200)).body).toMatchObject({ total: 0, rows: [] });
      expect(cache.stats).toMatchObject({ hits: 0, misses: 0 });
    });
  });
});
