import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { calculateFees } from '../../src/common/calculateFees.js';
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
    it('upload: creates the Actual row from the Amazon one (fees via CalculateFees, MoneyLost rounded, token id of the Amazon row: fix #12) and updates it next time', async () => {
      await k.repos.feeProtector.insert(fee({ fees: 8, unitsSold: 10, weight: 16, weightUnits: 'ounces' }), P);
      await k.repos.feeProtector.uploadFeeProtectorTemplate([hdr, 'USA,f1,A1,Apparel,12,9,3,inches,32'].join(NL), P);
      let actual = (await raw("SELECT * FROM FeeProtector WHERE FeeProtectorType = 'Actual'"))[0];
      const expectedFees = calculateFees('USA', 12, 9, 3, 32 / 16, 'Apparel');
      expect(actual).toMatchObject({ Longest: 12, Median: 9, Shortest: 3, Weight: 32, Category: 'Apparel', Fees: expectedFees, UnitsSold: 10, FeesCurrency: 'USD', DimensionUnits: 'inches', WeightUnits: 'ounces', PersonTokenId: TOK });
      expect(actual.MoneyLost).toBeCloseTo(Math.round((8 - expectedFees) * 10 * 100) / 100, 6);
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
      await k.repos.feeProtector.insert(fee({ fees: 10, unitsSold: 5 }), P);
      await k.repos.feeProtector.saveEditedRow([vm('Amazon', { category: 'Apparel' }), vm('Actual', { longest: 5, median: 4, shortest: 3, weight: 2 })], P);
      const rows = await raw('SELECT * FROM FeeProtector ORDER BY FeeProtectorType');
      expect(rows.map((r) => [r.FeeProtectorType, r.Category])).toEqual([['Actual', 'Apparel'], ['Amazon', 'Apparel']]);
      const actual = rows[0];
      const f = calculateFees('USA', 5, 4, 3, 2, 'Apparel');
      expect(actual).toMatchObject({ Fees: f, UnitsSold: 5, PersonTokenId: TOK, FeesCurrency: 'USD' }); // fix #12
      expect(actual.MoneyLost).toBeCloseTo(Math.round((10 - f) * 5 * 100) / 100, 6);
      const n = await raw('SELECT * FROM BackendNotifications');
      expect(n).toHaveLength(1);
      expect(n[0]).toMatchObject({ NotificationId: 'A1', NotificationMessage: 'Dimensions / Weight updated in the Fee Protector for this ASIN.', PersonTokenId: TOK, IsDismissed: 0 });
    });

    it('updates an existing Actual row; AUS kg weights are converted to grams; ounces to pounds', async () => {
      await k.repos.feeProtector.insert(fee({ feeProtectorType: 'Actual', region: 'AUS' }), P);
      await k.repos.feeProtector.saveEditedRow([vm('Amazon', { region: 'AUS', weightUnits: 'kg', cost: 20 }), vm('Actual', { longest: 30, median: 20, shortest: 10, weight: 2.5 })], P);
      const a = (await raw("SELECT * FROM FeeProtector WHERE FeeProtectorType = 'Actual'"))[0];
      expect(a.Fees).toBe(calculateFees('AUS', 30, 20, 10, 2500, 'Other'));
      expect(a.Weight).toBe(2.5);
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
    it('compares Amazon vs Actual fees per ASIN (inserts then updates, expected amount = difference * units sold)', async () => {
      await k.repos.feeProtector.insertRange([
        fee({ fees: 10, unitsSold: 3 }), fee({ feeProtectorType: 'Actual', fees: 6, unitsSold: null }),
        fee({ asin: 'A2', fnSKU: 'f2', fees: 4, unitsSold: 2 }), // no Actual for A2 -> nothing
      ], P);
      await k.repos.backendFees.fetchAndStoreData(token());
      const rows = await raw('SELECT * FROM BackendFees');
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ ASIN: 'A1', FnSKU: 'f1', Quantity: 3, ChargedFee: 10, ActualFee: 6, DifferenceInFees: 4, ExpectedAmount: 12, ReimbursedAmount: 0, CaseId: '', CaseStatus: '' });
      await k.repos.feeProtector.storeUnitsSold(newUnitsSoldResponseViewModel({ payload: [newPayloadUnitsSold({ unitCount: 5 })] }), 'A1', P);
      await k.repos.backendFees.fetchAndStoreData(token());
      const after = await raw('SELECT * FROM BackendFees');
      expect(after).toHaveLength(1);
      expect(after[0]).toMatchObject({ Quantity: 5, ExpectedAmount: 20 });
    });

    it('a NULL UnitsSold makes ExpectedAmount NULL (lifted arithmetic) and Quantity 0', async () => {
      await k.repos.feeProtector.insertRange([fee({ fees: 10, unitsSold: null }), fee({ feeProtectorType: 'Actual', fees: 6 })], P);
      await k.repos.backendFees.fetchAndStoreData(token());
      const r = (await raw('SELECT * FROM BackendFees'))[0];
      expect(r).toMatchObject({ Quantity: 0, DifferenceInFees: 4 });
      expect(r.ExpectedAmount).toBeNull();
    });
  });
});
