import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { newFeeProtector, type FeeProtector } from '../../src/db/schema/entities.js';
import { applyValuation, claimAmount, postOrderValue, preOrderValue, valuationLabel } from '../../src/claims/valuation.js';
import { parseCost } from '../../src/repositories/productCostsRepository.js';
import { newBackendLostInventory, newBackendShipmentItems, newListingItems, newPersonTokens } from '../../src/db/schema/entities.js';
import { TEST_MYSQL_URL } from '../db/testDb.js';
import { createKit, U, uid, type Kit } from '../repositories/kit.js';

describe('what a unit of a claim is worth (pure)', () => {
  it('units lost before an order are worth the seller\'s cost (a reduced share when they were unsellable already); no cost: Amazon\'s estimate', () => {
    expect(preOrderValue(12)).toEqual({ unitValue: 12, basis: 'cost' });
    expect(preOrderValue(12, 0.5)).toEqual({ unitValue: 6, basis: 'reduced_cost' });
    expect(preOrderValue(null)).toEqual({ unitValue: null, basis: 'amazon_estimate' });
    expect(postOrderValue({ salesPrice: 30, estimatedFeesTotal: 8 })).toEqual({ unitValue: 22, basis: 'sale_price' });
    expect(postOrderValue(undefined)).toEqual({ unitValue: null, basis: 'amazon_estimate' });
  });
  it('the amount: units x value; nothing left to claim is 0 even without a cost (so empty rows are cleaned up); units left without a cost: no amount', () => {
    expect(claimAmount(3, preOrderValue(5))).toBe(15);
    expect(claimAmount(0, preOrderValue(null))).toBe(0);
    expect(claimAmount(-2, preOrderValue(null))).toBe(0);
    expect(claimAmount(2, preOrderValue(null))).toBeNull();
    expect(claimAmount(null, preOrderValue(5))).toBeNull();
    const row = applyValuation(newBackendLostInventory(), 4, preOrderValue(2.5));
    expect([row.unitValue, row.valuationBasis, row.expectedAmount]).toEqual([2.5, 'cost', 10]);
    expect(valuationLabel('amazon_estimate')).toBe("No sourcing cost: Amazon's estimate");
    expect(valuationLabel(null)).toBe('');
  });
  it('a typed cost: a number of 0 or more (currency sign and thousands commas allowed); blank is no cost; anything else is refused', () => {
    expect(parseCost('12.5')).toBe(12.5);
    expect(parseCost(' $1,250.10 ')).toBe(1250.1);
    expect(parseCost(0)).toBe(0);
    expect(parseCost('')).toBeNull();
    expect(parseCost(null)).toBeNull();
    expect(() => parseCost('-1')).toThrow(RangeError);
    expect(() => parseCost('abc')).toThrow(RangeError);
    expect(() => parseCost(Number.NaN)).toThrow(RangeError);
  });
});

describe.skipIf(!TEST_MYSQL_URL)('Product costs (real MySQL)', () => {
  let k: Kit;
  beforeAll(async () => { k = await createKit(); });
  afterAll(async () => { await k?.t.drop(); });
  beforeEach(() => k.reset());

  const P = U(1), Q = U(2), TOK = U(10), TOK_AU = U(11), TOKQ = U(12);
  const raw = async (q: string, args: unknown[] = []) => ((await k.t.pool.query(q, args)) as any)[0] as any[];
  const seed = async () => {
    await k.repos.personTokens.insertRange([
      newPersonTokens({ id: TOK, personId: P, region: 'USA', sellerName: 'US shop', isActive: true }),
      newPersonTokens({ id: TOK_AU, personId: P, region: 'AUS', sellerName: 'AU shop', isActive: true }),
      newPersonTokens({ id: TOKQ, personId: Q, region: 'USA', isActive: true }),
    ], P);
    const item = (tok: string, person: string, sku: string, fn: string, asin: string) => newBackendShipmentItems({ id: uid(), personId: person, personTokenId: tok, region: 'USA', sku, fnSKU: fn, asin, currency: 'USD' });
    await k.repos.backendShipmentItems.insertRange([
      item(TOK, P, 'sku-1', 'FN1', 'A1'), item(TOK, P, 'sku-1', 'FN1', 'A1'), item(TOK, P, 'sku-2', 'FN2', 'A2'), item(TOK_AU, P, 'sku-1', 'FNAU', 'A1'), item(TOKQ, Q, 'sku-q', 'FNQ', 'AQ'),
    ], P);
    await k.repos.listingItems.insert(newListingItems({ id: uid(), personId: P, personTokenId: TOK, region: 'USA', shipmentId: 'S', sku: 'sku-1', fnSKU: 'FN1', asin: 'A1', marketPlaceId: 'M', itemName: 'Blue mug', isActive: true, itemCreated: new Date('2026-01-01T00:00:00Z'), itemLastUpdated: new Date('2026-01-01T00:00:00Z') }), P);
  };

  it('lists every product of the person\'s connections once per SKU, with its title and the cost entered so far; another person\'s products never show', async () => {
    await seed();
    await k.repos.productCosts.save(P, [{ personTokenId: TOK, sku: 'sku-2', cost: 3.25 }]);
    const rows = await k.repos.productCosts.list(P);
    expect(rows.map((r) => `${r.region} ${r.sku} ${r.fnSKU} ${r.asin} ${r.title} ${r.cost} ${r.currency}`)).toEqual([
      'USA sku-1 FN1 A1 Blue mug null USD', 'AUS sku-1 FNAU A1  null AUD', 'USA sku-2 FN2 A2  3.25 USD']);
    expect((await k.repos.productCosts.list(P, TOK_AU)).map((r) => r.sku)).toEqual(['sku-1']);
    expect(await k.repos.productCosts.list(Q, TOK)).toEqual([]);
  });

  it('saving updates in place, a blank cost removes it, a bad cost or someone else\'s account is refused', async () => {
    await seed();
    await k.repos.productCosts.save(P, [{ personTokenId: TOK, sku: 'sku-1', cost: 4 }]);
    await k.repos.productCosts.save(P, [{ personTokenId: TOK.toUpperCase(), sku: 'sku-1', cost: 5 }]);
    expect(await raw('SELECT SKU, FnSKU, ASIN, Cost, Currency FROM ProductCosts')).toEqual([{ SKU: 'sku-1', FnSKU: 'FN1', ASIN: 'A1', Cost: 5, Currency: 'USD' }]);
    await k.repos.productCosts.save(P, [{ personTokenId: TOK, sku: 'sku-1', cost: null }]);
    expect((await raw('SELECT Cost FROM ProductCosts'))[0].Cost).toBeNull();
    await expect(k.repos.productCosts.save(P, [{ personTokenId: TOK, sku: 'sku-1', cost: -3 }])).rejects.toThrow(RangeError);
    await expect(k.repos.productCosts.save(P, [{ personTokenId: TOKQ, sku: 'sku-q', cost: 1 }])).rejects.toThrow('not yours');
  });

  it('the CSV template round-trips: download, fill in Cost, upload (Region picks the connection); a bad line names its line number', async () => {
    await seed();
    const csv = await k.repos.productCosts.downloadTemplate(P);
    expect(csv.split('\r\n')).toEqual(['Region,SKU,FnSKU,ASIN,Title,Cost,Currency,Hazmat', 'USA,sku-1,FN1,A1,Blue mug,,USD,', 'AUS,sku-1,FNAU,A1,,,AUD,', 'USA,sku-2,FN2,A2,,,USD,']);
    const filled = csv.replace('USA,sku-1,FN1,A1,Blue mug,,USD,', 'USA,sku-1,FN1,A1,"Blue mug",7.5,USD,yes').replace('AUS,sku-1,FNAU,A1,,,AUD,', 'AUS,sku-1,FNAU,A1,,"1,200",AUD,no');
    expect(await k.repos.productCosts.uploadTemplate(filled, P)).toBe(3);
    expect((await k.repos.productCosts.list(P)).map((r) => `${r.region} ${r.sku} ${r.cost} ${r.isHazmat}`)).toEqual(['USA sku-1 7.5 true', 'AUS sku-1 1200 false', 'USA sku-2 null null']);
    // an older template without a Hazmat column keeps the flags
    expect(await k.repos.productCosts.uploadTemplate('Region,SKU,Cost\r\nUSA,sku-1,8', P)).toBe(1);
    expect((await k.repos.productCosts.list(P))[0]).toMatchObject({ cost: 8, isHazmat: true });
    expect([...await k.repos.productCosts.hazmatKeys(P)]).toEqual([`${TOK.toLowerCase()}\tsku-1`]);
    await expect(k.repos.productCosts.uploadTemplate('Region,SKU,Cost,Hazmat\r\nUSA,sku-1,1,maybe', P)).rejects.toThrow('Line 2');
    await expect(k.repos.productCosts.uploadTemplate('Region,SKU,Cost\r\nUSA,sku-1,lots', P)).rejects.toThrow('Line 2');
    await expect(k.repos.productCosts.uploadTemplate('Region,SKU,Cost\r\nDEU,sku-1,1', P)).rejects.toThrow('region "DEU"');
    await expect(k.repos.productCosts.uploadTemplate('Region,Price\r\nUSA,1', P)).rejects.toThrow('SKU column and a Cost column');
  });

  it('costIndex finds a claim\'s cost by FnSKU + ASIN, then SKU, then ASIN, for one connection only', async () => {
    await seed();
    await k.repos.productCosts.save(P, [{ personTokenId: TOK, sku: 'sku-1', cost: 4 }, { personTokenId: TOK_AU, sku: 'sku-1', cost: 9 }]);
    const us = await k.repos.productCosts.costIndex(TOK);
    expect(us.find('A1', 'FN1')).toBe(4);
    expect(us.find(null, null, 'sku-1')).toBe(4);
    expect(us.find('A1', 'other')).toBe(4); // falls back to the ASIN
    expect(us.find('A2', 'FN2', 'sku-2')).toBeNull();
    expect((await k.repos.productCosts.costIndex(TOK_AU)).find('A1', 'FNAU')).toBe(9);
    expect((await k.repos.productCosts.costIndex(TOK, 'USA')).kind).toBe('cost');
  });

  it('a product ticked hazmat is priced at hazmat rates when Fee Protector rows are priced again', async () => {
    await seed();
    const fp = (over: Partial<FeeProtector>) => newFeeProtector({ id: uid(), personId: P, region: 'USA', personTokenId: TOK, sku: 'sku-1', fnSKU: 'FN1', asin: 'A1',
      highlightColor: 0, feeProtectorType: 'Amazon', longest: 6, median: 6, shortest: 4, dimensionUnits: 'inches', weight: 2.9, weightUnits: 'pounds',
      salesPrice: 25, fulfillmentFee: 7.13, unitsSold: 10, isActive: true, ...over });
    await k.repos.feeProtector.insertRange([fp({}), fp({ feeProtectorType: 'Actual', weight: 1.9 })], P);
    const actualFee = async () => (await k.repos.feeProtector.refreshActualFees(P)).find((r) => r.feeProtectorType === 'Actual')!.fees;
    expect(await actualFee()).toBe(6.28);
    await k.repos.productCosts.save(P, [{ personTokenId: TOK, sku: 'sku-1', cost: null, isHazmat: true }]);
    expect(await actualFee()).toBe(6.31);
  });

  it('Australia: the index holds Amazon\'s estimated proceeds (sale price minus estimated fees, fee report rows), never the cost entered', async () => {
    await seed();
    await k.repos.productCosts.save(P, [{ personTokenId: TOK_AU, sku: 'sku-1', cost: 9 }]);
    const fp = (over: Partial<FeeProtector>) => newFeeProtector({ id: uid(), personId: P, region: 'AUS', personTokenId: TOK_AU, sku: 'sku-1', fnSKU: 'FNAU', asin: 'A1',
      highlightColor: 0, feeProtectorType: 'Amazon', longest: 1, median: 1, shortest: 1, weight: 1, fees: 11.5, salesPrice: 39.95, isActive: true, ...over });
    await k.repos.feeProtector.insertRange([fp({}), fp({ id: uid(), sku: 'sku-2', fnSKU: 'FN2', asin: 'A2', feeProtectorType: 'Actual', fees: 1 }),
      fp({ id: uid(), sku: 'sku-3', fnSKU: 'FN3', asin: 'A3', salesPrice: null })], P);
    const au = await k.repos.productCosts.costIndex(TOK_AU, 'AUS');
    expect([au.kind, au.region]).toEqual(['proceeds', 'AUS']);
    expect(au.find('A1', 'FNAU')).toBeCloseTo(28.45, 9);
    expect(au.find('A2', 'FN2', 'sku-2')).toBeNull(); // the seller's own measurements row is not Amazon's report
    expect(au.find('A3', 'FN3', 'sku-3')).toBeNull(); // no sale price: no estimate
    expect(preOrderValue(au.find('A1', 'FNAU'), 1, au)).toEqual({ unitValue: expect.closeTo(28.45, 9), basis: 'proceeds' });
    expect(preOrderValue(au.find('A1', 'FNAU'), 0.5, au).basis).toBe('reduced_proceeds');
  });
});
