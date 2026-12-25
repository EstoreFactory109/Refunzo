import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  newBackendDamagedInventory, newBackendDisposedInventory, newBackendFees, newBackendLostInventory, newBackendMissingInventory, newBackendShipments, newBackendUnderpaid,
  newPersons, newPersonTokens, newReports,
} from '../../src/db/schema/entities.js';
import { newDashboardDataRequestModel } from '../../src/models/viewModels.js';
import { FormatError } from '../../src/common/dotnetParse.js';
import { TEST_MYSQL_URL } from '../db/testDb.js';
import { createKit, U, at, uid, type Kit } from './kit.js';

const NL = '\r\n';
const P = U(1), Q = U(2), TOK = U(10), TOK2 = U(11);

describe.skipIf(!TEST_MYSQL_URL)('ReportsRepository (real MySQL)', () => {
  let k: Kit;
  beforeAll(async () => { k = await createKit(); });
  afterAll(async () => { await k?.t.drop(); });
  beforeEach(() => k.reset());

  const token = (over = {}) => newPersonTokens({ id: TOK, personId: P, region: 'USA', sellerName: 'Acme', sellerPartnerId: 'SP1', ...over });
  const raw = async (sql: string, args: unknown[] = []) => ((await k.t.pool.query(sql, args)) as any)[0] as any[];

  describe('checkIfReportExists / storeFBAReimbursementsReportData / grid', () => {
    const start = new Date('2026-01-01T00:00:00Z'), end = new Date('2026-01-31T00:00:00Z');

    it('stores only the rows whose case id belongs to this token, totals them, writes the CSV and the relative path', async () => {
      const t = token();
      await k.repos.backendShipments.insert(newBackendShipments({ id: uid(), personId: P, personTokenId: TOK, shipmentId: 'S', caseId: 'CASE-1' }), P);
      await k.repos.backendFees.insert(newBackendFees({ id: uid(), personId: P, personTokenId: TOK, caseId: 'CASE-2' }), P);
      await k.repos.backendLostInventory.insert(newBackendLostInventory({ id: uid(), personId: P, personTokenId: TOK2, caseId: 'CASE-OTHER' }), P);
      const data = ['case-id\tamount-total\tquantity-reimbursed-total\tx', 'CASE-1\t10.5\t2\ta', 'CASE-2\t 4 \t1\tb', 'CASE-OTHER\t99\t9\tc', '\t5\t5\td', 'case-1\t7\t7\te', 'CASE-1\t\t\tf'].join(NL);
      await k.repos.reports.storeFBAReimbursementsReportData(data, start, end, t);
      const rows = await raw('SELECT * FROM Reports');
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ ReportName: 'FBA Reimbursements', TotalReimbursedAmount: 14.5, TotalInventoryReimbursed: 3, Region: 'USA', PersonId: P, PersonTokenId: TOK });
      expect(rows[0].ReportData).toMatch(/^imageupload\/[0-9a-f]{32}\.csv$/);
      const file = k.images.saved.get(rows[0].ReportData.split('/')[1]);
      expect(file!.toString('utf8')).toBe(['case-id\tamount-total\tquantity-reimbursed-total\tx', 'CASE-1\t10.5\t2\ta', 'CASE-2\t 4 \t1\tb', 'CASE-1\t\t\tf'].join(NL) + NL);
    });

    it('a person who was data-only is billed only for reimbursements approved from the day they started Refunzo', async () => {
      await k.repos.persons.insert(newPersons({ id: P, name: 'Was data-only', email: 'd@example.com', password: Buffer.from('x'), isClient: 1, dataOnlyEndedAt: new Date('2026-01-15T00:00:00Z') }), P);
      await k.repos.backendShipments.insert(newBackendShipments({ id: uid(), personId: P, personTokenId: TOK, shipmentId: 'S', caseId: 'CASE-1' }), P);
      const data = ['approval-date\tcase-id\tamount-total\tquantity-reimbursed-total',
        '2026-01-10T09:00:00+00:00\tCASE-1\t50\t5',
        '2026-01-15T00:00:00+00:00\tCASE-1\t10\t1',
        '2026-01-20T12:00:00+00:00\tCASE-1\t4\t2',
        'not a date\tCASE-1\t99\t9'].join(NL);
      await k.repos.reports.storeFBAReimbursementsReportData(data, start, end, token());
      const rows = await raw('SELECT * FROM Reports');
      expect(rows[0]).toMatchObject({ TotalReimbursedAmount: 14, TotalInventoryReimbursed: 3 });
    });

    it('missing columns throw; an empty file returns without a row; a non-numeric amount throws even on non-matching rows', async () => {
      await expect(k.repos.reports.storeFBAReimbursementsReportData('case-id\tamount-total', start, end, token())).rejects.toThrow('Missing required columns in the tab data.');
      await k.repos.reports.storeFBAReimbursementsReportData('', start, end, token());
      expect(await raw('SELECT * FROM Reports')).toHaveLength(0);
      await expect(k.repos.reports.storeFBAReimbursementsReportData(['case-id\tamount-total\tquantity-reimbursed-total', 'ZZ\tabc\t1'].join(NL), start, end, token())).rejects.toBeInstanceOf(FormatError);
    });

    it('checkIfReportExists: same name (any case), start/end each less than a whole day apart, same token, active', async () => {
      const r = newReports({ id: uid(), personId: P, personTokenId: TOK, region: 'USA', reportName: 'FBA Reimbursements', startDate: start, endDate: end });
      await k.repos.reports.insert(r, P);
      const t = token();
      expect(await k.repos.reports.checkIfReportExists('fba reimbursements', start, end, t)).toBe(true);
      expect(await k.repos.reports.checkIfReportExists('FBA Reimbursements', new Date('2026-01-01T23:59:00Z'), new Date('2026-01-30T00:01:00Z'), t)).toBe(true);
      expect(await k.repos.reports.checkIfReportExists('FBA Reimbursements', new Date('2026-01-02T00:00:00Z'), end, t)).toBe(false);
      expect(await k.repos.reports.checkIfReportExists('FBA Reimbursements', start, new Date('2026-01-29T23:59:00Z'), t)).toBe(false);
      expect(await k.repos.reports.checkIfReportExists('Other', start, end, t)).toBe(false);
      expect(await k.repos.reports.checkIfReportExists('FBA Reimbursements', start, end, token({ id: TOK2 }))).toBe(false);
    });

    it('grid: department text, rounding, newest first, stable for equal times (insertion order)', async () => {
      await k.repos.personTokens.insert(token(), P);
      await k.repos.personTokens.insert(newPersonTokens({ id: TOK2, personId: P, region: 'USA', sellerName: '', sellerPartnerId: 'SP2' }), P);
      k.clock.now = at('2026-03-01T10:00:00Z');
      const a = newReports({ id: uid(), personId: P, personTokenId: TOK, region: 'USA', reportName: 'A', startDate: start, endDate: end, totalReimbursedAmount: 2.675, totalInventoryReimbursed: null, reportData: 'imageupload/a.csv' });
      await k.repos.reports.insert(a, P);
      k.clock.now = at('2026-03-02T10:00:00Z');
      const b = newReports({ id: uid(), personId: P, personTokenId: TOK2, region: 'USA', reportName: 'B', startDate: start, endDate: end });
      const c = newReports({ id: uid(), personId: P, personTokenId: TOK, region: 'USA', reportName: 'C', startDate: start, endDate: end });
      await k.repos.reports.insertRange([b, c], P);
      await k.repos.reports.insert(newReports({ id: uid(), personId: Q, personTokenId: TOK, region: 'USA', reportName: 'other person', startDate: start, endDate: end }), Q);
      const grid = await k.repos.reports.getGridViewModel(P);
      expect(grid.map((g) => g.reportName)).toEqual(['B', 'C', 'A']);
      expect(grid[0]).toMatchObject({ department: ' (SP2)', totalAmount: 0, totalItems: 0 });
      expect(grid[2]).toMatchObject({ department: 'Acme (SP1)', totalAmount: 2.68, totalItems: 0, reportLink: 'imageupload/a.csv', reportsId: a.id });
      expect(await k.repos.reports.getReportsData(a.id)).toBeNull(); // the file a.csv was never written
      await k.images.writeText('a.csv', 'case-id,amount\nC1,5');
      expect((await k.repos.reports.getReportsData(a.id))!.toString()).toBe('case-id,amount\nC1,5'); // fix #16: the file, not its path
      expect(await k.repos.reports.getReportsData(uid())).toBeNull();
    });
  });

  describe('cases grid', () => {
    it('concatenates seven sources (each with its own CaseType: fix #18), skips blank case ids / other people / inactive rows, rounds, and fills the seller central domain', async () => {
      await k.generic('amazonRegions').insert((await import('../../src/db/schema/entities.js')).newAmazonRegions({ id: uid(), region: 'USA', visibleName: 'US', sellerCentralUrl: 'https://sellercentral.amazon.com', apiEndpoint: 'x', marketPlaceId: 'M', requestSignedBy: 'NA' }), P);
      const saved = at('2026-02-03T04:05:06Z');
      await k.repos.backendShipments.insert(newBackendShipments({ id: uid(), personId: P, personTokenId: TOK, shipmentId: 'S', region: 'USA', caseId: 'C-S', caseStatus: 'Open', discrepancyQuantity: 2.345, expectedAmount: 10.005, reimbursedAmount: null, caseLastSavedOn: saved }), P);
      await k.repos.backendLostInventory.insert(newBackendLostInventory({ id: uid(), personId: P, personTokenId: TOK, caseId: 'C-L', discrepancyUnits: 3, expectedAmount: 5 }), P);
      await k.repos.backendDamagedInventory.insert(newBackendDamagedInventory({ id: uid(), personId: P, personTokenId: TOK, caseId: 'C-DAM' }), P);
      await k.repos.backendDisposedInventory.insert(newBackendDisposedInventory({ id: uid(), personId: P, personTokenId: TOK, caseId: 'C-DIS' }), P);
      await k.repos.backendMissingInventory.insert(newBackendMissingInventory({ id: uid(), personId: P, personTokenId: TOK, caseId: 'C-MIS' }), P);
      await k.repos.backendUnderpaid.insert(newBackendUnderpaid({ id: uid(), personId: P, personTokenId: TOK, caseId: 'C-U', amountPerUnitActual: 7.777 }), P);
      await k.repos.backendFees.insert(newBackendFees({ id: uid(), personId: P, personTokenId: TOK, caseId: 'C-F', differenceInFees: 1.111 }), P);
      await k.repos.backendFees.insert(newBackendFees({ id: uid(), personId: P, personTokenId: TOK, caseId: '   ' }), P); // blank
      await k.repos.backendFees.insert(newBackendFees({ id: uid(), personId: Q, personTokenId: TOK, caseId: 'C-OTHER' }), Q);
      const inactive = newBackendFees({ id: uid(), personId: P, personTokenId: TOK, caseId: 'C-OFF' });
      await k.repos.backendFees.insert(inactive, P);
      await k.repos.backendFees.delete(inactive, P);
      const grid = await k.repos.reports.getGridViewModelsCases(P);
      expect(grid.map((g) => [g.caseId, g.caseType, g.caseSource])).toEqual([
        ['C-S', 1, 'Inbound Missing'], ['C-L', 2, 'Lost Inventory'], ['C-DAM', 3, 'Damaged Inventory'], ['C-DIS', 6, 'Disposed Inventory'],
        ['C-MIS', 7, 'Missing Inventory'], ['C-U', 4, 'Underpaid Reimbursements'], ['C-F', 5, 'Fees'],
      ]);
      expect(grid[0]).toMatchObject({ discrepancy: 2.35, expected: 10.01, reimbursed: 0, caseStatus: 'Open', lastUpdated: saved, region: 'USA' });
      expect(grid[1]!.lastUpdated).toBeNull();
      expect(grid[5]!.discrepancy).toBe(7.78);
      expect(grid[6]!.discrepancy).toBe(1.11);
    });
  });

  describe('dashboard', () => {
    const req = (over = {}) => newDashboardDataRequestModel({ merchantToken: '00000000-0000-0000-0000-000000000000', startDate: new Date('2026-01-01T00:00:00Z'), endDate: new Date('2026-03-31T23:59:59Z'), ...over });
    const seed = async () => {
      k.clock.now = at('2026-02-10T10:00:00Z');
      await k.repos.backendShipments.insert(newBackendShipments({ id: uid(), personId: P, personTokenId: TOK, shipmentId: 'S1', expectedAmount: 10.5, reimbursedAmount: 3, caseId: 'A', caseStatus: 'Open', caseLastSavedOn: at('2026-02-12T00:00:00Z') }), P);
      await k.repos.backendLostInventory.insert(newBackendLostInventory({ id: uid(), personId: P, personTokenId: TOK, expectedAmount: 2.5, reimbursedAmount: 1.25, caseId: 'B', caseStatus: 'open', caseLastSavedOn: at('2026-03-05T00:00:00Z') }), P);
      await k.repos.backendDamagedInventory.insert(newBackendDamagedInventory({ id: uid(), personId: P, personTokenId: TOK2, expectedAmount: 7, reimbursedAmount: 2, caseId: ' ', caseStatus: 'Closed', caseLastSavedOn: at('2026-03-06T00:00:00Z') }), P);
      await k.repos.backendFees.insert(newBackendFees({ id: uid(), personId: P, personTokenId: TOK, expectedAmount: 0.4, reimbursedAmount: 0.6, caseId: 'C', caseStatus: 'Open', caseLastSavedOn: at('2025-12-31T23:59:00Z') }), P);
      await k.repos.backendMissingInventory.insert(newBackendMissingInventory({ id: uid(), personId: Q, personTokenId: TOK, expectedAmount: 1000, reimbursedAmount: 1000, caseId: 'Z', caseStatus: 'Open', caseLastSavedOn: at('2026-02-01T00:00:00Z') }), Q);
    };

    it('person-wide: banker\'s rounding per table, totals, windows and the month chart', async () => {
      await seed();
      const d = await k.repos.reports.getDashboardViewModel(P, req());
      // Created on 2026-02-10 (all P rows); fee row was created at the same instant. 10.5 -> 10 (half to even), 2.5 -> 2, 7, 0.4 -> 0
      expect(d.expectedRefund).toEqual({ shipments: 10, lost: 2, damaged: 7, disposed: 0, missing: 0, underpaid: 0, fee: 0, other: 0, total: 19 });
      expect(d.openCases).toBe(3); // 'open' matches case-insensitively; the fee row was saved before the window and is still open (QUIRKS 19, 2026-12-23); Q's row is another person
      expect(d.totalCases).toBe(2); // shipment A and lost B (damaged ' ' is blank; fee C was saved before the window)
      expect(d.totalReimbursements).toBe(6); // saved inside the window: 3 + 1.25 + 2 = 6.25 -> 6
      expect(d.chartLables).toEqual(['Jan, 2026', 'Feb, 2026', 'Mar, 2026']);
      expect(d.chartDataPoints).toEqual([0, 3, 3.25]);
      expect(d.averageSuccessRatio).toBe(31); // fix #19: reimbursed in the window 6.25 / expected 20.4 = 30.6 % (the ratio keeps the window)
    });

    it('All time (no dates): every case and reimbursement, the chart from the first month with a save', async () => {
      await seed();
      const d = await k.repos.reports.getDashboardViewModel(P, req({ startDate: null, endDate: null }));
      expect(d.openCases).toBe(3);
      expect(d.totalCases).toBe(3); // A, B and C (saved before any window)
      expect(d.totalReimbursements).toBe(7); // 3 + 1.25 + 2 + 0.6 = 6.85 -> 7
      // first save 2025-12-31, last 2026-03-06 (after the clock's February)
      expect(d.chartLables).toEqual(['Dec, 2025', 'Jan, 2026', 'Feb, 2026', 'Mar, 2026']);
      expect(d.chartDataPoints).toEqual([0.6, 0, 3, 3.25]);
    });

    it('merchant token: only that token\'s rows', async () => {
      await seed();
      const d = await k.repos.reports.getDashboardViewModel(P, req({ merchantToken: TOK }));
      expect(d.expectedRefund).toMatchObject({ shipments: 10, lost: 2, damaged: 0, total: 12 });
      expect(d.totalReimbursements).toBe(4); // 3 + 1.25 = 4.25
      expect(d.chartDataPoints).toEqual([0, 3, 1.25]);
    });

    it('chart spans years; an end month before the start month in the same year gives an empty chart', async () => {
      await seed();
      const span = await k.repos.reports.getDashboardViewModel(P, req({ startDate: new Date('2025-11-15T00:00:00Z'), endDate: new Date('2026-02-01T00:00:00Z') }));
      expect(span.chartLables).toEqual(['Nov, 2025', 'Dec, 2025', 'Jan, 2026', 'Feb, 2026']);
      expect(span.chartDataPoints).toEqual([0, 0.6, 0, 0]); // the Feb save (02-12) is after the end day 02-01: not counted (fix #19)
      const backwards = await k.repos.reports.getDashboardViewModel(P, req({ startDate: new Date('2026-05-01T00:00:00Z'), endDate: new Date('2026-02-01T00:00:00Z') }));
      expect(backwards.chartLables).toEqual([]);
    });

    it('client e-mail summary: weekly / monthly windows from the app clock', async () => {
      await seed();
      k.clock.now = at('2026-02-15T12:00:00Z');
      const week = await k.repos.reports.getClientEmailSummary(token(), 0); // since 2026-02-08 12:00
      expect(week).toEqual({ numberOfCasesOpened: 2, amountReimbursed: 4.25 }); // saved on/after 02-08 12:00: shipment (02-12) and lost (03-05); there is no upper bound
      k.clock.now = at('2026-04-01T12:00:00Z');
      const month = await k.repos.reports.getClientEmailSummary(token(), 1); // since 2026-03-01 12:00 -> lost row (03-05) only
      expect(month).toEqual({ numberOfCasesOpened: 1, amountReimbursed: 1.25 }); // damaged row belongs to another token
    });
  });
});
