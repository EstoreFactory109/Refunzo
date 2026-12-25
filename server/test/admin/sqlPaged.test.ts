/**
 * The back-office reconciliation lists are paged by MySQL (grids/sqlPaged.ts). Here every one of the seven lists answers hundreds of queries both ways, on the same
 * mixed data: (a) the SQL page and (b) the old path, the whole list (getGridViewModel) run through the in-memory engine (pageRows + byClientMerchant). Rows, order,
 * counts and the clamped page must be identical. Real MySQL.
 *
 * The data is ASCII and has no two texts that differ only by case: those are the known, accepted differences (collation vs localeCompare, ADMIN_QUIRKS 27).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_MYSQL_URL } from '../db/testDb.js';
import * as E from '../../src/db/schema/entities.js';
import { tableMeta } from '../../src/db/schema/meta.js';
import { pageRows, toWire } from '../../src/grids/paged.js';
import { PAGE_SIZES, type GridQuery } from '../../src/grids/query.js';
import { byClientMerchant, reconciliationSpecs } from '../../src/grids/specs/admin.js';
import type { Row } from '../../src/grids/specs/customer.js';
import { SCOPE_ALL, type AdminScope } from '../../src/admin/scope.js';
import { dayOf, inDayWindow } from '../../src/grids/dateWindow.js';
import { shipmentDay } from '../../src/repositories/claimDates.js';
import { createKit, uid, type Kit } from '../repositories/kit.js';
import { makeApps, type Apps } from './harness.js';

const ZERO = '00000000-0000-0000-0000-000000000000';

/** A small deterministic generator, so a failure can be reproduced. */
function rng(seed: number) {
  let s = seed >>> 0;
  const next = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
  return { next, pick: <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]! };
}

describe.skipIf(!TEST_MYSQL_URL)('admin reconciliation lists paged by SQL = the old in-memory pages (real MySQL)', () => {
  let k: Kit, x: Apps;
  beforeAll(async () => { k = await createKit(); });
  afterAll(async () => { await k?.t.drop(); });

  const clients = [{ id: uid(), tokens: [uid(), uid()] }, { id: uid(), tokens: [uid()] }, { id: uid(), tokens: [uid()] }];
  const r = rng(42);
  const TEXTS = ['X001AB', 'x002cd', 'FN-10', 'FN-9', 'B07ZZ', '', 'alpha 1', 'Beta_2', '100%', 'z9'];
  const NUMS = [null, 0, -1.5, 0.125, 2.675, 3, 12.5, 12.5, 1000.004, 7];
  const DATES = [null, new Date('2026-03-05T10:00:00Z'), new Date('2026-03-05T10:00:00Z'), new Date('2025-12-31T23:59:00Z'), new Date('2026-01-15T08:30:00Z')];
  const CURRENCIES = [null, 'USD', 'CAD', '', 'USD'];
  const STATUS = [null, '', 'Open', 'Resolved', 'Open'];
  const CASES = [null, '', 'C-1', 'C-22', 'case 7'];

  /** Fields every case table has; the rest per table. */
  const common = (i: number) => {
    const c = clients[i % clients.length]!;
    return {
      id: uid(), personId: c.id, personTokenId: c.tokens[i % c.tokens.length]!, region: r.pick(['USA', 'AUS', 'GBR', 'USA']), claimableUntil: r.pick(DATES), sku: r.pick(TEXTS), fnSKU: r.pick(TEXTS), asin: r.pick(TEXTS),
      highlightColor: Math.floor(r.next() * 4), expectedAmount: r.pick(NUMS), reimbursedAmount: r.pick(NUMS), caseId: r.pick(CASES), caseStatus: r.pick(STATUS),
    };
  };
  const N = 60;

  async function seed(): Promise<void> {
    await k.reset();
    const inventory = (i: number) => ({ ...common(i), dateAndTime: r.pick(DATES), referenceId: r.pick(TEXTS), reasonCode: r.pick(['D', 'M', 'E', null]), disposition: r.pick(['SELLABLE', null, 'DEFECTIVE']), discrepancyUnits: r.pick(NUMS), currency: r.pick(CURRENCIES) });
    const all: [keyof typeof tableMeta, (i: number) => unknown][] = [
      ['backendLostInventory', (i) => E.newBackendLostInventory({ ...common(i), lostUnits: r.pick(NUMS), foundUnits: r.pick(NUMS), reimbursedUnits: r.pick(NUMS), discrepancyUnits: r.pick(NUMS), currency: r.pick(CURRENCIES) })],
      ['backendDamagedInventory', (i) => E.newBackendDamagedInventory(inventory(i))],
      ['backendDisposedInventory', (i) => E.newBackendDisposedInventory(inventory(i))],
      ['backendMissingInventory', (i) => E.newBackendMissingInventory(inventory(i))],
      ['backendUnderpaid', (i) => E.newBackendUnderpaid({ ...common(i), reimbursedDate: r.pick(DATES), reimbursementId: r.pick(TEXTS), reasonCode: r.pick(['Lost', 'Damaged', null]), amountPerUnitReimbursed: r.pick(NUMS), amountPerUnitActual: r.pick(NUMS), reimbursedUnits: r.pick(NUMS), currency: r.pick(CURRENCIES) })],
      ['backendFees', (i) => E.newBackendFees({ ...common(i), quantity: r.pick(NUMS) ?? 0, chargedFee: r.pick(NUMS), actualFee: r.pick(NUMS), differenceInFees: r.pick(NUMS) })],
      ['backendShipments', (i) => E.newBackendShipments({ ...common(i), region: 'USA', shipmentId: r.pick(['FBA1', 'FBA2', 'FBA10', 'fba3', 'S-9']), shipmentName: r.pick(['N', 'FBA STA (03/05/2026 10:00)-A', 'FBA (12/31/2025 1:00)', 'FBA (13/01/2026)', 'FBA (1/15/26)']), shippedQuantity: r.pick(NUMS), locatedQuantity: r.pick(NUMS), discrepancyQuantity: r.pick(NUMS), currency: r.pick(CURRENCIES) })],
      ['backendOtherClaims', (i) => E.newBackendOtherClaims({ ...common(i), claimType: r.pick(['returns', 'removals', 'storage'] as const), claimKey: `K${i}`, orderId: r.pick([null, ...TEXTS]), units: r.pick(NUMS), details: r.pick([null, ...TEXTS]), eventDate: r.pick(DATES), unitValue: r.pick(NUMS), currency: r.pick(CURRENCIES) })],
    ];
    for (const [table, make] of all) {
      await k.generic(table).insertRange(Array.from({ length: N }, (_, i) => make(i)) as never[], clients[0]!.id);
      await k.t.pool.query(`UPDATE \`${tableMeta[table].table}\` SET IsActive = 0 WHERE Id IN (SELECT Id FROM (SELECT Id FROM \`${tableMeta[table].table}\` ORDER BY Id LIMIT 6) t)`);
    }
    // files of the shipments: two types, several per shipment, another client's file with the same ShipmentId, an inactive one, a ShipmentId in another case
    const files: [string, number, string, string][] = [['FBA1', 0, 'Invoices / Proof of Ownership', 'inv-a.pdf'], ['FBA1', 0, 'Invoices / Proof of Ownership', 'inv-b.pdf'],
      ['FBA1', 1, 'Invoices / Proof of Ownership', 'other-client.pdf'], ['FBA2', 0, 'Proof of Delivery / Bill of Lading', 'bol-1.pdf'], ['fba3', 2, 'Proof of Delivery / Bill of Lading', 'bol-z.pdf'],
      ['FBA3', 2, 'Proof of Delivery / Bill of Lading', 'case-differs.pdf'], ['FBA10', 1, 'Invoices / Proof of Ownership', 'inv-10.pdf']];
    for (const [shipmentId, ci, documentType, originalFileName] of files) {
      await k.repos.shipmentUploads.insert(E.newShipmentUploads({ id: uid(), personId: clients[ci]!.id, personTokenId: clients[ci]!.tokens[0]!, allShipmentId: uid(), region: 'USA', shipmentId, documentType, originalFileName, documentData: Buffer.from('x') }), clients[ci]!.id);
    }
    await k.t.pool.query("UPDATE ShipmentUploads SET IsActive = 0 WHERE OriginalFileName = 'inv-b.pdf'");
  }

  beforeEach(async () => {
    x = makeApps(k);
  });

  const LISTS = [...Object.keys(reconciliationSpecs)];
  /** The queries each list answers: every column sorted both ways, filters, searches, pre-filters, page sizes and pages past the end. */
  function queries(list: string): GridQuery[] {
    const spec = reconciliationSpecs[list]!;
    const out: GridQuery[] = [];
    const q = (o: Partial<GridQuery>): GridQuery => ({ page: 1, pageSize: 10, search: '', filters: {}, sort: null, locale: undefined, extra: {}, ...o });
    const extras: Record<string, string>[] = [{}, { personId: clients[0]!.id }, { personId: clients[0]!.id.toUpperCase(), personTokenId: clients[0]!.tokens[1]! }, { personTokenId: clients[1]!.tokens[0]! }, { personId: ZERO, personTokenId: ZERO }];
    for (const extra of extras) {
      for (const size of PAGE_SIZES) out.push(q({ pageSize: size, extra }), q({ pageSize: size, page: 3, extra }));
      out.push(q({ page: 999, pageSize: 5, extra }));
      for (const c of spec.columns) {
        if (c.sortable === false) continue;
        out.push(q({ sort: { key: c.key, dir: 'asc' }, pageSize: 25, extra }), q({ sort: { key: c.key, dir: 'desc' }, pageSize: 25, page: 2, extra }));
      }
    }
    const needles = ['a', 'X0', 'fn-', '1', '12.5', '0.13', '2.68', '-1.5', '-0', '0', 'usd', 'open', 'Mar', '05-Mar-2026', '2026', '%', '_', '!', 'pdf', 'inv-a', '   ', ' 1', 'zzz-none'];
    for (const n of needles) {
      out.push(q({ search: n, pageSize: 100 }), q({ search: n, sort: { key: spec.columns[0]!.key, dir: 'desc' }, pageSize: 5, page: 2, extra: { personId: clients[2]!.id } }));
      for (const c of spec.columns) if (c.filterable !== false) out.push(q({ filters: { [c.key]: n }, pageSize: 100 }));
    }
    out.push(q({ search: '1', filters: { caseStatus: 'open', [spec.columns[0]!.key]: 'x' }, sort: { key: 'expectedAmount', dir: 'asc' }, pageSize: 100 }));
    return out;
  }

  const sqlPageOf = (list: string, q: GridQuery, scope: AdminScope) => (list === 'shipment' ? x.admin.shipments.getGridPage(q, scope) : x.admin.reconciliation.getGridPage(list, q, scope));
  const oldPageOf = async (list: string, q: GridQuery, scope: AdminScope) => {
    const rows = toWire<Row>(list === 'shipment' ? await x.admin.shipments.getGridViewModel(scope) : await x.admin.reconciliation.getGridViewModel(list, scope));
    return pageRows(rows, reconciliationSpecs[list]!, q, byClientMerchant);
  };

  it.each(LISTS)('%s: every query gives the same page as the in-memory engine', async (list) => {
    await seed();
    let checked = 0;
    for (const q of queries(list)) {
      const [a, b] = await Promise.all([sqlPageOf(list, q, SCOPE_ALL), oldPageOf(list, q, SCOPE_ALL)]);
      expect({ q, page: a }).toEqual({ q, page: b });
      checked++;
    }
    expect(checked).toBeGreaterThan(150);
  });

  /** The day each list's rows are dated by (claimDates.ts); lost inventory and fees have none. */
  const dayOfRow: Record<string, ((r: Row) => string | null) | null> = {
    lostinventory: null, fees: null,
    damagedinventory: (r) => dayOf(r['dateAndTime']), disposedinventory: (r) => dayOf(r['dateAndTime']), missinginventory: (r) => dayOf(r['dateAndTime']),
    underpaid: (r) => dayOf(r['reimbursedDate']), otherclaims: (r) => dayOf(r['eventDate']), shipment: (r) => shipmentDay(r['shipmentName'] as string, 'USA'),
  };

  it.each(LISTS)('%s: with a date range, the same page as the in-memory engine over the rows dated inside it (and every undated row)', async (list) => {
    await seed();
    const ranges = [{ from: '2026-03-01', to: '2026-03-31' }, { from: '2025-12-31', to: '2025-12-31' }, { from: '2026-01-01', to: '2026-01-31' }, { from: '2030-01-01', to: '2030-12-31' }];
    const pick = dayOfRow[list]!;
    let narrowed = 0;
    for (const w of ranges) {
      for (const base of queries(list).filter((_, i) => i % 7 === 0)) {
        const q: GridQuery = { ...base, extra: { ...base.extra, ...w } };
        const rows = toWire<Row>(list === 'shipment' ? await x.admin.shipments.getGridViewModel(SCOPE_ALL) : await x.admin.reconciliation.getGridViewModel(list, SCOPE_ALL));
        const kept = pick === null ? rows : rows.filter((r) => inDayWindow(pick(r), w));
        if (kept.length < rows.length) narrowed++;
        expect({ q, page: await sqlPageOf(list, q, SCOPE_ALL) }).toEqual({ q, page: pageRows(kept, reconciliationSpecs[list]!, q, byClientMerchant) });
      }
    }
    if (pick !== null) expect(narrowed).toBeGreaterThan(0); // the ranges really drop rows
  }, 20_000); // the shipments list reads each shipment's day out of its name (a regex per row): ~5 s on a laptop MySQL

  it.each(LISTS)('%s: a user without IsAdmin pages exactly the rows of the granted merchant', async (list) => {
    await seed();
    const scope: AdminScope = { all: false, personIds: new Set([clients[0]!.id]), tokenIds: new Set([clients[0]!.tokens[0]!]) };
    for (const q of queries(list).slice(0, 40)) expect(await sqlPageOf(list, q, scope)).toEqual(await oldPageOf(list, q, scope));
    const none: AdminScope = { all: false, personIds: new Set(), tokenIds: new Set() };
    const first = queries(list)[0]!;
    expect(await sqlPageOf(list, first, none)).toEqual({ rows: [], total: 0, unfiltered: 0, page: 1, pageSize: first.pageSize }); // nothing granted: nothing listed
  });

  it('a page is three queries (counts, the page\'s Ids, those rows), never the whole table; MySQL is told to skip ix_active_saved', async () => {
    await seed();
    const exec = vi.spyOn(k.t.pool, 'query');
    const q: GridQuery = { page: 2, pageSize: 5, search: 'a', filters: { caseStatus: 'open' }, sort: { key: 'expectedAmount', dir: 'desc' }, locale: undefined, extra: {} };
    const p = await x.admin.reconciliation.getGridPage('lostinventory', q, SCOPE_ALL);
    expect(p.rows.length).toBeLessThanOrEqual(5);
    const caseQueries = exec.mock.calls.map((c) => String((c[0] as { sql?: string }).sql ?? c[0])).filter((s) => s.includes('BackendLostInventory'));
    expect(caseQueries).toHaveLength(3);
    expect(caseQueries[0]).toMatch(/^select \/\*\+ NO_INDEX\(BackendLostInventory ix_active_saved\) \*\/ ?count\(\*\)/i);
    expect(caseQueries[1]).toMatch(/NO_INDEX\(BackendLostInventory ix_active_saved\)[\s\S]*limit 5 offset 5/i);
    expect(caseQueries[2]).toMatch(/where .*`Id` in \(/i);
    exec.mockClear();
    // also an "All Clients" page with nothing to match: the base always filters PersonId (hidden data-only accounts), which ix_active_saved does not cover
    await x.admin.reconciliation.getGridPage('damagedinventory', { ...q, search: '', filters: {}, sort: null }, SCOPE_ALL);
    const damaged = exec.mock.calls.map((c) => String((c[0] as { sql?: string }).sql ?? c[0])).filter((s) => s.includes('BackendDamagedInventory'));
    expect(damaged[0]).toMatch(/NO_INDEX[\s\S]*DataOnly = 1/);
    expect(damaged[1]).toMatch(/NO_INDEX/);
    vi.restoreAllMocks();
  });
});
