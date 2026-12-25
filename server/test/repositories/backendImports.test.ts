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
  /** the seller's cost of a product (Product costs page): claims for units lost before an order are valued at it */
  const cost = (value: number, o: { sku?: string; fnSku?: string; asin?: string; token?: string } = {}) => raw(
    'INSERT INTO ProductCosts (Id, PersonId, PersonTokenId, Region, SKU, FnSKU, ASIN, Cost, Currency, CreatedOn, ModifiedOn) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())',
    [uid(), P, (o.token ?? TOK).toLowerCase(), 'USA', o.sku ?? `sku-${o.fnSku ?? o.asin ?? uid()}`, o.fnSku ?? null, o.asin ?? null, value, 'USD']);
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
    it('storeFBATabbedData: lost_warehouse counts, other currencies soft-delete the existing row, discrepancy and expected amount (at the seller\'s cost) are derived', async () => {
      await cost(15, { asin: 'A1', fnSku: 'f1' });
      await k.repos.backendLostInventory.insertRange([
        newBackendLostInventory({ id: uid(), personId: P, asin: 'A1', fnSKU: 'f1', lostUnits: 10, foundUnits: 2 }),
        newBackendLostInventory({ id: uid(), personId: P, asin: 'A9', fnSKU: 'f9', lostUnits: 1 }),
      ], P);
      const data = tsv(fbaHdr, ['Lost_Warehouse', 's1', 'f1', 'A1', '3', 'USD'], ['Damaged', 's1', 'f1', 'A1', '5', 'USD'], ['lost_warehouse', 's9', 'f9', 'A9', '2', 'EUR'], ['lost_warehouse', 's7', 'f7', 'A7', '4', 'USD']);
      await k.repos.backendLostInventory.storeFBATabbedData(data, token());
      const a1 = (await raw("SELECT * FROM BackendLostInventory WHERE ASIN = 'A1'"))[0];
      expect(a1).toMatchObject({ ReimbursedUnits: 3, DiscrepancyUnits: 5, ExpectedAmount: 75, UnitValue: 15, ValuationBasis: 'cost', Currency: 'USD', SKU: 's1' }); // 10-2-3 = 5 units * cost 15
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
      await cost(15, { asin: 'A1', fnSku: 'f1' });
      await k.repos.backendLostInventory.storeLedgerTabbedData(tsv(['MSKU', 'FNSKU', 'ASIN', 'Found', 'Lost'], ['m1', 'f1', 'A1', '1', '-4']), token());
      expect((await raw('SELECT DiscrepancyUnits d, ExpectedAmount e FROM BackendLostInventory'))[0]).toEqual({ d: 3, e: 45 });
      await k.repos.backendLostInventory.deleteUnusedBackendLostInventoryData(token());
      expect((await raw('SELECT IsActive a FROM BackendLostInventory'))[0].a).toBe(1);
    });

    it('a reversal of a lost_warehouse payment takes its units back; a product without a cost has no amount ("Amazon\'s estimate")', async () => {
      await cost(10, { asin: 'A1', fnSku: 'f1' });
      await k.repos.backendLostInventory.insertRange([
        newBackendLostInventory({ id: uid(), personId: P, asin: 'A1', fnSKU: 'f1', lostUnits: 10, foundUnits: 0 }),
        newBackendLostInventory({ id: uid(), personId: P, asin: 'A2', fnSKU: 'f2', lostUnits: 4, foundUnits: 0 }),
      ], P);
      const hdr = [...fbaHdr, 'original-reimbursement-type'];
      await k.repos.backendLostInventory.storeFBATabbedData(tsv(hdr,
        ['Lost_Warehouse', 's1', 'f1', 'A1', '5', 'USD', ''], ['Reimbursement_Reversal', 's1', 'f1', 'A1', '2', 'USD', 'Lost_Warehouse'],
        ['Reimbursement_Reversal', 's1', 'f1', 'A1', '9', 'USD', 'Damaged_Warehouse'], ['Lost_Warehouse', 's2', 'f2', 'A2', '1', 'USD', '']), token());
      const rows = await raw('SELECT ASIN, ReimbursedUnits r, DiscrepancyUnits d, ExpectedAmount e, ValuationBasis b FROM BackendLostInventory ORDER BY ASIN');
      expect(rows).toEqual([{ ASIN: 'A1', r: 3, d: 7, e: 70, b: 'cost' }, { ASIN: 'A2', r: 1, d: 3, e: null, b: 'amazon_estimate' }]);
    });
  });

  describe('BackendUnderpaid', () => {
    const hdr = ['approval-date', 'reimbursement-id', 'reason', 'sku', 'fnsku', 'asin', 'amount-per-unit', 'quantity-reimbursed-total', 'currency-unit'];
    it('a payment below the seller\'s cost (less 2%) is underpaid; reversed, unsellable, uncosted, other-currency and other-reason payments are not judged', async () => {
      await cost(20, { asin: 'A1', fnSku: 'f1' }); // owed 20 per unit; 19.60 still counts as paid
      const d = '2026-01-05T10:00:00+00:00';
      const h = [...hdr, 'condition', 'original-reimbursement-id'];
      await k.repos.backendUnderpaid.storeTabularData(tsv(h,
        [d, 'r1', 'Lost_Warehouse', 's1', 'f1', 'A1', '8', '3', 'USD', 'SellableNew', ''],
        [d, 'r2', 'Lost_Warehouse', 's1', 'f1', 'A1', '19.6', '3', 'USD', 'SellableNew', ''],
        [d, 'r3', 'Damaged_Warehouse', 's1', 'f1', 'A1', '5', '1', 'USD', 'SellableNew', ''],
        [d, 'rv', 'Reimbursement_Reversal', 's1', 'f1', 'A1', '-5', '-1', 'USD', '', 'r3'], // Amazon took r3 back: not judged
        [d, 'r4', 'Lost_Warehouse', 's1', 'f1', 'A1', '1', '3', 'EUR', 'SellableNew', ''],
        [d, 'r5', 'Lost_Warehouse', 's1', 'fX', 'AX', '1', '3', 'USD', 'SellableNew', ''], // no cost entered: cannot judge
        [d, 'r6', 'Damaged_Warehouse', 's1', 'f1', 'A1', '1', '1', 'USD', 'UnsellableDefective', ''],
        [d, 'r7', 'FeeCorrection', 's1', 'f1', 'A1', '1', '1', 'USD', '', '']), token());
      const rows = await raw('SELECT * FROM BackendUnderpaid');
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ ReimbursementId: 'r1', AmountPerUnitReimbursed: 8, AmountPerUnitActual: 20, ReimbursedUnits: 3, ExpectedAmount: 36, UnitValue: 20, ValuationBasis: 'cost', Currency: 'USD', CaseId: '' });
      expect((await raw("SELECT DATE_FORMAT(EventDate, '%Y-%m-%d') d FROM BackendUnderpaid"))[0].d).toBe('2026-01-05'); // the dispute window counts from the payment
    });

    it('a shortfall under $1 over the whole payment is not claimed (spec US-12), even when it is more than 2% short', async () => {
      await cost(15.31, { asin: 'A1', fnSku: 'f1' });
      const d = '2026-01-05T10:00:00+00:00';
      await k.repos.backendUnderpaid.storeTabularData(tsv(hdr,
        [d, 'm1', 'Damaged_Warehouse', 's1', 'f1', 'A1', '14.89', '1', 'USD'], // 0.42 short: dropped (BAR-U-EAT had three of these)
        [d, 'm2', 'Damaged_Warehouse', 's1', 'f1', 'A1', '14.11', '1', 'USD'], // 1.20 short: kept
        [d, 'm3', 'Damaged_Warehouse', 's1', 'f1', 'A1', '14.89', '3', 'USD']), token()); // 0.42 x 3 = 1.26: kept
      expect((await raw('SELECT ReimbursementId id, ROUND(ExpectedAmount, 2) e FROM BackendUnderpaid ORDER BY ReimbursementId'))).toEqual([{ id: 'm2', e: 1.2 }, { id: 'm3', e: 1.26 }]);
    });

    it('a customer-side payment is judged against sale price - fees; one row per reimbursement id, updated by a later import', async () => {
      await k.repos.backendShipmentItems.insert(item({ asin: 'A1', fnSKU: 'f1', salesPrice: 30, estimatedFeesTotal: 10 }), P); // owed 20
      const d = '2026-01-05T10:00:00+00:00';
      await k.repos.backendUnderpaid.storeTabularData(tsv(hdr, [d, 'c1', 'CustomerReturn', 's1', 'f1', 'A1', '12', '1', 'USD'], [d, 'c2', 'CustomerReturn', 's1', 'f1', 'A1', '15', '2', 'USD']), token());
      expect((await raw('SELECT ReimbursementId id, ExpectedAmount e, ValuationBasis b FROM BackendUnderpaid ORDER BY ReimbursementId'))).toEqual([
        { id: 'c1', e: 8, b: 'sale_price' }, { id: 'c2', e: 10, b: 'sale_price' }]);
      await k.repos.backendUnderpaid.storeTabularData(tsv(hdr, [d, 'c1', 'CustomerReturn', 's1', 'f1', 'A1', '10', '1', 'USD']), token());
      expect((await raw('SELECT ReimbursementId id, ExpectedAmount e FROM BackendUnderpaid WHERE IsActive = 1 ORDER BY ReimbursementId'))).toEqual([{ id: 'c1', e: 10 }, { id: 'c2', e: 10 }]);
    });

    const under = (over = {}) => newBackendUnderpaid({ id: uid(), personId: P, region: 'USA', personTokenId: TOK, sku: 'seed', fnSKU: 'f1', asin: 'A1', reasonCode: 'Lost_Warehouse', reimbursementId: 'old', currency: 'USD', caseId: '', caseStatus: '', ...over });

    it('a row a previous import flagged is removed once the file shows the payment is not underpaid (unless a case was filed); other tokens and payments not in the file stay', async () => {
      await cost(20, { asin: 'A1', fnSku: 'f1' });
      await k.repos.backendUnderpaid.insertRange([under({ reimbursementId: 'p1' }), under({ reimbursementId: 'p2', caseId: 'CASE-9' }), under({ reimbursementId: 'p3' }),
        under({ reimbursementId: 'p1', personId: Q, personTokenId: TOKQ })], P);
      const d = '2026-01-05T10:00:00+00:00';
      await k.repos.backendUnderpaid.storeTabularData(tsv(hdr, [d, 'p1', 'Lost_Warehouse', 's1', 'f1', 'A1', '20', '1', 'USD'], [d, 'p2', 'Lost_Warehouse', 's1', 'f1', 'A1', '20', '1', 'USD']), token());
      const rows = await raw('SELECT ReimbursementId id, PersonTokenId t, IsActive a FROM BackendUnderpaid ORDER BY ReimbursementId, PersonTokenId');
      expect(rows.map((r) => `${r.id} ${r.t === TOK.toLowerCase() ? 'P' : 'Q'} ${r.a}`)).toEqual(['p1 P 0', 'p1 Q 1', 'p2 P 1', 'p3 P 1']);
    });

    it('a long reimbursements report reads the existing rows once, never one query per line; a second import updates instead of adding', async () => {
      for (let i = 0; i < 1200; i += 400) {
        await raw(`INSERT INTO ProductCosts (Id, PersonId, PersonTokenId, Region, SKU, FnSKU, ASIN, Cost, Currency, CreatedOn, ModifiedOn) VALUES ${
          Array.from({ length: 400 }, (_, j) => `('${uid()}', '${P}', '${TOK.toLowerCase()}', 'USA', 's${i + j}', 'g${i + j}', 'B${i + j}', 20, 'USD', NOW(), NOW())`).join(', ')}`);
      }
      const lines = (amount: string) => Array.from({ length: 1200 }, (_, i) => ['2026-01-05T10:00:00+00:00', `r${i}`, 'Lost_Warehouse', `s${i}`, `g${i}`, `B${i}`, amount, '1', 'USD']);
      const underGet = vi.spyOn(k.repos.backendUnderpaid as unknown as { get: () => unknown }, 'get');
      await k.repos.backendUnderpaid.storeTabularData(tsv(hdr, ...lines('5')), token());
      expect(underGet).toHaveBeenCalledTimes(1);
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
    const seedItem = async () => {
      await k.repos.backendShipmentItems.insert(item({ asin: 'A1', fnSKU: 'f1', salesPrice: 30, estimatedFeesTotal: 10, currency: 'USD' }), P);
      await cost(20, { asin: 'A1', fnSku: 'f1' });
    };

    it('routes by Reason: D SELLABLE -> Disposed (|Quantity|), M -> Missing, E -> Damaged, valued at the seller\'s cost; others ignored', async () => {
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
      expect(dam[0]).toMatchObject({ ReferenceId: 'e1', ReasonCode: 'E', DiscrepancyUnits: 2, ExpectedAmount: 40, UnitValue: 20, ValuationBasis: 'cost' });
      expect((await raw("SELECT DATE_FORMAT(EventDate, '%Y-%m-%d') d FROM BackendDamagedInventory"))[0].d).toBe('2026-01-02'); // the window counts from the line's date
    });

    it('Amazon\'s 2025-2026 rules: H / K are not claimed, 6 / 7 / U at a reduced share, M and 5 less unreconciled found units (F, N), only sellable disposals', async () => {
      await seedItem();
      await k.repos.backendDamagedInventory.storeTabularData(tsv(hdr,
        row({ r: 'H', u: '2', ref: 'h1' }), row({ r: 'K', u: '2', ref: 'k1' }), row({ r: '6', u: '2', ref: 's6' }), row({ r: 'U', u: '1', ref: 'su' }),
        row({ r: 'M', u: '3', ref: 'm-old', d: '2026-01-01T00:00:00+00:00' }), row({ r: '5', u: '2', ref: 'm-new', d: '2026-01-03T00:00:00+00:00' }),
        row({ r: 'F', u: '2', ref: 'f1' }), row({ r: 'N', u: '2', ref: 'n1' }), // 4 found: the older M line (3) is cancelled, the 5 line keeps 1
        row({ r: 'D', disp: 'EXPIRED', ref: 'exp' }), row({ r: 'D', disp: 'WAREHOUSE_DAMAGED', ref: 'wd' })), token());
      expect(await raw('SELECT ReasonCode r, DiscrepancyUnits d, ExpectedAmount e, ValuationBasis b FROM BackendDamagedInventory ORDER BY ReasonCode')).toEqual([
        { r: '6', d: 2, e: 20, b: 'reduced_cost' }, { r: 'U', d: 1, e: 10, b: 'reduced_cost' }]);
      expect(await raw('SELECT ReferenceId ref, ReasonCode r, DiscrepancyUnits d, ExpectedAmount e FROM BackendMissingInventory')).toEqual([{ ref: 'm-new', r: '5', d: 1, e: 20 }]);
      expect(await raw('SELECT * FROM BackendDisposedInventory')).toHaveLength(0);
    });

    it('a disposal the seller ordered is not claimed (removal orders report), and a row an earlier import stored for it, or for H / K, goes unless it has a case', async () => {
      await seedItem();
      await k.repos.backendDamagedInventory.storeTabularData(tsv(hdr, row({ ref: 'ord-1' }), row({ ref: 'x2', d: '2026-03-10T00:00:00+00:00' }), row({ ref: 'x3', d: '2026-06-01T00:00:00+00:00' })), token());
      expect(await raw('SELECT * FROM BackendDisposedInventory')).toHaveLength(3);
      await raw("INSERT INTO BackendDamagedInventory (Id, PersonId, Region, PersonTokenId, HighlightColor, ASIN, FnSKU, ReasonCode, CaseId, IsActive) VALUES (?, ?, 'USA', ?, 0, 'A1', 'f1', 'H', '', 1), (?, ?, 'USA', ?, 0, 'A1', 'f1', 'K', 'CASE-1', 1)",
        [uid(), P, TOK.toLowerCase(), uid(), P, TOK.toLowerCase()]);
      const ro = ['request-date', 'order-id', 'order-type', 'order-status', 'last-updated-date', 'sku', 'fnsku', 'disposition', 'requested-quantity', 'cancelled-quantity', 'disposed-quantity', 'shipped-quantity', 'in-process-quantity', 'removal-fee', 'currency'];
      await k.repos.removalOrders.storeTabbedData(tsv(ro,
        ['2025-12-01T00:00:00+00:00', 'ord-1', 'Return', 'Completed', '2025-12-20T00:00:00+00:00', 's', 'f1', 'Sellable', '4', '0', '0', '4', '0', '1.5', 'USD'],
        ['2026-03-01T00:00:00+00:00', 'ord-2', 'Disposal', 'Completed', '2026-03-05T00:00:00+00:00', 's', 'f1', 'Sellable', '4', '0', '4', '0', '0', '0.5', 'USD']), token());
      await k.repos.backendDamagedInventory.storeTabularData(tsv(hdr, row({ ref: 'x3', d: '2026-06-01T00:00:00+00:00' })), token());
      // ord-1 matched by reference, x2 by a disposal order of the same FNSKU 5 days earlier; x3 (months later) is still claimed
      expect((await raw('SELECT ReferenceId FROM BackendDisposedInventory WHERE IsActive = 1')).map((r) => r.ReferenceId)).toEqual(['x3']);
      expect((await raw('SELECT ReasonCode r FROM BackendDamagedInventory WHERE IsActive = 1')).map((r) => r.r)).toEqual(['K']); // the case stays
    });

    it('a misplaced / damaged row an earlier import stored goes once Amazon reconciles its line (found or paid), unless it has a case', async () => {
      await seedItem();
      await k.repos.backendDamagedInventory.storeTabularData(tsv(hdr, row({ r: 'M', u: '1', ref: 'm1' }), row({ r: 'M', u: '1', ref: 'm2' }), row({ r: 'M', u: '2', ref: 'm3' }),
        row({ r: 'E', u: '2', ref: 'e1', disp: 'SELLABLE' }), row({ r: 'E', u: '1', ref: 'e2', disp: 'SELLABLE' })), token());
      await raw("UPDATE BackendMissingInventory SET CaseId = 'CASE-2' WHERE ReferenceId = 'm2'");
      // a day later: Amazon paid m1, m2 and e1 (reconciled 0 left), found units cancel m3; e2 is still open
      await k.repos.backendDamagedInventory.storeTabularData(tsv(hdr, row({ r: 'M', u: '0', ref: 'm1' }), row({ r: 'M', u: '0', ref: 'm2' }), row({ r: 'M', u: '2', ref: 'm3' }),
        row({ r: 'F', u: '2', ref: 'found' }), row({ r: 'E', u: '0', ref: 'e1', disp: 'SELLABLE' }), row({ r: 'E', u: '1', ref: 'e2', disp: 'SELLABLE' })), token());
      expect((await raw('SELECT ReferenceId r FROM BackendMissingInventory WHERE IsActive = 1')).map((x) => x.r)).toEqual(['m2']); // the case stays
      expect((await raw('SELECT ReferenceId r FROM BackendDamagedInventory WHERE IsActive = 1')).map((x) => x.r)).toEqual(['e2']);
    });

    it('Receipts lines date the inbound shipments: each shipment\'s EventDate is its first receipt', async () => {
      await k.repos.backendShipments.insert(newBackendShipments({ id: uid(), personId: P, region: 'USA', personTokenId: TOK, shipmentId: 'FBA1' }), P);
      const hdrE = [...hdr, q('Event Type')];
      const rec = (date: string, ref: string) => [...row({ d: date, ref, r: '', q: '5' }), q('Receipts')];
      await k.repos.backendDamagedInventory.storeTabularData(tsv(hdrE, rec('2026-02-10T00:00:00+00:00', 'FBA1'), rec('2026-02-03T00:00:00+00:00', 'FBA1'), rec('2026-02-01T00:00:00+00:00', 'OTHER')), token());
      expect((await raw("SELECT DATE_FORMAT(EventDate, '%Y-%m-%d') d FROM BackendShipments"))[0].d).toBe('2026-02-03');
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

    it('a mixed ledger gives the rows of the row-by-row lookups, under the 2025-2026 rules (K dropped, 7 at half the cost, unsellable disposals dropped)', async () => {
      // shipment items: 12 ASINs; A3 twice (the FIRST one must price the rows), A5 also in CAD
      for (let i = 0; i < 12; i++) await k.repos.backendShipmentItems.insert(item({ asin: `A${i}`, fnSKU: `f${i}`, salesPrice: 20 + i, estimatedFeesTotal: 5, currency: 'USD' }), P);
      await k.repos.backendShipmentItems.insert(item({ asin: 'A3', fnSKU: 'f3', salesPrice: 999, estimatedFeesTotal: 1, currency: 'USD' }), P);
      await k.repos.backendShipmentItems.insert(item({ asin: 'A5', fnSKU: 'f5', salesPrice: 50, estimatedFeesTotal: 5, currency: 'CAD' }), P);
      for (let i = 0; i < 12; i++) await cost(i === 3 ? 18 : 15 + i, { asin: `A${i}`, fnSku: `f${i}` }); // the costs the old rule gave (sale price - fees)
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
            "A0 f0 r2 E SELLABLE 2 30 USD",
            "A0 f0 r2 E SELLABLE 2 30 USD",
            "A0 f0 r5 E SELLABLE 2 30 USD",
            "A0 f0 r8 E SELLABLE 2 30 USD",
            "A10 f10 r2 E SELLABLE 1 25 USD",
            "A10 f10 r2 E SELLABLE 1 25 USD",
            "A10 f10 r2 E SELLABLE 3 75 USD",
            "A10 f10 r5 E SELLABLE 1 25 USD",
            "A10 f10 r5 E SELLABLE 3 75 USD",
            "A10 f10 r8 E SELLABLE 1 25 USD",
            "A10 f10 r8 E SELLABLE 1 25 USD",
            "A10 f10 r8 E SELLABLE 1 25 USD",
            "A10 f10 r8 E SELLABLE 3 75 USD",
            "A10 f10 r8 E SELLABLE 3 75 USD",
            "A3 f3 r0 7 WAREHOUSE_DAMAGED 2 18 USD",
            "A3 f3 r0 7 WAREHOUSE_DAMAGED 2 18 USD",
            "A3 f3 r0 7 WAREHOUSE_DAMAGED 2 18 USD",
            "A3 f3 r3 7 WAREHOUSE_DAMAGED 2 18 USD",
            "A3 f3 r3 7 WAREHOUSE_DAMAGED 2 18 USD",
            "A3 f3 r6 7 WAREHOUSE_DAMAGED 2 18 USD",
            "A7 f7 r0 7 WAREHOUSE_DAMAGED 1 11 USD",
            "A7 f7 r0 7 WAREHOUSE_DAMAGED 3 33 USD",
            "A7 f7 r3 7 WAREHOUSE_DAMAGED 1 11 USD",
            "A7 f7 r3 7 WAREHOUSE_DAMAGED 3 33 USD",
            "A7 f7 r3 7 WAREHOUSE_DAMAGED 3 33 USD",
            "A7 f7 r6 7 WAREHOUSE_DAMAGED 3 33 USD",
          ],
          "disposed": [],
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
      expect(damagedGet).toHaveBeenCalledTimes(2); // the batch, and the clean-up of rows the rules no longer claim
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
      expect(items).not.toHaveBeenCalled(); // valued from Product costs, not the shipment items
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

    it('aggregates discrepancies per shipment, values them at the seller\'s cost, and uses adjustments when present', async () => {
      await k.repos.allShipments.insertRange([ship('S1'), ship('S2'), ship('S3')], P);
      const a = sitem('S1', 'f1', 10, 7), b = sitem('S1', 'f2', 5, 5), c = sitem('S2', 'f1', 4, 4), d = sitem('S3', 'f3', 3, 1);
      await k.repos.shipmentItems.insertRange([a, b, c, d], P);
      await k.repos.shipmentAdjustments.insert(newShipmentAdjustments({ id: uid(), personId: P, shipmentItemId: c.id, region: 'USA', personTokenId: TOK, shipmentId: 'S2', sku: 'x', fnSKU: 'f1', adjustedShipped: 6, adjustedReceived: 2 }), P);
      await k.repos.backendShipmentItems.insertRange([item({ fnSKU: 'f1', reimbursementPerUnit: 15, currency: 'USD' }), item({ fnSKU: 'f2', reimbursementPerUnit: 99, currency: 'USD' }), item({ fnSKU: 'f1', asin: 'other', reimbursementPerUnit: 1, currency: 'EUR' })], P);
      await cost(15, { sku: 'sku-f1', fnSku: 'f1', asin: 'ASIN-A' });
      await cost(99, { sku: 'sku-f2', fnSku: 'f2', asin: 'ASIN-A' });
      await k.repos.backendShipments.processBackendShipmentsOnImport(token());
      const rows = await raw('SELECT * FROM BackendShipments ORDER BY ShipmentId');
      expect(rows.map((r) => r.ShipmentId)).toEqual(['S1', 'S2', 'S3']);
      // S1: shipped 15, received 12, discrepancy 3 (all f1): 3 * cost 15; the currency comes from the token-currency (USD) item row (fix #11)
      expect(rows[0]).toMatchObject({ ShippedQuantity: 15, LocatedQuantity: 12, DiscrepancyQuantity: 3, GrossAmount: 45, ExpectedAmount: 45, ValuationBasis: 'cost', Currency: 'USD', ShipmentName: 'N-S1', HighlightColor: 0, Region: 'USA' });
      // S2: adjusted 6 shipped / 2 received -> 4 * 15
      expect(rows[1]).toMatchObject({ ShippedQuantity: 6, LocatedQuantity: 2, DiscrepancyQuantity: 4, ExpectedAmount: 60 });
      // S3: no cost for f3 -> no amount ("Amazon's estimate"), currency empty
      expect(rows[2]).toMatchObject({ ShippedQuantity: 3, LocatedQuantity: 1, DiscrepancyQuantity: 2, ExpectedAmount: null, ValuationBasis: 'amazon_estimate', Currency: '' });
    });

    it('updates the existing BackendShipments row and ignores shipments without a discrepancy', async () => {
      await k.repos.allShipments.insertRange([ship('S1'), ship('S2')], P);
      await k.repos.shipmentItems.insertRange([sitem('S1', 'f1', 2, 1), sitem('S2', 'f2', 3, 3)], P);
      await k.repos.backendShipmentItems.insert(item({ fnSKU: 'f1', reimbursementPerUnit: 10 }), P);
      await cost(10, { sku: 'sku-f1', fnSku: 'f1' });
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
      await cost(10, { sku: 'sku-f1', fnSku: 'f1' });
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
      for (let i = 0; i < 50; i++) await cost(i, { sku: `sku-f${i}`, fnSku: `f${i}`, asin: `A${i}` });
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

    it('many shipments give the rows of the per-shipment lookups, valued at the seller\'s cost (a product without one adds nothing)', async () => {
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
      await cost(15, { sku: 'sku-f1', fnSku: 'f1' }); await cost(7, { sku: 'sku-f2', fnSku: 'f2' }); await cost(50, { sku: 'sku-f4', fnSku: 'f4' });
      await cost(1000, { sku: 'sku-f6', fnSku: 'f6', token: TOKQ }); // another connection's cost does not count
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
          "P USA S3 null 3 1 2 null  1",
          "P USA S4 null 9 2 7 350  1",
          "P USA S5 null 10 1 9 15 USD, EUR 1",
          "P USA S6 null 1 0 1 null  1",
          "Q USA S4 tenant-q null null null null null 1",
        ]
      `);
    });
  });

  describe('BackendShipments: what Amazon already paid', () => {
    const ship = (shipmentId: string, over = {}) => newAllShipments({ id: uid(), personId: P, personTokenId: TOK, region: 'USA', shipmentId, shipmentName: 'N-' + shipmentId, ...over });
    const sitem = (shipmentId: string, fn: string, shipped: number, received: number) => newShipmentItems({ id: uid(), personId: P, region: 'USA', personTokenId: TOK, shipmentId, sellerSKU: 'sku-' + fn, fulfillmentNetworkSKU: fn, quantityShipped: shipped, quantityReceived: received });
    const claim = (shipmentId: string, eventDate: string | null, over = {}) => newBackendShipments({ id: uid(), personId: P, region: 'USA', personTokenId: TOK, shipmentId,
      eventDate: eventDate ? new Date(eventDate) : null, ...over });
    const h = ['approval-date', 'reimbursement-id', 'case-id', 'amazon-order-id', 'reason', 'fnsku', 'quantity-reimbursed-total', 'amount-total', 'currency-unit', 'original-reimbursement-type'];

    it('paid units come off the claim: matched by shipment id, else case id, else product to the latest earlier shipment short of it', async () => {
      await k.repos.allShipments.insertRange([ship('S1'), ship('S2'), ship('S3'), ship('S4')], P);
      await k.repos.shipmentItems.insertRange([sitem('S1', 'f1', 12, 0), sitem('S1', 'f2', 36, 37), sitem('S2', 'f1', 10, 6), sitem('S3', 'f3', 5, 0), sitem('S4', 'f4', 4, 0)], P);
      await k.repos.backendShipmentItems.insertRange([item({ fnSKU: 'f1', asin: 'A1' }), item({ fnSKU: 'f3', asin: 'A3' }), item({ fnSKU: 'f4', asin: 'A4' })], P);
      await cost(15, { sku: 'sku-f1', fnSku: 'f1', asin: 'A1' });
      await cost(10, { sku: 'sku-f3', fnSku: 'f3', asin: 'A3' });
      await k.repos.backendShipments.insertRange([
        claim('S1', '2026-05-07', { grossAmount: 180, expectedAmount: 180 }), claim('S2', '2026-02-01', { grossAmount: 60, expectedAmount: 60 }),
        claim('S3', '2026-03-01', { grossAmount: 50, expectedAmount: 50, caseId: 'C-3' }), claim('S4', '2026-03-01', { grossAmount: null, expectedAmount: null }),
      ], P);
      // as in Amazon's real report: no shipment id on Lost_Inbound rows (12 x f1 on 19 June is S1's shortage, not the older S2's)
      const n = await k.repos.backendShipments.storeInboundReimbursements(tsv(h,
        ['2026-06-19T00:00:00+00:00', 'r1', 'C-9', '', 'Lost_Inbound', 'f1', '12', '178.68', 'USD', ''],
        ['2026-04-01T00:00:00+00:00', 'r2', 'C-3', '', 'Damaged_Inbound', 'f3', '2', '18', 'USD', ''], // by case id
        ['2026-04-02T00:00:00+00:00', 'r3', '', 'S4', 'Lost_Inbound', 'f4', '4', '40', 'USD', ''], // by shipment id
        ['2026-04-03T00:00:00+00:00', 'r4', '', '', 'Reimbursement_Reversal', 'f4', '-1', '-10', 'USD', 'Lost_Inbound'],
        ['2026-01-10T00:00:00+00:00', 'r5', '', '', 'Lost_Inbound', 'f1', '1', '15', 'USD', ''], // before every shipment of f1: matches none
        ['2026-06-20T00:00:00+00:00', 'r6', '', '', 'Lost_Warehouse', 'f1', '3', '45', 'USD', ''], ['2026-06-21T00:00:00+00:00', 'r7', '', '', 'Lost_Inbound', 'f1', '3', '45', 'EUR', '']), token());
      expect(n).toBe(3);
      expect(await raw('SELECT ShipmentId s, AmazonPaidUnits u, AmazonPaidAmount p, ExpectedAmount e FROM BackendShipments ORDER BY ShipmentId')).toEqual([
        { s: 'S1', u: 12, p: 178.68, e: 0 }, // fully paid: nothing left to claim (the $0.42 a unit below cost is the underpaid claim's business)
        { s: 'S2', u: null, p: null, e: 60 }, // untouched
        { s: 'S3', u: 2, p: 18, e: 30 }, // 3 of 5 units left at cost 10
        { s: 'S4', u: 3, p: 30, e: null }, // 1 unit left, no cost: Amazon's estimate
      ]);
    });

    it('the import keeps a paid shipment\'s netted value, and a shipment with nothing paid keeps its full value', async () => {
      await k.repos.allShipments.insertRange([ship('S1')], P);
      await k.repos.shipmentItems.insertRange([sitem('S1', 'f1', 12, 0)], P);
      await k.repos.backendShipmentItems.insert(item({ fnSKU: 'f1' }), P);
      await cost(15, { sku: 'sku-f1', fnSku: 'f1', asin: 'ASIN-A' });
      await k.repos.backendShipments.processBackendShipmentsOnImport(token());
      expect((await raw('SELECT ExpectedAmount e FROM BackendShipments'))[0].e).toBe(180);
      await k.repos.backendShipments.storeInboundReimbursements(tsv(h, ['2026-06-19T00:00:00+00:00', 'r1', '', '', 'Lost_Inbound', 'f1', '4', '60', 'USD', '']), token());
      expect((await raw('SELECT ExpectedAmount e FROM BackendShipments'))[0].e).toBe(120);
      await k.repos.backendShipments.processBackendShipmentsOnImport(token());
      expect(await raw('SELECT GrossAmount g, ExpectedAmount e, AmazonPaidUnits u FROM BackendShipments')).toEqual([{ g: 180, e: 120, u: 4 }]);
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
