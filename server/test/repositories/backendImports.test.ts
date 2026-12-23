import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { InvalidOperationError } from '../../src/db/errors.js';
import { KeyNotFoundError } from '../../src/common/countryCurrency.js';
import { ArgumentOutOfRangeError } from '../../src/common/dotnetErrors.js';
import {
  newAllShipments, newBackendDisposedInventory, newBackendLostInventory, newBackendShipmentItems, newBackendShipments, newBackendUnderpaid, newPersonTokens, newShipmentAdjustments, newShipmentItems,
} from '../../src/db/schema/entities.js';
import { newListingItemResponseViewModel, newMainImage, newSummaryListingItem } from '../../src/models/viewModels.js';
import { TEST_MYSQL_URL } from '../db/testDb.js';
import { createKit, U, uid, type Kit } from './kit.js';

const NL = '\r\n';
const tsv = (...rows: string[][]) => rows.map((r) => r.join('\t')).join(NL);
const P = U(1), Q = U(2), TOK = U(10), TOKQ = U(11);

describe.skipIf(!TEST_MYSQL_URL)('Backend importers (real MySQL)', () => {
  let k: Kit;
  beforeAll(async () => { k = await createKit(); });
  afterAll(async () => { await k?.t.drop(); });
  beforeEach(() => k.reset());

  const token = (over = {}) => newPersonTokens({ id: TOK, personId: P, region: 'USA', ...over });
  const raw = async (sql: string, args: unknown[] = []) => ((await k.t.pool.query(sql, args)) as any)[0] as any[];
  const item = (over = {}) => newBackendShipmentItems({ id: uid(), personId: P, region: 'USA', personTokenId: TOK, sku: 'sku-a', fnSKU: 'FN-A', asin: 'ASIN-A', salesPrice: 20, estimatedFeesTotal: 5, reimbursementPerUnit: 15, currency: 'USD', ...over });

  describe('BackendShipmentItems', () => {
    const hdr = ['seller-sku', 'price', 'asin1'];
    it('storeMerchantInactiveListing: inserts new ASINs once, updates existing ones, reports upper-cased ASINs once, strips a trailing CR (fix #49 #10)', async () => {
      await k.repos.backendShipmentItems.insert(item({ asin: 'B0EXISTING', salesPrice: 1 }), P);
      const data = ['seller-sku\tprice\tasin1', 's1\t10.5\tB0NEW', 's2\t7\tB0EXISTING', 's3\t9\tb0new', 's4\tabc\tB0NEW\r'].join('\n');
      const result = await k.repos.backendShipmentItems.storeMerchantInactiveListing(data, token());
      // 'b0new' upper-cases to an existing key; the CR of the last line is stripped, so 'B0NEW' is the same key again
      expect([...result]).toEqual([['B0NEW', 10.5], ['B0EXISTING', 7]]);
      const rows = await raw('SELECT * FROM BackendShipmentItems ORDER BY ASIN');
      expect(rows).toHaveLength(3); // B0EXISTING, B0NEW (once) and b0new (the ASIN lookup is ordinal)
      const ex = rows.find((r) => r.ASIN === 'B0EXISTING');
      expect(ex).toMatchObject({ SalesPrice: 7, Currency: 'USD' });
      const nw = rows.find((r) => r.ASIN === 'B0NEW');
      expect(nw).toMatchObject({ SKU: 's1', FnSKU: 'N/A', SalesPrice: 10.5, EstimatedFeesTotal: 0, ReimbursementPerUnit: 10.5, Region: 'USA' });
    });

    it('storeMerchantInactiveListing leaves another tenant\'s row with the same ASIN alone and creates its own (fix #3)', async () => {
      const other = item({ personId: Q, asin: 'B0X', salesPrice: 1 });
      await k.repos.backendShipmentItems.insert(other, Q);
      await k.repos.backendShipmentItems.storeMerchantInactiveListing(tsv(hdr, ['s', '12', 'B0X']).replaceAll(NL, '\n'), token());
      const rows = await raw('SELECT * FROM BackendShipmentItems');
      expect(rows).toHaveLength(2);
      expect(rows.find((r) => r.PersonId === Q)).toMatchObject({ SalesPrice: 1 });
      expect(rows.find((r) => r.PersonId === P)).toMatchObject({ SalesPrice: 12 });
    });

    it('storeMerchantInactiveListing throws for a missing column / unknown country / empty file', async () => {
      await expect(k.repos.backendShipmentItems.storeMerchantInactiveListing('seller-sku\tprice\nx\t1', token())).rejects.toBeInstanceOf(ArgumentOutOfRangeError);
      await expect(k.repos.backendShipmentItems.storeMerchantInactiveListing(tsv(hdr, ['s', '1', 'A']).replaceAll(NL, '\n'), token({ region: 'ZZZ' }))).rejects.toBeInstanceOf(KeyNotFoundError);
      await expect(k.repos.backendShipmentItems.storeMerchantInactiveListing('', token())).rejects.toBeInstanceOf(ArgumentOutOfRangeError);
    });

    it('storeInactiveListingFees recomputes ReimbursementPerUnit', async () => {
      await k.repos.backendShipmentItems.insert(item({ asin: 'B0F', salesPrice: 30 }), P);
      await k.repos.backendShipmentItems.storeInactiveListingFees('B0F', 4.5, token());
      expect((await raw('SELECT EstimatedFeesTotal e, ReimbursementPerUnit r FROM BackendShipmentItems'))[0]).toEqual({ e: 4.5, r: 25.5 });
    });
  });

  describe('BackendLostInventory', () => {
    it('storeLedgerTabbedData: strips quotes, sums per ASIN, flips negative Lost, first FNSKU/MSKU win; updates keep other columns', async () => {
      const data = tsv(['"MSKU"', '"FNSKU"', '"ASIN"', '"Found"', '"Lost"'], ['m1', 'f1', 'A1', '2', '-3'], ['m2', 'f2', 'A1', '1', '4'], ['m3', 'f3', 'A2', 'x', '1,000']);
      await k.repos.backendLostInventory.storeLedgerTabbedData(data, token());
      const rows = await raw('SELECT * FROM BackendLostInventory ORDER BY ASIN');
      expect(rows[0]).toMatchObject({ ASIN: 'A1', FnSKU: 'f1', SKU: 'm1', FoundUnits: 3, LostUnits: 7, ReimbursedUnits: 0, CaseId: '', Region: 'USA' });
      expect(rows[1]).toMatchObject({ ASIN: 'A2', FoundUnits: 0, LostUnits: 0 }); // 'x' and '1,000' fail int.TryParse
      // second import updates only Found/Lost
      await k.repos.backendLostInventory.update(newBackendLostInventory({ ...(await k.repos.backendLostInventory.get((r) => r.asin === 'A1'))[0]!, reimbursedUnits: 9 }), P);
      await k.repos.backendLostInventory.storeLedgerTabbedData(tsv(['MSKU', 'FNSKU', 'ASIN', 'Found', 'Lost'], ['m1', 'f1', 'A1', '10', '20']), token());
      expect((await raw("SELECT * FROM BackendLostInventory WHERE ASIN = 'A1'"))[0]).toMatchObject({ FoundUnits: 10, LostUnits: 20, ReimbursedUnits: 9 });
    });

    const fbaHdr = ['reason', 'sku', 'fnsku', 'asin', 'quantity-reimbursed-total', 'currency-unit'];
    it('storeFBATabbedData: only lost_warehouse counts, other currencies soft-delete the existing row, discrepancy and expected amount are derived', async () => {
      await k.repos.backendShipmentItems.insert(item({ asin: 'A1', fnSKU: 'f1', salesPrice: 20, estimatedFeesTotal: 5 }), P);
      await k.repos.backendLostInventory.insertRange([
        newBackendLostInventory({ id: uid(), personId: P, asin: 'A1', fnSKU: 'f1', lostUnits: 10, foundUnits: 2 }),
        newBackendLostInventory({ id: uid(), personId: P, asin: 'A9', fnSKU: 'f9', lostUnits: 1 }),
      ], P);
      const data = tsv(fbaHdr, ['Lost_Warehouse', 's1', 'f1', 'A1', '3', 'USD'], ['Damaged', 's1', 'f1', 'A1', '5', 'USD'], ['lost_warehouse', 's9', 'f9', 'A9', '2', 'EUR'], ['lost_warehouse', 's7', 'f7', 'A7', '4', 'USD']);
      await k.repos.backendLostInventory.storeFBATabbedData(data, token());
      const a1 = (await raw("SELECT * FROM BackendLostInventory WHERE ASIN = 'A1'"))[0];
      expect(a1).toMatchObject({ ReimbursedUnits: 3, DiscrepancyUnits: 5, ExpectedAmount: 75, Currency: 'USD', SKU: 's1' }); // 10-2-3 = 5 units * (20-5)
      expect((await raw("SELECT IsActive FROM BackendLostInventory WHERE ASIN = 'A9'"))[0].IsActive).toBe(0);
      expect((await raw("SELECT * FROM BackendLostInventory WHERE ASIN = 'A7'"))[0]).toMatchObject({ ReimbursedUnits: 4, FoundUnits: 0, LostUnits: 0, ExpectedAmount: 0 });
    });

    it('deleteUnusedBackendLostInventoryData soft-deletes rows with ExpectedAmount <= 0 and no case, this token only; NULL and open cases stay (fix #7)', async () => {
      await k.repos.backendLostInventory.insertRange([
        newBackendLostInventory({ id: uid(), personId: P, personTokenId: TOK, asin: 'a', expectedAmount: 0 }),
        newBackendLostInventory({ id: uid(), personId: P, personTokenId: TOK, asin: 'b', expectedAmount: -1 }),
        newBackendLostInventory({ id: uid(), personId: P, personTokenId: TOK, asin: 'c', expectedAmount: 5 }),
        newBackendLostInventory({ id: uid(), personId: P, personTokenId: TOK, asin: 'd', expectedAmount: null }),
        newBackendLostInventory({ id: uid(), personId: Q, personTokenId: TOKQ, asin: 'e', expectedAmount: 0 }),
        newBackendLostInventory({ id: uid(), personId: P, personTokenId: TOK, asin: 'f', expectedAmount: 0, caseId: 'CASE-1' }),
      ], P);
      await k.repos.backendLostInventory.deleteUnusedBackendLostInventoryData(token());
      expect((await raw('SELECT ASIN FROM BackendLostInventory WHERE IsActive = 1 ORDER BY ASIN')).map((r) => r.ASIN)).toEqual(['c', 'd', 'e', 'f']);
      expect((await raw('SELECT ASIN FROM BackendLostInventory ORDER BY ASIN')).map((r) => r.ASIN)).toEqual(['a', 'b', 'c', 'd', 'e', 'f']); // kept, soft-deleted
    });

    it('the ledger import values every row itself, so a row without a reimbursement line is not thrown away (fix #7)', async () => {
      await k.repos.backendShipmentItems.insert(item({ asin: 'A1', fnSKU: 'f1', salesPrice: 20, estimatedFeesTotal: 5 }), P);
      await k.repos.backendLostInventory.storeLedgerTabbedData(tsv(['MSKU', 'FNSKU', 'ASIN', 'Found', 'Lost'], ['m1', 'f1', 'A1', '1', '-4']), token());
      expect((await raw('SELECT DiscrepancyUnits d, ExpectedAmount e FROM BackendLostInventory'))[0]).toEqual({ d: 3, e: 45 });
      await k.repos.backendLostInventory.deleteUnusedBackendLostInventoryData(token());
      expect((await raw('SELECT IsActive a FROM BackendLostInventory'))[0].a).toBe(1);
    });
  });

  describe('BackendUnderpaid', () => {
    const hdr = ['approval-date', 'reimbursement-id', 'reason', 'sku', 'fnsku', 'asin', 'amount-per-unit', 'quantity-reimbursed-total', 'currency-unit'];
    it('stores rows at or below 40% of (SalesPrice - Fees), skips reversals / other currencies / unknown items, updates by FnSKU+ASIN', async () => {
      await k.repos.backendShipmentItems.insert(item({ asin: 'A1', fnSKU: 'f1', salesPrice: 30, estimatedFeesTotal: 10 }), P); // actual cost 20 -> limit 8
      const data = tsv(hdr,
        ['2026-01-05T10:00:00+00:00', 'r1', 'Lost', 's1', 'f1', 'A1', '8', '3', 'USD'],
        ['2026-01-05T10:00:00+00:00', 'r2', 'Lost', 's1', 'f1', 'A1', '8.01', '3', 'USD'],
        ['2026-01-05T10:00:00+00:00', 'r3', 'REIMBURSEMENT_REVERSAL', 's1', 'f1', 'A1', '1', '3', 'USD'],
        ['2026-01-05T10:00:00+00:00', 'r4', 'Lost', 's1', 'f1', 'A1', '1', '3', 'EUR'],
        ['2026-01-05T10:00:00+00:00', 'r5', 'Lost', 's1', 'fX', 'A1', '1', '3', 'USD']);
      await k.repos.backendUnderpaid.storeTabularData(data, token());
      const rows = await raw('SELECT * FROM BackendUnderpaid');
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ ReimbursementId: 'r1', AmountPerUnitReimbursed: 8, AmountPerUnitActual: 20, ReimbursedUnits: 3, ExpectedAmount: 36, Currency: 'USD', CaseId: '' });
      expect(String(rows[0].ReimbursedDate)).toContain('2026'); // wall clock kept, offset dropped
      await k.repos.backendUnderpaid.storeTabularData(tsv(hdr, ['2026-02-01T08:30:00+00:00', 'r9', 'Lost', 's1', 'f1', 'A1', '2', '1', 'USD']), token());
      const after = await raw('SELECT * FROM BackendUnderpaid');
      expect(after).toHaveLength(1);
      expect(after[0]).toMatchObject({ ReimbursementId: 'r9', ExpectedAmount: 18 });
    });

    const under = (over = {}) => newBackendUnderpaid({ id: uid(), personId: P, region: 'USA', personTokenId: TOK, sku: 'seed', fnSKU: 'f1', asin: 'A1', reasonCode: 'Lost', reimbursementId: 'old', currency: 'USD', caseId: '', caseStatus: '', ...over });

    it('a mixed reimbursements report gives the same rows as the original row-by-row lookups (golden result recorded before the batched lookups)', async () => {
      // shipment items (cost 20 -> limit 8): A1/f1, A2/f2, A3/f3, A4 with two FnSKUs
      for (const [a, f] of [['A1', 'f1'], ['A2', 'f2'], ['A3', 'f3'], ['A4', 'f4x'], ['A4', 'f4y']]) await k.repos.backendShipmentItems.insert(item({ asin: a, fnSKU: f, salesPrice: 30, estimatedFeesTotal: 10 }), P);
      // existing underpaid rows: A1/f1 twice (the FIRST is updated), A2/f2 soft-deleted (not matched), A3 under another FnSKU, A4/f4y, Q's A1/f1
      await k.repos.backendUnderpaid.insert(under({ sku: 'first' }), P);
      await k.repos.backendUnderpaid.insert(under({ sku: 'second' }), P);
      await k.repos.backendUnderpaid.insert(under({ sku: 'deleted', fnSKU: 'f2', asin: 'A2' }), P);
      await raw("UPDATE BackendUnderpaid SET IsActive = 0 WHERE SKU = 'deleted'");
      await k.repos.backendUnderpaid.insert(under({ sku: 'a3-other', fnSKU: 'fOther', asin: 'A3' }), P);
      await k.repos.backendUnderpaid.insert(under({ sku: 'a4-y', fnSKU: 'f4y', asin: 'A4' }), P);
      await k.repos.backendUnderpaid.insert(under({ personId: Q, sku: 'tenant-q' }), Q);
      const d = '2026-01-05T10:00:00+00:00';
      await k.repos.backendUnderpaid.storeTabularData(tsv(hdr,
        [d, 'r1', 'Lost', 's1', 'f1', 'A1', '5', '2', 'USD'], [d, 'r2', 'Lost', 's1', 'f1', 'A1', '4', '1', 'USD'], // same key twice: the first line wins
        [d, 'r3', 'Lost', 's2', 'f2', 'A2', '3', '1', 'USD'], // only a soft-deleted row: inserted
        [d, 'r4', 'Lost', 's3', 'f3', 'A3', '2', '1', 'USD'], [d, 'r5', 'Lost', 's3', 'f3', 'A3', '1', '4', 'USD'], // new key twice: inserted twice, as before
        [d, 'r6', 'Lost', 's4', 'f4x', 'A4', '6', '1', 'USD'], [d, 'r7', 'Lost', 's4', 'f4y', 'A4', '7', '1', 'USD'],
        [d, 'r8', 'Lost', 's1', 'f1', 'a1', '1', '1', 'USD'], // another case: no shipment item matches (ordinal)
        [d, 'r9', 'Lost', 's1', 'f1', 'A1', '9', '1', 'USD'], // above the 40% limit
        [d, 'rA', 'REIMBURSEMENT_REVERSAL', 's1', 'f1', 'A1', '1', '1', 'USD'],
        [d, 'rB', 'Lost', 's1', 'f1', 'A1', '1', '1', 'EUR']), token());
      const rows = (await raw('SELECT PersonId, SKU, FnSKU, ASIN, ReimbursementId, AmountPerUnitReimbursed, AmountPerUnitActual, ReimbursedUnits, ExpectedAmount, IsActive FROM BackendUnderpaid ORDER BY PersonId, ASIN, FnSKU, SKU, ReimbursementId'))
        .map((r) => `${r.PersonId === P ? 'P' : 'Q'} ${r.SKU} ${r.FnSKU} ${r.ASIN} ${r.ReimbursementId} ${r.AmountPerUnitReimbursed} ${r.AmountPerUnitActual} ${r.ReimbursedUnits} ${r.ExpectedAmount} ${r.IsActive}`);
      expect(rows).toMatchInlineSnapshot(`
        [
          "P first f1 A1 r1 5 20 2 30 1",
          "P second f1 A1 old null null null null 1",
          "P deleted f2 A2 old null null null null 0",
          "P s2 f2 A2 r3 3 20 1 17 1",
          "P s3 f3 A3 r4 2 20 1 18 1",
          "P s3 f3 A3 r5 1 20 4 76 1",
          "P a3-other fOther A3 old null null null null 1",
          "P s4 f4x A4 r6 6 20 1 14 1",
          "P a4-y f4y A4 r7 7 20 1 13 1",
          "Q tenant-q f1 A1 old null null null null 1",
        ]
      `);
    });

    it('a long reimbursements report is looked up per batch of 500 ASINs, never one query per line; a second import updates instead of adding', async () => {
      await k.repos.backendShipmentItems.insertRange(Array.from({ length: 1200 }, (_, i) => item({ asin: `B${i}`, fnSKU: `g${i}`, salesPrice: 30, estimatedFeesTotal: 10 })), P);
      const lines = (amount: string) => Array.from({ length: 1200 }, (_, i) => ['2026-01-05T10:00:00+00:00', `r${i}`, 'Lost', `s${i}`, `g${i}`, `B${i}`, amount, '1', 'USD']);
      const underGet = vi.spyOn(k.repos.backendUnderpaid as unknown as { get: () => unknown }, 'get');
      await k.repos.backendUnderpaid.storeTabularData(tsv(hdr, ...lines('5')), token());
      expect(underGet).toHaveBeenCalledTimes(3);
      expect((await raw('SELECT COUNT(*) n FROM BackendUnderpaid'))[0].n).toBe(1200);
      await k.repos.backendUnderpaid.storeTabularData(tsv(hdr, ...lines('2')), token());
      expect(await raw('SELECT COUNT(*) n, MAX(AmountPerUnitReimbursed) hi FROM BackendUnderpaid')).toEqual([{ n: 1200, hi: 2 }]);
      vi.restoreAllMocks();
    });
  });

  describe('BackendDamagedInventory (ledger detail)', () => {
    const q = (s: string) => `"${s}"`;
    const hdr = ['Date and Time', 'Reference ID', 'FNSKU', 'ASIN', 'Quantity', 'Unreconciled Quantity', 'Reason', 'Disposition', 'Country'].map(q);
    const row = (o: Partial<Record<string, string>>) => ['2026-01-02T03:04:05+00:00', 'ref1', 'f1', 'A1', '-4', '0', 'D', 'SELLABLE', 'US'].map((d, i) => q(o[['d', 'ref', 'fn', 'a', 'q', 'u', 'r', 'disp', 'c'][i]!] ?? d));
    const seedItem = () => k.repos.backendShipmentItems.insert(item({ asin: 'A1', fnSKU: 'f1', salesPrice: 30, estimatedFeesTotal: 10, currency: 'USD' }), P);

    it('routes by Reason: D -> Disposed (|Quantity|), M -> Missing, 6/7/E/H/K/U -> Damaged; others ignored', async () => {
      await seedItem();
      const data = tsv(hdr,
        row({}),
        row({ r: 'D', disp: 'carrier_damaged', ref: 'skip' }),
        row({ r: 'M', u: '3', ref: 'm1' }),
        row({ r: 'M', u: '0', ref: 'm0' }),
        row({ r: 'E', u: '2', ref: 'e1', disp: 'x' }),
        row({ r: 'Q', u: '9', ref: 'q1' }));
      await k.repos.backendDamagedInventory.storeTabularData(data, token());
      const disp = await raw('SELECT * FROM BackendDisposedInventory');
      expect(disp).toHaveLength(1);
      expect(disp[0]).toMatchObject({ ASIN: 'A1', FnSKU: 'f1', ReferenceId: 'ref1', ReasonCode: 'D', Disposition: 'SELLABLE', DiscrepancyUnits: 4, ExpectedAmount: 80, Currency: 'USD' });
      const miss = await raw('SELECT * FROM BackendMissingInventory');
      expect(miss).toHaveLength(1);
      expect(miss[0]).toMatchObject({ ReferenceId: 'm1', DiscrepancyUnits: 3, ExpectedAmount: 60 });
      const dam = await raw('SELECT * FROM BackendDamagedInventory');
      expect(dam).toHaveLength(1);
      expect(dam[0]).toMatchObject({ ReferenceId: 'e1', ReasonCode: 'E', DiscrepancyUnits: 2, ExpectedAmount: 40 });
    });

    it('a Country with another currency is skipped; an unknown Country aborts the import without writes', async () => {
      await seedItem();
      await k.repos.backendDamagedInventory.storeTabularData(tsv(hdr, row({ c: 'GB' })), token());
      expect(await raw('SELECT * FROM BackendDisposedInventory')).toHaveLength(0);
      await expect(k.repos.backendDamagedInventory.storeTabularData(tsv(hdr, row({ ref: 'ok' }), row({ c: 'ZZ' })), token())).rejects.toBeInstanceOf(KeyNotFoundError);
      expect(await raw('SELECT * FROM BackendDisposedInventory')).toHaveLength(0);
    });

    it('re-importing updates the existing Disposed row (same FnSKU + ASIN + Reference)', async () => {
      await seedItem();
      await k.repos.backendDamagedInventory.storeTabularData(tsv(hdr, row({})), token());
      await k.repos.backendDamagedInventory.storeTabularData(tsv(hdr, row({ q: '-9' })), token());
      const disp = await raw('SELECT * FROM BackendDisposedInventory');
      expect(disp).toHaveLength(1);
      expect(disp[0]).toMatchObject({ DiscrepancyUnits: 9, ExpectedAmount: 180 });
    });

    it('two lines hitting the same EXISTING Disposed row no longer abort the import: the first line wins, as for damaged rows (fix #8)', async () => {
      await seedItem();
      await k.repos.backendDamagedInventory.storeTabularData(tsv(hdr, row({})), token());
      await k.repos.backendDamagedInventory.storeTabularData(tsv(hdr, row({ q: '-1' }), row({ q: '-2' })), token());
      expect((await raw('SELECT DiscrepancyUnits d FROM BackendDisposedInventory'))[0].d).toBe(1);
    });

    it('padded cells are cleaned properly (fix #48: the old rule threw and aborted the import)', async () => {
      await seedItem();
      const padded = row({}).map((c, i) => (i === 2 ? ` ${c} ` : c)); // FNSKU cell with spaces around it
      await k.repos.backendDamagedInventory.storeTabularData(tsv(hdr, padded), token());
      expect((await raw('SELECT FnSKU FROM BackendDisposedInventory'))[0].FnSKU).toBe('f1');
    });

    it('a mixed ledger gives the same rows as the original row-by-row lookups (golden result recorded before the in-memory lookups)', async () => {
      // shipment items: 12 ASINs; A3 twice (the FIRST one must price the rows), A5 also in CAD
      for (let i = 0; i < 12; i++) await k.repos.backendShipmentItems.insert(item({ asin: `A${i}`, fnSKU: `f${i}`, salesPrice: 20 + i, estimatedFeesTotal: 5, currency: 'USD' }), P);
      await k.repos.backendShipmentItems.insert(item({ asin: 'A3', fnSKU: 'f3', salesPrice: 999, estimatedFeesTotal: 1, currency: 'USD' }), P);
      await k.repos.backendShipmentItems.insert(item({ asin: 'A5', fnSKU: 'f5', salesPrice: 50, estimatedFeesTotal: 5, currency: 'CAD' }), P);
      const reasons = ['D', 'M', 'E', '7', 'K', 'Q'];
      const lines = (n: number, shift: number) => Array.from({ length: n }, (_, i) => {
        const a = (i * 7 + shift) % 14; // A12 / A13 have no shipment item: stored without an expected amount
        return row({ a: `A${a}`, fn: `f${a}`, ref: `r${(i + shift) % 9}`, r: reasons[(i + shift) % reasons.length], q: String(-((i % 5) + 1)), u: String(i % 4), disp: i % 3 ? 'SELLABLE' : 'WAREHOUSE_DAMAGED', c: i % 11 === 0 ? 'CA' : 'US' });
      });
      await k.repos.backendDamagedInventory.storeTabularData(tsv(hdr, ...lines(40, 0)), token());
      await k.repos.backendDamagedInventory.storeTabularData(tsv(hdr, ...lines(60, 3), ...lines(10, 3)), token()); // overlaps the first file and repeats itself
      const summary = async (table: string) => (await raw(`SELECT ASIN, FnSKU, ReferenceId, ReasonCode, Disposition, DiscrepancyUnits, ExpectedAmount, Currency FROM ${table} ORDER BY ASIN, FnSKU, ReferenceId, ReasonCode, DiscrepancyUnits, ExpectedAmount`))
        .map((r) => `${r.ASIN} ${r.FnSKU} ${r.ReferenceId} ${r.ReasonCode} ${r.Disposition} ${r.DiscrepancyUnits} ${r.ExpectedAmount} ${r.Currency}`);
      expect({ disposed: await summary('BackendDisposedInventory'), missing: await summary('BackendMissingInventory'), damaged: await summary('BackendDamagedInventory') }).toMatchInlineSnapshot(`
        {
          "damaged": [
            "A0 f0 r1 K SELLABLE 2 30 USD",
            "A0 f0 r2 E SELLABLE 2 30 USD",
            "A0 f0 r2 E SELLABLE 2 30 USD",
            "A0 f0 r5 E SELLABLE 2 30 USD",
            "A0 f0 r7 K SELLABLE 2 30 USD",
            "A0 f0 r8 E SELLABLE 2 30 USD",
            "A10 f10 r1 K SELLABLE 1 25 USD",
            "A10 f10 r1 K SELLABLE 3 75 USD",
            "A10 f10 r1 K SELLABLE 3 75 USD",
            "A10 f10 r1 K SELLABLE 3 75 USD",
            "A10 f10 r2 E SELLABLE 1 25 USD",
            "A10 f10 r2 E SELLABLE 1 25 USD",
            "A10 f10 r2 E SELLABLE 3 75 USD",
            "A10 f10 r4 K SELLABLE 1 25 USD",
            "A10 f10 r4 K SELLABLE 1 25 USD",
            "A10 f10 r4 K SELLABLE 1 25 USD",
            "A10 f10 r4 K SELLABLE 3 75 USD",
            "A10 f10 r5 E SELLABLE 1 25 USD",
            "A10 f10 r5 E SELLABLE 3 75 USD",
            "A10 f10 r7 K SELLABLE 1 25 USD",
            "A10 f10 r7 K SELLABLE 1 25 USD",
            "A10 f10 r7 K SELLABLE 3 75 USD",
            "A10 f10 r8 E SELLABLE 1 25 USD",
            "A10 f10 r8 E SELLABLE 1 25 USD",
            "A10 f10 r8 E SELLABLE 1 25 USD",
            "A10 f10 r8 E SELLABLE 3 75 USD",
            "A10 f10 r8 E SELLABLE 3 75 USD",
            "A3 f3 r0 7 WAREHOUSE_DAMAGED 2 36 USD",
            "A3 f3 r0 7 WAREHOUSE_DAMAGED 2 36 USD",
            "A3 f3 r0 7 WAREHOUSE_DAMAGED 2 36 USD",
            "A3 f3 r3 7 WAREHOUSE_DAMAGED 2 36 USD",
            "A3 f3 r3 7 WAREHOUSE_DAMAGED 2 36 USD",
            "A3 f3 r6 7 WAREHOUSE_DAMAGED 2 36 USD",
            "A7 f7 r0 7 WAREHOUSE_DAMAGED 1 22 USD",
            "A7 f7 r0 7 WAREHOUSE_DAMAGED 3 66 USD",
            "A7 f7 r3 7 WAREHOUSE_DAMAGED 1 22 USD",
            "A7 f7 r3 7 WAREHOUSE_DAMAGED 3 66 USD",
            "A7 f7 r3 7 WAREHOUSE_DAMAGED 3 66 USD",
            "A7 f7 r6 7 WAREHOUSE_DAMAGED 3 66 USD",
          ],
          "disposed": [
            "A0 f0 r0 D WAREHOUSE_DAMAGED 2 30 USD",
            "A0 f0 r0 D WAREHOUSE_DAMAGED 4 60 USD",
            "A0 f0 r3 D WAREHOUSE_DAMAGED 1 15 USD",
            "A0 f0 r3 D WAREHOUSE_DAMAGED 3 45 USD",
            "A0 f0 r6 D WAREHOUSE_DAMAGED 2 30 USD",
            "A0 f0 r6 D WAREHOUSE_DAMAGED 5 75 USD",
            "A10 f10 r0 D WAREHOUSE_DAMAGED 1 25 USD",
            "A10 f10 r0 D WAREHOUSE_DAMAGED 2 50 USD",
            "A10 f10 r3 D WAREHOUSE_DAMAGED 1 25 USD",
            "A10 f10 r3 D WAREHOUSE_DAMAGED 3 75 USD",
            "A10 f10 r3 D WAREHOUSE_DAMAGED 5 125 USD",
            "A10 f10 r3 D WAREHOUSE_DAMAGED 5 125 USD",
            "A10 f10 r6 D WAREHOUSE_DAMAGED 2 50 USD",
            "A10 f10 r6 D WAREHOUSE_DAMAGED 3 75 USD",
            "A10 f10 r6 D WAREHOUSE_DAMAGED 4 100 USD",
            "A10 f10 r6 D WAREHOUSE_DAMAGED 4 100 USD",
            "A10 f10 r6 D WAREHOUSE_DAMAGED 5 125 USD",
          ],
          "missing": [
            "A3 f3 r1 M SELLABLE 2 36 USD",
            "A3 f3 r4 M SELLABLE 2 36 USD",
            "A3 f3 r4 M SELLABLE 2 36 USD",
            "A3 f3 r7 M SELLABLE 2 36 USD",
            "A7 f7 r1 M SELLABLE 1 22 USD",
            "A7 f7 r1 M SELLABLE 1 22 USD",
            "A7 f7 r1 M SELLABLE 3 66 USD",
            "A7 f7 r4 M SELLABLE 1 22 USD",
            "A7 f7 r4 M SELLABLE 3 66 USD",
            "A7 f7 r7 M SELLABLE 1 22 USD",
            "A7 f7 r7 M SELLABLE 3 66 USD",
          ],
        }
      `);
    });

    it('a long ledger is looked up in memory: a fixed number of queries, never one per line', async () => {
      await seedItem();
      const lines = Array.from({ length: 1000 }, (_, i) => row({ a: `A${i % 50}`, fn: `f${i % 50}`, ref: `ref${i}`, r: ['D', 'M', 'E'][i % 3], u: '2' }));
      const findDisposed = vi.spyOn(k.repos.backendDisposedInventory, 'findByKey');
      const findMissing = vi.spyOn(k.repos.backendMissingInventory, 'findByKey');
      const damagedGet = vi.spyOn(k.repos.backendDamagedInventory as unknown as { get: () => unknown }, 'get');
      await k.repos.backendDamagedInventory.storeTabularData(tsv(hdr, ...lines), token());
      expect(findDisposed).not.toHaveBeenCalled();
      expect(findMissing).not.toHaveBeenCalled();
      expect(damagedGet).toHaveBeenCalledTimes(1);
      expect((await raw('SELECT COUNT(*) n FROM BackendDisposedInventory'))[0].n + (await raw('SELECT COUNT(*) n FROM BackendMissingInventory'))[0].n
        + (await raw('SELECT COUNT(*) n FROM BackendDamagedInventory'))[0].n).toBe(1000);
      vi.restoreAllMocks();
    });

    it('a seller with many products is handled in batches of 500 ASINs: memory and queries stay bounded, nothing is lost', async () => {
      const lines = Array.from({ length: 1200 }, (_, i) => row({ a: `B${i}`, fn: `g${i}`, ref: `ref${i}`, r: 'M', u: '1' }));
      const loads = vi.spyOn(k.repos.backendMissingInventory, 'activeByPersonAsins');
      const items = vi.spyOn(k.repos.backendShipmentItems, 'getActiveForPersonAsins');
      await k.repos.backendDamagedInventory.storeTabularData(tsv(hdr, ...lines), token());
      expect(loads.mock.calls.map((c) => c[1].length)).toEqual([500, 500, 200]);
      expect(items).toHaveBeenCalledTimes(3);
      expect((await raw('SELECT COUNT(*) n FROM BackendMissingInventory'))[0].n).toBe(1200);
      // a second import updates every row instead of adding new ones
      await k.repos.backendDamagedInventory.storeTabularData(tsv(hdr, ...lines.map((l) => l.map((c) => (c === '"1"' ? '"2"' : c))) ), token());
      expect(await raw('SELECT COUNT(*) n, MIN(DiscrepancyUnits) lo FROM BackendMissingInventory')).toEqual([{ n: 1200, lo: 2 }]);
      vi.restoreAllMocks();
    });

    it('a report with LF line endings is read line by line (fix #49)', async () => {
      await seedItem();
      await k.repos.backendDamagedInventory.storeTabularData([hdr, row({})].map((r) => r.join('\t')).join('\n'), token());
      expect(await raw('SELECT * FROM BackendDisposedInventory')).toHaveLength(1);
    });
  });

  describe('BackendShipments.processBackendShipmentsOnImport', () => {
    const ship = (shipmentId: string, over = {}) => newAllShipments({ id: uid(), personId: P, personTokenId: TOK, region: 'USA', shipmentId, shipmentName: 'N-' + shipmentId, ...over });
    const sitem = (shipmentId: string, fn: string, shipped: number, received: number, over = {}) => newShipmentItems({ id: uid(), personId: P, region: 'USA', personTokenId: TOK, shipmentId, sellerSKU: 'sku-' + fn, fulfillmentNetworkSKU: fn, quantityShipped: shipped, quantityReceived: received, ...over });

    it('aggregates discrepancies per shipment, values them with BackendShipmentItems, and uses adjustments when present', async () => {
      await k.repos.allShipments.insertRange([ship('S1'), ship('S2'), ship('S3')], P);
      const a = sitem('S1', 'f1', 10, 7), b = sitem('S1', 'f2', 5, 5), c = sitem('S2', 'f1', 4, 4), d = sitem('S3', 'f3', 3, 1);
      await k.repos.shipmentItems.insertRange([a, b, c, d], P);
      await k.repos.shipmentAdjustments.insert(newShipmentAdjustments({ id: uid(), personId: P, shipmentItemId: c.id, region: 'USA', personTokenId: TOK, shipmentId: 'S2', sku: 'x', fnSKU: 'f1', adjustedShipped: 6, adjustedReceived: 2 }), P);
      await k.repos.backendShipmentItems.insertRange([item({ fnSKU: 'f1', reimbursementPerUnit: 15, currency: 'USD' }), item({ fnSKU: 'f2', reimbursementPerUnit: 99, currency: 'USD' }), item({ fnSKU: 'f1', asin: 'other', reimbursementPerUnit: 1, currency: 'EUR' })], P);
      await k.repos.backendShipments.processBackendShipmentsOnImport(token());
      const rows = await raw('SELECT * FROM BackendShipments ORDER BY ShipmentId');
      expect(rows.map((r) => r.ShipmentId)).toEqual(['S1', 'S2', 'S3']);
      // S1: shipped 15, received 12, discrepancy 3; two BackendShipmentItems rows share f1: only the token-currency (USD) one counts (fix #11): 3 * 15
      expect(rows[0]).toMatchObject({ ShippedQuantity: 15, LocatedQuantity: 12, DiscrepancyQuantity: 3, ExpectedAmount: 45, Currency: 'USD', ShipmentName: 'N-S1', HighlightColor: 0, Region: 'USA' });
      // S2: adjusted 6 shipped / 2 received -> 4 * 15
      expect(rows[1]).toMatchObject({ ShippedQuantity: 6, LocatedQuantity: 2, DiscrepancyQuantity: 4, ExpectedAmount: 60 });
      // S3: no BackendShipmentItems for f3 -> expected 0 (>= 0 still stored), currency empty
      expect(rows[2]).toMatchObject({ ShippedQuantity: 3, LocatedQuantity: 1, DiscrepancyQuantity: 2, ExpectedAmount: 0, Currency: '' });
    });

    it('updates the existing BackendShipments row and ignores shipments without a discrepancy', async () => {
      await k.repos.allShipments.insertRange([ship('S1'), ship('S2')], P);
      await k.repos.shipmentItems.insertRange([sitem('S1', 'f1', 2, 1), sitem('S2', 'f2', 3, 3)], P);
      await k.repos.backendShipmentItems.insert(item({ fnSKU: 'f1', reimbursementPerUnit: 10 }), P);
      await k.repos.backendShipments.insert(newBackendShipments({ id: uid(), personId: P, region: 'USA', personTokenId: TOK, shipmentId: 'S1', highlightColor: 3, caseId: 'C1' }), P);
      await k.repos.backendShipments.processBackendShipmentsOnImport(token());
      const rows = await raw('SELECT * FROM BackendShipments');
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ ShipmentId: 'S1', HighlightColor: 3, CaseId: 'C1', ExpectedAmount: 10, DiscrepancyQuantity: 1 });
    });

    it("another person's shipment items with the same ShipmentId do not count (fix #11)", async () => {
      await k.repos.allShipments.insert(ship('S1'), P);
      await k.repos.shipmentItems.insertRange([sitem('S1', 'f1', 10, 7), sitem('S1', 'f1', 100, 0, { personId: Q })], P);
      await k.repos.backendShipmentItems.insert(item({ fnSKU: 'f1', reimbursementPerUnit: 10 }), P);
      await k.repos.backendShipments.processBackendShipmentsOnImport(token());
      expect((await raw('SELECT * FROM BackendShipments'))[0]).toMatchObject({ ShippedQuantity: 10, DiscrepancyQuantity: 3, ExpectedAmount: 30 });
    });

    it('does nothing when no shipment has a discrepancy; other tokens are ignored', async () => {
      await k.repos.allShipments.insert(ship('S1'), P);
      await k.repos.shipmentItems.insert(sitem('S1', 'f1', 2, 2), P);
      await k.repos.allShipments.insert(ship('S9', { personTokenId: TOKQ }), P);
      await k.repos.shipmentItems.insert(sitem('S9', 'f9', 5, 0), P);
      await k.repos.backendShipments.processBackendShipmentsOnImport(token());
      expect(await raw('SELECT * FROM BackendShipments')).toHaveLength(0);
    });

    it('50 shipments read BackendShipments and BackendShipmentItems once each, not once per shipment', async () => {
      const ids = Array.from({ length: 50 }, (_, i) => `S${i}`);
      await k.repos.allShipments.insertRange(ids.map((s) => ship(s)), P);
      await k.repos.shipmentItems.insertRange(ids.map((s, i) => sitem(s, `f${i}`, 5, 2)), P);
      await k.repos.backendShipmentItems.insertRange(ids.map((_, i) => item({ fnSKU: `f${i}`, asin: `A${i}`, reimbursementPerUnit: i })), P);
      await k.repos.backendShipments.insertRange(ids.slice(0, 10).map((s) => newBackendShipments({ id: uid(), personId: P, region: 'USA', personTokenId: TOK, shipmentId: s, caseId: 'C-' + s })), P);
      const shipGet = vi.spyOn(k.repos.backendShipments as unknown as { get: () => unknown }, 'get');
      const itemsGet = vi.spyOn(k.repos.backendShipmentItems, 'getEntities');
      await k.repos.backendShipments.processBackendShipmentsOnImport(token());
      expect(shipGet).toHaveBeenCalledTimes(1);
      expect(itemsGet).toHaveBeenCalledTimes(1);
      const rows = await raw('SELECT ShipmentId, CaseId, DiscrepancyQuantity, ExpectedAmount FROM BackendShipments');
      expect(rows).toHaveLength(50); // 10 updated, 40 inserted
      expect(rows.find((r) => r.ShipmentId === 'S7')).toMatchObject({ CaseId: 'C-S7', DiscrepancyQuantity: 3, ExpectedAmount: 21 });
      expect(rows.find((r) => r.ShipmentId === 'S42')).toMatchObject({ DiscrepancyQuantity: 3, ExpectedAmount: 126 });
      vi.restoreAllMocks();
    });

    it('many shipments give the same rows as the original per-shipment lookups (golden result recorded before the reads left the loop)', async () => {
      const ids = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'];
      await k.repos.allShipments.insertRange(ids.map((s) => ship(s)), P);
      await k.repos.shipmentItems.insertRange([
        sitem('S1', 'f1', 10, 7), sitem('S1', 'f2', 5, 1), sitem('S2', 'f1', 4, 0), sitem('S3', 'f3', 3, 1), sitem('S4', 'f4', 9, 2), sitem('S5', 'f1', 2, 1), sitem('S5', 'f5', 8, 0), sitem('S6', 'f6', 1, 0),
      ], P);
      // valuation rows: f1 in EUR first then USD (USD wins), f2 twice in USD (the first wins), f4 inactive, f5 only in EUR, Q's f6
      await k.repos.backendShipmentItems.insertRange([
        item({ fnSKU: 'f1', asin: 'x1', reimbursementPerUnit: 1, currency: 'EUR' }), item({ fnSKU: 'f1', reimbursementPerUnit: 15, currency: 'USD' }),
        item({ fnSKU: 'f2', reimbursementPerUnit: 7, currency: 'USD' }), item({ fnSKU: 'f2', asin: 'x2', reimbursementPerUnit: 70, currency: 'USD' }),
        item({ fnSKU: 'f4', reimbursementPerUnit: 50, currency: 'USD' }), item({ fnSKU: 'f5', reimbursementPerUnit: 3, currency: 'EUR' }),
        item({ personId: Q, fnSKU: 'f6', reimbursementPerUnit: 1000, currency: 'USD' }),
      ], P);
      await raw('UPDATE BackendShipmentItems SET IsActive = 0 WHERE FnSKU = ?', ['f4']);
      // existing rows: S1 twice (the FIRST is updated), S2 soft-deleted (a new row is inserted), S3 in another region (not matched), Q's S4
      const bs = (shipmentId: string, caseId: string, over = {}) => newBackendShipments({ id: uid(), personId: P, region: 'USA', personTokenId: TOK, shipmentId, caseId, ...over });
      await k.repos.backendShipments.insertRange([bs('S1', 'first'), bs('S1', 'second'), bs('S2', 'deleted'), bs('S3', 'other-region', { region: 'CAN' }), bs('S4', 'tenant-q', { personId: Q })], P);
      await raw("UPDATE BackendShipments SET IsActive = 0 WHERE CaseId = 'deleted'");
      await k.repos.backendShipments.processBackendShipmentsOnImport(token());
      const rows = (await raw('SELECT PersonId, Region, ShipmentId, CaseId, ShippedQuantity, LocatedQuantity, DiscrepancyQuantity, ExpectedAmount, Currency, IsActive FROM BackendShipments ORDER BY PersonId, ShipmentId, Region, CaseId'))
        .map((r) => `${r.PersonId === P ? 'P' : 'Q'} ${r.Region} ${r.ShipmentId} ${r.CaseId} ${r.ShippedQuantity} ${r.LocatedQuantity} ${r.DiscrepancyQuantity} ${r.ExpectedAmount} ${r.Currency} ${r.IsActive}`);
      expect(rows).toMatchInlineSnapshot(`
        [
          "P USA S1 first 15 8 7 73 USD 1",
          "P USA S1 second null null null null null 1",
          "P USA S2 null 4 0 4 60 USD 1",
          "P USA S2 deleted null null null null null 0",
          "P CAN S3 other-region null null null null null 1",
          "P USA S3 null 3 1 2 0  1",
          "P USA S4 null 9 2 7 0  1",
          "P USA S5 null 10 1 9 39 USD, EUR 1",
          "P USA S6 null 1 0 1 0  1",
          "Q USA S4 tenant-q null null null null null 1",
        ]
      `);
    });
  });

  describe('ListingItems', () => {
    const summary = (fn: string, link: string | null, over = {}) => newSummaryListingItem({
      marketplaceId: 'MP', asin: 'A-' + fn, productType: 'PT', conditionType: 'new_new', status: ['BUYABLE', 'DISCOVERABLE'], fnSku: fn, itemName: 'Item ' + fn,
      createdDate: new Date('2026-01-01T00:00:00Z'), lastUpdatedDate: new Date('2026-01-02T00:00:00Z'), mainImage: newMainImage({ link: link as string, height: 10, width: 20 }), ...over,
    });

    it('upsertListingItems: new FnSKUs are inserted once with the Amazon image link (nothing downloaded), existing ones are updated', async () => {
      const vm = newListingItemResponseViewModel({ sku: 'SKU1', summaries: [summary('F1', 'https://x.test/a/pic.JPG?v=1'), summary('F2', ''), summary('F3', 'https://x.test/noext'), summary('F1', 'https://x.test/a/pic.JPG?v=1')] });
      await k.repos.listingItems.upsertListingItems(vm, token(), 'S1');
      const rows = await raw('SELECT * FROM ListingItems ORDER BY FnSKU');
      expect(rows).toHaveLength(3); // F1 appeared twice in the payload
      expect(rows[0]).toMatchObject({ SKU: 'SKU1', ShipmentId: 'S1', Statuses: 'BUYABLE,DISCOVERABLE', ImageHeight: 10, ImageWidth: 20, ItemName: 'Item F1' });
      expect(rows[0].Base64ImageUrl).toBe('https://x.test/a/pic.JPG?v=1');
      expect(rows[1].Base64ImageUrl).toBe(''); // no link, no picture
      expect(rows[2].Base64ImageUrl).toBe('https://x.test/noext');
      expect(k.images.downloads).toEqual([]);
      // second call: existing rows are updated
      await k.repos.listingItems.upsertListingItems(newListingItemResponseViewModel({ sku: 'SKU1', summaries: [summary('F1', 'https://x.test/a/pic.jpg', { itemName: 'Renamed' })] }), token(), 'S1');
      expect(await raw('SELECT * FROM ListingItems')).toHaveLength(3);
      expect((await raw("SELECT ItemName n FROM ListingItems WHERE FnSKU = 'F1'"))[0].n).toBe('Renamed');
      expect(k.images.downloads).toEqual([]);
    });

    it('getGridDetailViewModel joins items, listings and adjustments', async () => {
      await k.repos.allShipments.insert(newAllShipments({ id: uid(), personId: P, personTokenId: TOK, region: 'USA', shipmentId: 'S1' }), P);
      const i1 = newShipmentItems({ id: uid(), personId: P, region: 'USA', personTokenId: TOK, shipmentId: 'S1', sellerSKU: 's', fulfillmentNetworkSKU: 'F1', quantityShipped: 10, quantityReceived: 7 });
      const i2 = newShipmentItems({ id: uid(), personId: P, region: 'USA', personTokenId: TOK, shipmentId: 'S1', sellerSKU: 's', fulfillmentNetworkSKU: 'F2', quantityShipped: 3, quantityReceived: 3 });
      await k.repos.shipmentItems.insertRange([i1, i2], P);
      await k.repos.shipmentAdjustments.insert(newShipmentAdjustments({ id: uid(), personId: P, shipmentItemId: i1.id, region: 'USA', personTokenId: TOK, shipmentId: 'S1', sku: 's', fnSKU: 'F1', adjustedShipped: 9, adjustedReceived: 8 }), P);
      await k.repos.listingItems.upsertListingItems(newListingItemResponseViewModel({ sku: 's', summaries: [summary('F1', '')] }), token(), 'S1');
      const vm = await k.repos.listingItems.getGridDetailViewModel('S1', P);
      expect(vm).toHaveLength(2);
      expect(vm[0]).toMatchObject({ shipmentItemId: i1.id, title: 'Item F1', asin: 'A-F1', fnSKU: 'F1', quantityShipped: 10, quantityReceived: 7, discrepancy: 3, adjustedShipped: 9, adjustedReceived: 8, adjustedDiscrepancy: 1, imageWidth: 20, imageHeight: 10 });
      expect(vm[1]).toMatchObject({ title: '--Title not found--', asin: '', imageDataUrl: '', imageWidth: 0, discrepancy: 0, adjustedShipped: null, adjustedDiscrepancy: null });
    });
  });
});
