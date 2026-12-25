import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { newFeeProtector, newListingItems, newPersonTokens } from '../../src/db/schema/entities.js';
import { InvalidOperationError } from '../../src/db/errors.js';
import { FormatError } from '../../src/common/dotnetParse.js';
import { newFeeProtectorViewModel, newPayloadUnitsSold, newUnitsSoldResponseViewModel } from '../../src/models/viewModels.js';
import { TEST_MYSQL_URL } from '../db/testDb.js';
import { createKit, U, uid, type Kit } from './kit.js';

const NL = '\r\n';
const tsv = (...rows: string[][]) => rows.map((r) => r.join('\t')).join(NL);
const P = U(1), Q = U(2), TOK = U(10);

describe.skipIf(!TEST_MYSQL_URL)('FeeProtector + BackendFees (real MySQL)', () => {
  let k: Kit;
  beforeAll(async () => { k = await createKit(); });
  afterAll(async () => { await k?.t.drop(); });
  beforeEach(() => k.reset());

  const token = (over = {}) => newPersonTokens({ id: TOK, personId: P, region: 'USA', ...over });
  const raw = async (sql: string, args: unknown[] = []) => ((await k.t.pool.query(sql, args)) as any)[0] as any[];
  const fee = (over = {}) => newFeeProtector({ id: uid(), personId: P, personTokenId: TOK, region: 'USA', sku: 's1', fnSKU: 'f1', asin: 'A1', feeProtectorType: 'Amazon', category: 'Other', longest: 10, median: 8, shortest: 2, dimensionUnits: 'inches', weight: 16, weightUnits: 'ounces', fees: 5, feesCurrency: 'USD', unitsSold: 10, moneyLost: 0, ...over });
  const listing = (over = {}) => newListingItems({ id: uid(), personId: P, personTokenId: TOK, region: 'USA', shipmentId: 'S1', sku: 's1', fnSKU: 'f1', asin: 'A1', itemName: 'Widget', base64ImageUrl: 'ImageUpload\\x.jpg', itemCreated: new Date('2026-01-01T00:00:00Z'), itemLastUpdated: new Date('2026-01-02T00:00:00Z'), ...over });

  const feesHdr = ['sku', 'fnsku', 'asin', 'longest-side', 'median-side', 'shortest-side', 'unit-of-dimension', 'item-package-weight', 'unit-of-weight', 'estimated-fee-total', 'currency', 'sales-price'];

  describe('storeAmazonTabbedData', () => {
    it('inserts Amazon rows (category Other, MoneyLost 0), skips other currencies, feeds BackendShipmentItems and runs the shipment import', async () => {
      const data = tsv(feesHdr,
        ['s1', 'f1', 'A1', '10.5', '8', '2', 'inches', '1.5', 'pounds', '4.25', 'usd', '20'],
        ['s2', 'f2', 'A2', 'x', '', '', 'cm', '', 'kg', '', 'GBP', '9'],
        ['s3', 'f3', 'A3', '1', '2', '3', 'inches', '4', 'pounds', '1', 'USD', '8']);
      await k.repos.feeProtector.storeAmazonTabbedData(data, token());
      const rows = await raw('SELECT * FROM FeeProtector ORDER BY SKU');
      expect(rows.map((r) => r.SKU)).toEqual(['s1', 's3']);
      expect(rows[0]).toMatchObject({ FeeProtectorType: 'Amazon', Category: 'Other', Longest: 10.5, Median: 8, Shortest: 2, Weight: 1.5, WeightUnits: 'pounds', DimensionUnits: 'inches', Fees: 4.25, FeesCurrency: 'usd', MoneyLost: 0, HighlightColor: 0, Region: 'USA', PersonId: P, PersonTokenId: TOK });
      const items = await raw('SELECT * FROM BackendShipmentItems ORDER BY SKU');
      expect(items).toHaveLength(2);
      expect(items[0]).toMatchObject({ SKU: 's1', FnSKU: 'f1', ASIN: 'A1', SalesPrice: 20, EstimatedFeesTotal: 4.25, ReimbursementPerUnit: 15.75, Currency: 'usd' });
    });

    it('keeps the fulfillment-only fee (US column, else total less referral), the sale price and the product group (QUIRKS #58)', async () => {
      const hdr2 = [...feesHdr, 'your-price', 'product-group', 'estimated-referral-fee-per-unit', 'expected-fulfillment-fee-per-unit'];
      await k.repos.feeProtector.storeAmazonTabbedData(tsv(hdr2,
        ['s1', 'f1', 'A1', '10', '8', '2', 'inches', '1', 'pounds', '9.50', 'USD', '30', '31', 'Kitchen', '4.50', '5.00'],
        ['s2', 'f2', 'A2', '10', '8', '2', 'inches', '1', 'pounds', '9.50', 'USD', '', '28', 'Toy', '4.50', ''],
        ['s3', 'f3', 'A3', '10', '8', '2', 'inches', '1', 'pounds', '9.50', 'USD', '30', '', 'Toy', '', '']), token());
      const rows = await raw('SELECT SKU, FulfillmentFee, SalesPrice, ProductGroup FROM FeeProtector ORDER BY SKU');
      expect(rows).toEqual([
        { SKU: 's1', FulfillmentFee: 5, SalesPrice: 30, ProductGroup: 'Kitchen' },
        { SKU: 's2', FulfillmentFee: 5, SalesPrice: 28, ProductGroup: 'Toy' },
        { SKU: 's3', FulfillmentFee: null, SalesPrice: 30, ProductGroup: 'Toy' },
      ]);
    });

    it('another tenant\'s Amazon row and BackendShipmentItems row with the same keys are not touched; this person gets its own (fix #3)', async () => {
      await k.repos.feeProtector.insert(fee({ personId: Q, fees: 1 }), Q);
      await k.repos.backendShipmentItems.insert((await import('../../src/db/schema/entities.js')).newBackendShipmentItems({ id: uid(), personId: Q, sku: 's1', fnSKU: 'f1', asin: 'A1', currency: 'USD' }), Q);
      await k.repos.feeProtector.storeAmazonTabbedData(tsv(feesHdr, ['s1', 'f1', 'A1', '1', '2', '3', 'in', '4', 'lb', '7', 'USD', '30']), token());
      const rows = await raw('SELECT * FROM FeeProtector');
      expect(rows).toHaveLength(2);
      expect(rows.find((r) => r.PersonId === Q)).toMatchObject({ Fees: 1 });
      expect(rows.find((r) => r.PersonId === P)).toMatchObject({ Fees: 7, Longest: 1 });
      const items = await raw('SELECT * FROM BackendShipmentItems');
      expect(items).toHaveLength(2);
      expect(items.find((r) => r.PersonId === P)).toMatchObject({ SalesPrice: 30, EstimatedFeesTotal: 7, ReimbursementPerUnit: 23 });
      // a second import updates P's own rows
      await k.repos.feeProtector.storeAmazonTabbedData(tsv(feesHdr, ['s1', 'f1', 'A1', '1', '2', '3', 'in', '4', 'lb', '8', 'USD', '30']), token());
      expect((await raw('SELECT PersonId, Fees FROM FeeProtector ORDER BY PersonId'))).toHaveLength(2);
      expect((await raw('SELECT Fees FROM FeeProtector WHERE PersonId = ?', [P]))[0].Fees).toBe(8);
    });

    it('a mixed fee report gives the same rows as the original row-by-row lookups (golden result recorded before the batched lookups)', async () => {
      const { newBackendShipmentItems } = await import('../../src/db/schema/entities.js');
      const sitem = (over = {}) => newBackendShipmentItems({ id: uid(), personId: P, region: 'USA', personTokenId: TOK, sku: 'seed', fnSKU: 'f1', asin: 'A1', salesPrice: 1, estimatedFeesTotal: 1, reimbursementPerUnit: 0, currency: 'USD', ...over });
      // FeeProtector: A1 twice (the FIRST must be updated), A2 soft-deleted (still matched: no IsActive filter), A3 only as Actual, A5 under another SKU, Q's A1
      await k.repos.feeProtector.insert(fee({ category: 'first' }), P);
      await k.repos.feeProtector.insert(fee({ category: 'second' }), P);
      await k.repos.feeProtector.insert(fee({ sku: 's2', fnSKU: 'f2', asin: 'A2', category: 'deleted' }), P);
      await k.repos.feeProtector.insert(fee({ sku: 's3', fnSKU: 'f3', asin: 'A3', feeProtectorType: 'Actual', category: 'actual' }), P);
      await k.repos.feeProtector.insert(fee({ sku: 'other', fnSKU: 'f5', asin: 'A5', category: 'other-sku' }), P);
      await k.repos.feeProtector.insert(fee({ personId: Q, category: 'tenant-q' }), Q);
      await raw("UPDATE FeeProtector SET IsActive = 0 WHERE Category = 'deleted'");
      // BackendShipmentItems: A1/f1 twice (FIRST wins), A2/f2 inactive (not matched), A4 with two FnSKUs, Q's A1/f1
      await k.repos.backendShipmentItems.insert(sitem({ sku: 'first' }), P);
      await k.repos.backendShipmentItems.insert(sitem({ sku: 'second' }), P);
      await k.repos.backendShipmentItems.insert(sitem({ sku: 'inactive', fnSKU: 'f2', asin: 'A2' }), P);
      await raw("UPDATE BackendShipmentItems SET IsActive = 0 WHERE SKU = 'inactive'");
      await k.repos.backendShipmentItems.insert(sitem({ sku: 'a4-x', fnSKU: 'f4x', asin: 'A4' }), P);
      await k.repos.backendShipmentItems.insert(sitem({ sku: 'a4-y', fnSKU: 'f4y', asin: 'A4' }), P);
      await k.repos.backendShipmentItems.insert(sitem({ personId: Q, sku: 'tenant-q' }), Q);
      const line = (sku: string, fn: string, asin: string, fees: string, cur = 'USD', price = '30') => [sku, fn, asin, '1', '2', '3', 'in', '4', 'lb', fees, cur, price];
      await k.repos.feeProtector.storeAmazonTabbedData(tsv(feesHdr,
        line('s1', 'f1', 'A1', '7'), line('s1', 'f1', 'A1', '8'), // the same key twice: the first line wins
        line('s2', 'f2', 'A2', '6'),
        line('s3', 'f3', 'A3', '5'),
        line('s4', 'f4y', 'A4', '4', 'usd'), line('s4', 'f4z', 'A4', '3'),
        line('s5', 'f5', 'A5', '2'),
        line('s1', 'f1', 'a1', '9'), // another case: the ordinal compare does not match A1
        line('s6', 'f6', 'A6', '1'), line('s6', 'f6', 'A6', '1.5'), // a new key twice: inserted twice, as before
        line('s1', 'f1', 'A1', '99', 'EUR')), token());
      const fp = (await raw('SELECT PersonId, SKU, FnSKU, ASIN, FeeProtectorType, Category, Fees, IsActive FROM FeeProtector ORDER BY PersonId, ASIN, SKU, FnSKU, FeeProtectorType, Category, Fees'))
        .map((r) => `${r.PersonId === P ? 'P' : 'Q'} ${r.SKU} ${r.FnSKU} ${r.ASIN} ${r.FeeProtectorType} ${r.Category} ${r.Fees} ${r.IsActive}`);
      const bsi = (await raw('SELECT PersonId, SKU, FnSKU, ASIN, SalesPrice, EstimatedFeesTotal, ReimbursementPerUnit, Currency, IsActive FROM BackendShipmentItems ORDER BY PersonId, ASIN, FnSKU, SKU, EstimatedFeesTotal'))
        .map((r) => `${r.PersonId === P ? 'P' : 'Q'} ${r.SKU} ${r.FnSKU} ${r.ASIN} ${r.SalesPrice} ${r.EstimatedFeesTotal} ${r.ReimbursementPerUnit} ${r.Currency} ${r.IsActive}`);
      expect({ fp, bsi }).toMatchInlineSnapshot(`
        {
          "bsi": [
            "P first f1 A1 30 7 23 USD 1",
            "P s1 f1 a1 30 9 21 USD 1",
            "P second f1 A1 1 1 0 USD 1",
            "P inactive f2 A2 1 1 0 USD 0",
            "P s2 f2 A2 30 6 24 USD 1",
            "P s3 f3 A3 30 5 25 USD 1",
            "P a4-x f4x A4 1 1 0 USD 1",
            "P a4-y f4y A4 30 4 26 usd 1",
            "P s4 f4z A4 30 3 27 USD 1",
            "P s5 f5 A5 30 2 28 USD 1",
            "P s6 f6 A6 30 1 29 USD 1",
            "P s6 f6 A6 30 1.5 28.5 USD 1",
            "Q tenant-q f1 A1 1 1 0 USD 1",
          ],
          "fp": [
            "P s1 f1 A1 Amazon first 7 1",
            "P s1 f1 a1 Amazon Other 9 1",
            "P s1 f1 A1 Amazon second 5 1",
            "P s2 f2 A2 Amazon deleted 6 0",
            "P s3 f3 A3 Actual actual 5 1",
            "P s3 f3 A3 Amazon Other 5 1",
            "P s4 f4y A4 Amazon Other 4 1",
            "P s4 f4z A4 Amazon Other 3 1",
            "P other f5 A5 Amazon other-sku 5 1",
            "P s5 f5 A5 Amazon Other 2 1",
            "P s6 f6 A6 Amazon Other 1 1",
            "P s6 f6 A6 Amazon Other 1.5 1",
            "Q s1 f1 A1 Amazon tenant-q 5 1",
          ],
        }
      `);
    });

    it('a long fee report is looked up per batch of 500 ASINs, never one query per line; a second import updates instead of adding', async () => {
      const lines = Array.from({ length: 1200 }, (_, i) => [`s${i}`, `f${i}`, `B${i}`, '1', '2', '3', 'in', '4', 'lb', '2', 'USD', '10']);
      const feeGet = vi.spyOn(k.repos.feeProtector as unknown as { get: () => unknown }, 'get');
      const items = vi.spyOn(k.repos.backendShipmentItems, 'getActiveForPersonAsins');
      const perLine = vi.spyOn(k.repos.backendShipmentItems, 'getEntities');
      await k.repos.feeProtector.storeAmazonTabbedData(tsv(feesHdr, ...lines), token());
      expect(feeGet).toHaveBeenCalledTimes(3);
      expect(items.mock.calls.map((c) => c[1].length)).toEqual([500, 500, 200]);
      expect(perLine).not.toHaveBeenCalled(); // (the shipment import afterwards reads nothing: no shipment has a discrepancy)
      expect((await raw('SELECT COUNT(*) n FROM FeeProtector'))[0].n).toBe(1200);
      expect((await raw('SELECT COUNT(*) n FROM BackendShipmentItems'))[0].n).toBe(1200);
      await k.repos.feeProtector.storeAmazonTabbedData(tsv(feesHdr, ...lines.map((l) => l.map((c, i) => (i === 9 ? '3' : c)))), token());
      expect(await raw('SELECT COUNT(*) n, MIN(Fees) lo FROM FeeProtector')).toEqual([{ n: 1200, lo: 3 }]);
      expect(await raw('SELECT COUNT(*) n, MIN(EstimatedFeesTotal) lo FROM BackendShipmentItems')).toEqual([{ n: 1200, lo: 3 }]);
      vi.restoreAllMocks();
    });

    it('an unknown column in the header throws once a row needs it', async () => {
      await expect(k.repos.feeProtector.storeAmazonTabbedData(tsv(['sku', 'fnsku', 'asin', 'currency'], ['a', 'b', 'c', 'USD']), token())).rejects.toThrow();
    });
  });

  describe('units sold and lookups', () => {
    it('storeUnitsSold sets the first payload count on every active row of the ASIN for that person; empty payload sets 0', async () => {
      await k.repos.feeProtector.insertRange([fee({ unitsSold: null }), fee({ feeProtectorType: 'Actual', unitsSold: null }), fee({ asin: 'A2', unitsSold: 5 }), fee({ personId: Q, unitsSold: 7 })], P);
      await k.repos.feeProtector.storeUnitsSold(newUnitsSoldResponseViewModel({ payload: [newPayloadUnitsSold({ unitCount: 42 })] }), 'A1', P);
      expect((await raw("SELECT UnitsSold u, PersonId p, ASIN a FROM FeeProtector ORDER BY ASIN, PersonId")).map((r) => [r.a, r.u])).toContainEqual(['A1', 42]);
      expect(await raw('SELECT * FROM FeeProtector WHERE UnitsSold = 42')).toHaveLength(2);
      expect(await raw('SELECT * FROM FeeProtector WHERE UnitsSold = 7')).toHaveLength(1); // the other person is untouched
      await k.repos.feeProtector.storeUnitsSold(newUnitsSoldResponseViewModel({ payload: [] }), 'A1', P);
      expect(await raw('SELECT * FROM FeeProtector WHERE ASIN = ? AND PersonId = ? AND UnitsSold = 0', ['A1', P])).toHaveLength(2);
    });

    it('getAllByPersonId / getAllASINs / getAllByASINs honour IsActive and the person (fix #3)', async () => {
      const a = fee({ asin: 'A1' }), b = fee({ asin: 'A2' }), c = fee({ asin: 'A1', personId: Q });
      await k.repos.feeProtector.insertRange([a, b, c], P);
      await k.repos.feeProtector.delete(b, P);
      expect((await k.repos.feeProtector.getAllASINs(P))).toEqual(['A1']);
      expect((await k.repos.feeProtector.getAllByASINs(['A1', 'A2'], P)).map((r) => r.personId)).toEqual([P]);
    });
  });

  describe('grid + CSV', () => {
    it('grid groups by (ASIN, type) and takes the first row of each group; listing supplies image/title with defaults', async () => {
      await k.repos.feeProtector.insertRange([fee({ asin: 'A1', feeProtectorType: 'Amazon', unitsSold: null, moneyLost: null }), fee({ asin: 'A1', feeProtectorType: 'Actual', fees: 3, highlightColor: 2 }), fee({ asin: 'A2', fnSKU: 'f2', sku: 's2' })], P);
      await k.repos.listingItems.insertRange([listing(), listing({ shipmentId: 'S2', itemName: 'Second' })], P);
      const grid = await k.repos.feeProtector.getFeeProtectorGridViewModel(P);
      expect(grid).toHaveLength(3);
      const amazon = grid.find((g) => g.asin === 'A1' && g.feeType === 'Amazon')!;
      expect(amazon).toMatchObject({ title: 'Widget', base64ImageUrl: 'ImageUpload\\x.jpg', unitsSold: 0, moneyLost: 0, cost: 5, currency: 'USD' });
      expect(grid.find((g) => g.asin === 'A1' && g.feeType === 'Actual')).toMatchObject({ cost: 3, highlightColor: 2, title: 'Widget' });
      expect(grid.find((g) => g.asin === 'A2')).toMatchObject({ title: '--Item name not found--', base64ImageUrl: '' });
    });

    it('download template: CSV with CRLF, Actual preferred over Amazon, and the count++ quirk skips the row after an Actual (PARITY-QUIRK 13)', async () => {
      await k.repos.feeProtector.insertRange([
        fee({ asin: 'A1', fnSKU: 'f1', sku: 's1', feeProtectorType: 'Amazon', category: 'Apparel', weight: 1.005 }),
        fee({ asin: 'A1', fnSKU: 'f1', sku: 's1', feeProtectorType: 'Actual', category: 'Other', longest: 2.675, median: 1, shortest: 1, weight: 3 }),
        fee({ asin: 'A2', fnSKU: 'f2', sku: 's2' }),
        fee({ asin: 'A3', fnSKU: 'f3', sku: 's3' }),
      ], P);
      await k.repos.listingItems.insertRange([listing(), listing({ fnSKU: 'f2', sku: 's2', asin: 'A2' }), listing({ fnSKU: 'f3', sku: 's3', asin: 'A3' })], P);
      const csv = await k.repos.feeProtector.downloadFeeProtectorTemplate(P);
      expect(csv.split(NL)).toEqual([
        'Region,FnSKU,ASIN,Category(Apparel/Other),Longest,Median,Shortest,DimensionUnits,Weight,WeightUnits',
        'USA,f1,A1,Other,2.68,1,1,inches,3,ounces',
        'USA,f2,A2,Other,10,8,2,inches,16,ounces',
        'USA,f3,A3,Other,10,8,2,inches,16,ounces',
      ]);
    });

    it('download template: an Actual row at the head of the list no longer hides the next group (fix #13)', async () => {
      await k.repos.feeProtector.insertRange([
        fee({ asin: 'A1', fnSKU: 'f1', sku: 's1', feeProtectorType: 'Actual' }),
        fee({ asin: 'A2', fnSKU: 'f2', sku: 's2' }),
        fee({ asin: 'A3', fnSKU: 'f3', sku: 's3' }),
      ], P);
      await k.repos.listingItems.insertRange([listing(), listing({ fnSKU: 'f2', sku: 's2', asin: 'A2' }), listing({ fnSKU: 'f3', sku: 's3', asin: 'A3' })], P);
      const lines = (await k.repos.feeProtector.downloadFeeProtectorTemplate(P)).split(NL);
      expect(lines.slice(1).map((l) => l.split(',')[2])).toEqual(['A1', 'A2', 'A3']); // every item once
    });

    it('download template returns "" when there is nothing to export', async () => {
      expect(await k.repos.feeProtector.downloadFeeProtectorTemplate(P)).toBe('');
    });

    const hdr = 'Region,FnSKU,ASIN,Category(Apparel/Other),Longest,Median,Shortest,DimensionUnits,Weight,WeightUnits';
    it('upload: creates the Actual row from the Amazon one (correct fulfillment fee from the rate card, money lost, token id of the Amazon row: fix #12) and updates it next time', async () => {
      await k.repos.feeProtector.insert(fee({ fees: 8, fulfillmentFee: 6, unitsSold: 10, weight: 16, weightUnits: 'ounces' }), P);
      await k.repos.feeProtector.uploadFeeProtectorTemplate([hdr, 'USA,f1,A1,Apparel,12,9,0.5,inches,8'].join(NL), P);
      let actual = (await raw("SELECT * FROM FeeProtector WHERE FeeProtectorType = 'Actual'"))[0];
      // US 2026 apparel, $10-$50 column: Amazon's 10x8x2 in / 1 lb is large standard 1-1.25 lb ($5.87), the seller's 12x9x0.5 in / 8 oz is
      // small standard 6-8 oz ($3.69): the correct fee is the charged $6.00 less the $2.18 difference
      expect(actual).toMatchObject({ Longest: 12, Median: 9, Shortest: 0.5, Weight: 8, Category: 'Apparel', Fees: 3.82, MoneyLost: 21.8, UnitsSold: 10, FeesCurrency: 'USD', DimensionUnits: 'inches', WeightUnits: 'ounces', PersonTokenId: TOK });
      await k.repos.feeProtector.uploadFeeProtectorTemplate([hdr, 'USA,f1,A1,Other,1,1,1,inches,1'].join(NL), P);
      actual = (await raw("SELECT * FROM FeeProtector WHERE FeeProtectorType = 'Actual'"))[0];
      expect(actual).toMatchObject({ Longest: 1, Category: 'Other', Weight: 1 });
      expect(await raw("SELECT * FROM FeeProtector WHERE FeeProtectorType = 'Actual'")).toHaveLength(1);
    });

    it('upload: non-numeric dimensions throw FormatException (Convert.ToDouble); unmatched lines are ignored', async () => {
      await k.repos.feeProtector.insert(fee(), P);
      await expect(k.repos.feeProtector.uploadFeeProtectorTemplate([hdr, 'USA,f1,A1,Other,abc,1,1,in,1'].join(NL), P)).rejects.toBeInstanceOf(FormatError);
      await k.repos.feeProtector.uploadFeeProtectorTemplate([hdr, 'USA,nope,NOPE,Other,1,1,1,in,1'].join(NL), P);
      expect(await raw('SELECT * FROM FeeProtector')).toHaveLength(1);
    });

    it('upload: the same line twice over an existing Actual row: the last line wins (fix #46)', async () => {
      await k.repos.feeProtector.insertRange([fee(), fee({ feeProtectorType: 'Actual' })], P);
      await k.repos.feeProtector.uploadFeeProtectorTemplate([hdr, 'USA,f1,A1,Other,1,1,1,in,1', 'USA,f1,A1,Other,2,2,2,in,2'].join(NL), P);
      expect((await raw("SELECT Longest l FROM FeeProtector WHERE FeeProtectorType = 'Actual'"))[0].l).toBe(2);
    });
  });

  describe('saveEditedRow', () => {
    const vm = (type: string, over = {}) => newFeeProtectorViewModel({ feeType: type, region: 'USA', sku: 's1', fnSKU: 'f1', asin: 'A1', category: 'Other', weightUnits: 'pounds', dimensionUnits: 'inches', currency: 'USD', cost: 10, unitsSold: 5, personTokenId: TOK, ...over });

    it('creates the Actual row when missing, updates the Amazon category, and writes a notification', async () => {
      await k.repos.feeProtector.insert(fee({ fees: 10, fulfillmentFee: 7, unitsSold: 5 }), P);
      await k.repos.feeProtector.saveEditedRow([vm('Amazon', { category: 'Apparel' }), vm('Actual', { longest: 5, median: 4, shortest: 3, weight: 2 })], P);
      const rows = await raw('SELECT * FROM FeeProtector ORDER BY FeeProtectorType');
      expect(rows.map((r) => [r.FeeProtectorType, r.Category])).toEqual([['Actual', 'Apparel'], ['Amazon', 'Apparel']]);
      // in the Amazon row's units (ounces): 5x4x3 in / 2 oz is large standard on its 6.9 oz dimensional weight, 4-8 oz ($4.50), against Amazon's $5.87: 7 - 1.37
      expect(rows[0]).toMatchObject({ Fees: 5.63, MoneyLost: 6.85, UnitsSold: 5, PersonTokenId: TOK, FeesCurrency: 'USD' }); // fix #12
      const n = await raw('SELECT * FROM BackendNotifications');
      expect(n).toHaveLength(1);
      expect(n[0]).toMatchObject({ NotificationId: 'A1', NotificationMessage: 'Dimensions / Weight updated in the Fee Protector for this ASIN.', PersonTokenId: TOK, IsDismissed: 0 });
    });

    it('updates an existing Actual row without an Amazon row: priced on the AU card in the form\'s units (kg)', async () => {
      await k.repos.feeProtector.insert(fee({ feeProtectorType: 'Actual', region: 'AUS' }), P);
      await k.repos.feeProtector.saveEditedRow([vm('Amazon', { region: 'AUS', weightUnits: 'kg', dimensionUnits: 'cm', cost: 20 }), vm('Actual', { longest: 30, median: 20, shortest: 10, weight: 2.5 })], P);
      const a = (await raw("SELECT * FROM FeeProtector WHERE FeeProtectorType = 'Actual'"))[0];
      expect(a).toMatchObject({ Fees: 9.86, Weight: 2.5, WeightUnits: 'kg', MoneyLost: 0 }); // parcel 2-3 kg, column D
    });

    it('saving the same values again writes no second notification (fix #12)', async () => {
      await k.repos.feeProtector.insert(fee({ fees: 10, unitsSold: 5 }), P);
      const rows = [vm('Amazon'), vm('Actual', { longest: 5, median: 4, shortest: 3, weight: 2 })];
      await k.repos.feeProtector.saveEditedRow(rows, P);
      await k.repos.feeProtector.saveEditedRow(rows, P);
      expect(await raw('SELECT * FROM BackendNotifications')).toHaveLength(1);
    });

    it('CSV cells with commas are quoted on download and read back on upload (fix #13)', async () => {
      await k.repos.feeProtector.insert(fee({ dimensionUnits: 'in, approx' }), P);
      await k.repos.listingItems.insert(listing(), P);
      const csv = await k.repos.feeProtector.downloadFeeProtectorTemplate(P);
      expect(csv.split(NL)[1]).toContain('"in, approx"');
      const { parseCsvLine } = await import('../../src/repositories/feeProtectorRepository.js');
      expect(parseCsvLine('USA,"a, ""b""",x')).toEqual(['USA', 'a, "b"', 'x']);
    });

    it('does nothing (no notification) unless both an Amazon and an Actual view model are supplied', async () => {
      await k.repos.feeProtector.saveEditedRow([vm('Amazon')], P);
      expect(await raw('SELECT * FROM BackendNotifications')).toHaveLength(0);
    });
  });

  it('saveHighlightColor updates an active row only', async () => {
    const a = fee(); const b = fee({ asin: 'A2' });
    await k.repos.feeProtector.insertRange([a, b], P);
    await k.repos.feeProtector.delete(b, P);
    await k.repos.feeProtector.saveHighlightColor(a.id, 4, P);
    await k.repos.feeProtector.saveHighlightColor(b.id, 4, P);
    expect((await raw('SELECT HighlightColor h FROM FeeProtector ORDER BY ASIN')).map((r) => r.h)).toEqual([4, 0]);
  });

  describe('BackendFees.fetchAndStoreData', () => {
    // Amazon measures 10x8x2 in / 16 oz (large standard 1-1.25 lb, $5.04); the seller 12x9x0.5 in / 8 oz (small standard 6-8 oz, $3.54)
    const seller = { feeProtectorType: 'Actual', longest: 12, median: 9, shortest: 0.5, weight: 8, fees: 99 };

    it('claims the fulfillment fee charged above the correct one times the units sold (inserts then updates; the Actual row is priced again)', async () => {
      await k.repos.feeProtector.insertRange([
        fee({ fees: 10, fulfillmentFee: 6, unitsSold: 3 }), fee({ ...seller, unitsSold: null }),
        fee({ asin: 'A2', fnSKU: 'f2', fees: 4, fulfillmentFee: 3, unitsSold: 2 }), // no Actual for A2 -> nothing
      ], P);
      await k.repos.backendFees.fetchAndStoreData(token());
      const rows = await raw('SELECT * FROM BackendFees');
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ ASIN: 'A1', FnSKU: 'f1', Quantity: 3, ChargedFee: 6, ActualFee: 4.5, DifferenceInFees: 1.5, ExpectedAmount: 4.5, ReimbursedAmount: 0, CaseId: '', CaseStatus: '' });
      expect((await raw("SELECT Fees, MoneyLost, UnitsSold FROM FeeProtector WHERE FeeProtectorType = 'Actual'"))[0]).toMatchObject({ Fees: 4.5, MoneyLost: 4.5, UnitsSold: 3 });
      await k.repos.feeProtector.storeUnitsSold(newUnitsSoldResponseViewModel({ payload: [newPayloadUnitsSold({ unitCount: 5 })] }), 'A1', P);
      await k.repos.backendFees.fetchAndStoreData(token());
      const after = await raw('SELECT * FROM BackendFees');
      expect(after).toHaveLength(1);
      expect(after[0]).toMatchObject({ Quantity: 5, ExpectedAmount: 7.5 });
    });

    it('the referral fee is not an overcharge: same measurements, no claim, whatever the total fee', async () => {
      await k.repos.feeProtector.insertRange([fee({ fees: 10, fulfillmentFee: 5, unitsSold: 4 }), fee({ feeProtectorType: 'Actual', fees: 1 })], P);
      await k.repos.backendFees.fetchAndStoreData(token());
      expect(await raw('SELECT * FROM BackendFees')).toHaveLength(0);
    });

    it('without Amazon\'s fulfillment fee no claim is made, and an existing one loses its amount', async () => {
      await k.repos.feeProtector.insertRange([fee({ fees: 10, fulfillmentFee: 6, unitsSold: 3 }), fee(seller)], P);
      await k.repos.backendFees.fetchAndStoreData(token());
      await k.t.pool.query("UPDATE FeeProtector SET FulfillmentFee = NULL WHERE FeeProtectorType = 'Amazon'");
      await k.repos.backendFees.fetchAndStoreData(token());
      const r = (await raw('SELECT * FROM BackendFees'))[0];
      expect(r.ChargedFee).toBeNull();
      expect(r.ExpectedAmount).toBeNull();
      await k.t.pool.query('DELETE FROM BackendFees');
      await k.repos.backendFees.fetchAndStoreData(token());
      expect(await raw('SELECT * FROM BackendFees')).toHaveLength(0);
    });

    it('what Amazon refunded itself after re-measuring is taken off: credits of the window\'s orders, shared out by units, never below 0', async () => {
      await k.repos.feeProtector.insertRange([fee({ fees: 10, fulfillmentFee: 6, unitsSold: 3 }), fee(seller)], P); // 1.5 x 3 = 4.5 overcharged
      const at = (d: string) => new Date(`${d}T12:00:00Z`);
      const e = (eventType: 'sale' | 'fee_credit', orderId: string, sku: string, key: string, day: string, quantity: number, amount: number) =>
        ({ eventType, orderId, sku, eventKey: key, fnSku: null, asin: null, eventDate: at(day), quantity, amount, currency: 'USD', detail: null });
      await k.repos.returnEvents.store([
        e('sale', 'o-1', 's1', 'i1', '2026-02-01', 1, 6), e('sale', 'o-1', 'other', 'i2', '2026-02-01', 1, 6), e('fee_credit', 'o-1', '', 'c1', '2026-02-10', 0, 1), // half is s1's
        e('sale', 'o-2', 's1', 'i3', '2026-02-02', 2, 12), e('fee_credit', 'o-2', '', 'c2', '2026-02-10', 0, 0.8),
        e('sale', 'o-3', 's1', 'i4', '2025-11-01', 1, 6), e('fee_credit', 'o-3', '', 'c3', '2026-02-10', 0, 5), // sold before the 90 days
        e('fee_credit', 'o-4', '', 'c4', '2026-02-10', 0, 9), // no line kept for the order
      ], token());
      await k.repos.backendFees.fetchAndStoreData(token());
      expect((await raw('SELECT * FROM BackendFees'))[0]).toMatchObject({ DifferenceInFees: 1.5, Quantity: 3, CreditedAmount: 1.3, ExpectedAmount: 3.2 });
      await k.repos.returnEvents.store([e('fee_credit', 'o-2', '', 'c5', '2026-02-20', 0, 10)], token());
      await k.repos.backendFees.fetchAndStoreData(token());
      expect((await raw('SELECT * FROM BackendFees'))[0]).toMatchObject({ CreditedAmount: 11.3, ExpectedAmount: 0 });
    });

    it('a NULL UnitsSold gives Quantity 0 and nothing to claim', async () => {
      await k.repos.feeProtector.insertRange([fee({ fees: 10, fulfillmentFee: 6, unitsSold: null }), fee(seller)], P);
      await k.repos.backendFees.fetchAndStoreData(token());
      expect((await raw('SELECT * FROM BackendFees'))[0]).toMatchObject({ Quantity: 0, DifferenceInFees: 1.5, ExpectedAmount: 0 });
    });
  });
});
