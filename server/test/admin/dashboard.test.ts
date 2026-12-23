import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TEST_MYSQL_URL } from '../db/testDb.js';
import * as E from '../../src/db/schema/entities.js';
import { createKit, uid, type Kit } from '../repositories/kit.js';
import { ADMIN_BASE, makeApps, type Apps } from './harness.js';
import { newPersons } from '../../src/db/schema/entities.js';

const D = `${ADMIN_BASE}/Dashboard/data`;
const range = { startDate: '2026-03-01T00:00:00', endDate: '2026-04-30T23:59:00' };

describe.skipIf(!TEST_MYSQL_URL)('admin API: dashboard (real MySQL, hand-computed figures)', () => {
  let k: Kit, x: Apps;
  const A = uid(), B = uid(), A1 = uid(), A2 = uid(), B1 = uid();
  beforeAll(async () => { k = await createKit(); });
  afterAll(async () => { await k?.t.drop(); });

  const put = async (table: Parameters<Kit['generic']>[0], make: (o: object) => unknown, personId: string, tokenId: string, o: { expected?: number | null; reimbursed?: number | null; caseId?: string; status?: string | null; saved?: string | null; created?: string; active?: boolean; name?: string }) => {
    k.clock.now = new Date(o.created ?? '2026-03-10T12:00:00Z');
    const row = make({
      id: uid(), personId, personTokenId: tokenId, region: 'USA', shipmentId: 'S', ...(o.name ? { shipmentName: o.name } : {}), expectedAmount: o.expected ?? null, reimbursedAmount: o.reimbursed ?? null,
      caseId: o.caseId ?? null, caseStatus: o.status ?? null, caseLastSavedOn: o.saved ? new Date(o.saved) : null,
    }) as { isActive: boolean };
    await k.generic(table).insert(row as never, personId);
    if (o.active === false) { row.isActive = false; await k.generic(table).update(row as never, personId); }
  };

  beforeEach(async () => {
    await k.reset(); x = makeApps(k);
    // client A, merchant A1
    await put('backendShipments', (o) => E.newBackendShipments(o), A, A1, { expected: 10.5, reimbursed: 2.5, caseId: 'C1', status: 'Open', saved: '2026-03-12T10:00:00Z', name: 'FBA STA (03/10/2026 12:00)-TCY1' });
    await put('backendLostInventory', (o) => E.newBackendLostInventory(o as never), A, A1, { expected: 2.5 });
    await put('backendFees', (o) => E.newBackendFees(o as never), A, A1, { expected: 7, reimbursed: 4, caseId: 'C2', status: 'Resolved', saved: '2026-04-02T10:00:00Z' });
    // client A, merchant A2
    await put('backendUnderpaid', (o) => E.newBackendUnderpaid(o as never), A, A2, { expected: 3.5, reimbursed: 1, caseId: 'C3', status: 'Open', saved: '2026-03-20T10:00:00Z' });
    // client B, merchant B1 (+ a lower-case status)
    await put('backendDamagedInventory', (o) => E.newBackendDamagedInventory(o as never), B, B1, { expected: 100, reimbursed: 50, caseId: 'C4', status: 'Open', saved: '2026-03-15T10:00:00Z' });
    await put('backendMissingInventory', (o) => E.newBackendMissingInventory(o as never), B, B1, { expected: null, reimbursed: null, caseId: '   ', status: 'open', saved: '2026-03-05T10:00:00Z' });
    // never counted: inactive; happened before the range (the date in its name); saved after the range (its case figures are out, it has no expected amount); negative expected
    await put('backendShipments', (o) => E.newBackendShipments(o), A, A1, { expected: 999, reimbursed: 999, caseId: 'X1', status: 'Open', saved: '2026-03-12T10:00:00Z', active: false });
    await put('backendShipments', (o) => E.newBackendShipments(o), A, A1, { expected: 888, name: 'FBA STA (02/28/2026 10:00)-TCY1' });
    await put('backendShipments', (o) => E.newBackendShipments(o), A, A1, { expected: null, reimbursed: 777, caseId: 'X2', status: 'Open', saved: '2026-05-02T10:00:00Z' });
    await put('backendShipments', (o) => E.newBackendShipments(o), A, A1, { expected: -5, name: 'FBA STA (03/11/2026 10:00)-TCY1' });
  });

  const ask = async (body: Record<string, unknown>) => (await (await x.loginAdmin()).agent.post(D).send({ ...range, ...body }).expect(200)).body as Record<string, unknown>;

  it('needs an admin session', async () => {
    await x.adminAgent().post(D).send(range).expect(401);
    const c = await x.loginCustomer();
    await c.agent.post(D).send(range).expect(401);
    await (await x.loginAdmin()).agent.get(D).expect(404);
  });

  it('one client + one merchant', async () => {
    const d = await ask({ personId: A, personTokenId: A1 });
    expect(d.expectedRefund).toEqual({ shipments: 10, lost: 2, damaged: 0, disposed: 0, missing: 0, underpaid: 0, fee: 7, other: 0, total: 19 }); // 10.5 -> 10, 2.5 -> 2 (banker's rounding)
    expect(d).toMatchObject({ openCases: 2, totalReimbursements: 6, totalCases: 2, averageSuccessRatio: 0 }); // 2.5 + 4 = 6.5 -> 6 (X2 was saved after the range);
    // open: C1 and X2 (still open, whatever the range: QUIRKS 19, 2026-12-23)
    expect(d.chartLables).toEqual(['Mar, 2026', 'Apr, 2026']);
    expect(d.chartDataPoints).toEqual([2.5, 4]);
  });

  it('one client, all merchants', async () => {
    const d = await ask({ personId: A, personTokenId: null });
    expect(d.expectedRefund).toEqual({ shipments: 10, lost: 2, damaged: 0, disposed: 0, missing: 0, underpaid: 4, fee: 7, other: 0, total: 23 }); // 3.5 -> 4
    expect(d).toMatchObject({ openCases: 3, totalReimbursements: 8, totalCases: 3 }); // 7.5 -> 8; open: C1, X2, C3
    expect(d.chartDataPoints).toEqual([3.5, 4]);
  });

  it('a merchant id without a client id means that merchant (fix ADMIN_QUIRKS 24: it used to mean everybody)', async () => {
    for (const body of [{ personId: '00000000-0000-0000-0000-000000000000', personTokenId: A1 }, { personId: null, personTokenId: A1 }]) {
      const d = await ask(body);
      expect(d.expectedRefund).toEqual({ shipments: 10, lost: 2, damaged: 0, disposed: 0, missing: 0, underpaid: 0, fee: 7, other: 0, total: 19 });
      expect(d).toMatchObject({ openCases: 2, totalReimbursements: 6, totalCases: 2 });
    }
    expect(await ask({ personId: null, personTokenId: '99999999-0000-4000-8000-000000000000' })).toMatchObject({ expectedRefund: { total: 0 }, openCases: 0 }); // unknown merchant
  });

  it('all clients; the zero Guid counts as "not given"', async () => {
    for (const body of [{ personId: null, personTokenId: null }, { personId: '00000000-0000-0000-0000-000000000000', personTokenId: '00000000-0000-0000-0000-000000000000' }]) {
      const d = await ask(body);
      expect(d.expectedRefund).toEqual({ shipments: 10, lost: 2, damaged: 100, disposed: 0, missing: 0, underpaid: 4, fee: 7, other: 0, total: 123 });
      expect(d).toMatchObject({ openCases: 5, totalReimbursements: 58, totalCases: 4 }); // status "open" counts; blank case id is no case; X2 is open whatever the range (QUIRKS 19, 2026-12-23); 57.5 -> 58
      expect(d.chartLables).toEqual(['Mar, 2026', 'Apr, 2026']);
      expect(d.chartDataPoints).toEqual([53.5, 4]);
    }
  });

  it('another client / merchant sees only its own rows; an empty range gives zeros', async () => {
    expect(await ask({ personId: B, personTokenId: B1 })).toMatchObject({ expectedRefund: { damaged: 100, total: 100 }, openCases: 2, totalReimbursements: 50, totalCases: 1 });
    expect(await ask({ personId: B, personTokenId: A1 })).toMatchObject({ expectedRefund: { total: 0 }, openCases: 0, totalReimbursements: 0, totalCases: 0 });
    // a range where nothing happened: no cases, and only the open balances (lost inventory and fees have no day, so they count in every window);
    // open cases are the ones open now, whatever the range (QUIRKS 19, 2026-12-23)
    const none = await ask({ personId: A, personTokenId: A1, startDate: '2030-01-01T00:00:00', endDate: '2030-01-31T00:00:00' });
    expect(none).toMatchObject({ expectedRefund: { shipments: 0, lost: 2, fee: 7, total: 9 }, openCases: 2, totalReimbursements: 0, totalCases: 0, chartLables: ['Jan, 2030'], chartDataPoints: [0] });
  });

  it('date edges are inclusive and the chart counts only saves inside the chosen days', async () => {
    const d = await ask({ personId: A, personTokenId: A1, startDate: '2026-03-12T10:00:00', endDate: '2026-04-02T10:00:00' });
    expect(d).toMatchObject({ openCases: 2, totalReimbursements: 6, totalCases: 2 }); // both saves sit exactly on the edges; open cases ignore the range
    expect(d.chartDataPoints).toEqual([2.5, 4]); // both saves sit exactly on the edges and count
    expect(d.expectedRefund).toMatchObject({ shipments: 0, lost: 2, fee: 7, total: 9 }); // the shipment happened 2026-03-10, before this range; lost and fees always count
    const narrow = await ask({ personId: A, personTokenId: A1, startDate: '2026-03-12T10:01:00', endDate: '2026-04-02T09:59:00' });
    expect(narrow).toMatchObject({ openCases: 2, totalReimbursements: 0, totalCases: 0, chartDataPoints: [0, 0] });
  });

  it('All time (no dates): every case and reimbursement; the chart runs from the first month with a save', async () => {
    const d = await ask({ personId: A, personTokenId: A1, startDate: null, endDate: null });
    // 2.5 + 4 + 777 = 783.5 -> 784 (half to even); cases C1, C2, X2; every claim counts (888 + 10.5 shipments; -5 is never counted)
    expect(d).toMatchObject({ openCases: 2, totalReimbursements: 784, totalCases: 3 });
    expect(d.expectedRefund).toMatchObject({ shipments: 898, lost: 2, fee: 7, total: 907 });
    // first save March, last save May (after the clock's March): March to May
    expect(d.chartLables).toEqual(['Mar, 2026', 'Apr, 2026', 'May, 2026']);
    expect(d.chartDataPoints).toEqual([2.5, 4, 777]);
    // nobody's rows: just the current month
    const none = await ask({ personId: uid(), personTokenId: null, startDate: null, endDate: null });
    expect(none).toMatchObject({ openCases: 0, totalReimbursements: 0, totalCases: 0, chartLables: ['Mar, 2026'], chartDataPoints: [0] });
  });

  it('a case that was never saved counts in every range, but has no month on the chart', async () => {
    await put('backendShipments', (o) => E.newBackendShipments(o), A, A1, { reimbursed: 30, caseId: 'U1', status: 'Resolved' });
    const d = await ask({ personId: A, personTokenId: A1 });
    expect(d).toMatchObject({ totalReimbursements: 36, totalCases: 3 }); // 2.5 + 4 + 30 = 36.5 -> 36; C1, C2, U1
    expect(d.chartDataPoints).toEqual([2.5, 4]);
    const later = await ask({ personId: A, personTokenId: A1, startDate: '2030-01-01T00:00:00', endDate: '2030-01-31T00:00:00' });
    expect(later).toMatchObject({ totalReimbursements: 30, totalCases: 1 });
  });

  it('a range over a year boundary lists every month once', async () => {
    const d = await ask({ startDate: '2025-11-15T00:00:00', endDate: '2026-02-01T00:00:00' });
    expect(d.chartLables).toEqual(['Nov, 2025', 'Dec, 2025', 'Jan, 2026', 'Feb, 2026']);
    expect(d.chartDataPoints).toEqual([0, 0, 0, 0]);
  });

  it('a data-only person is left out of every total, even asked for by id', async () => {
    const C = uid(), C1 = uid();
    await k.repos.persons.insert(newPersons({ id: C, name: 'D', email: `${C}@example.com`, password: Buffer.from('x'), dataOnly: true }), C);
    await put('backendShipments', (o) => E.newBackendShipments(o), C, C1, { expected: 500, reimbursed: 400, caseId: 'D1', status: 'Open', saved: '2026-03-12T10:00:00Z' });
    const all = await ask({ personId: null, personTokenId: null });
    expect(all.expectedRefund).toMatchObject({ shipments: 10, total: 123 });
    expect(all).toMatchObject({ openCases: 5, totalReimbursements: 58, totalCases: 4 });
    expect(await ask({ personId: C, personTokenId: C1 })).toMatchObject({ expectedRefund: { total: 0 }, openCases: 0, totalReimbursements: 0, totalCases: 0 });
  });

  it('a malformed request is a 400', async () => {
    const { agent } = await x.loginAdmin();
    await agent.post(D).send({ personId: 'nope', startDate: 'x', endDate: 'y' }).expect(400);
    await agent.post(D).set('Content-Type', 'application/json').send('').expect(400);
  });
});
