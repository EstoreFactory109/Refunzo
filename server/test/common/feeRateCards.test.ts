import { describe, expect, it } from 'vitest';
import { auColumn, cardFor, fulfillmentFee, type FeeInput } from '../../src/common/feeRateCards/index.js';
import { correctFulfillmentFee, moneyLostOf } from '../../src/repositories/feeProtectorRepository.js';
import { newFeeProtector, type FeeProtector } from '../../src/db/schema/entities.js';

const us = (over: Partial<FeeInput>): FeeInput => ({
  region: 'USA', longest: 10, median: 8, shortest: 4, dimensionUnits: 'inches', weight: 1, weightUnits: 'pounds', price: 25, apparel: false, productGroup: null,
  day: '2026-03-01', ...over,
});
const au = (over: Partial<FeeInput>): FeeInput => ({
  region: 'AUS', longest: 30, median: 20, shortest: 10, dimensionUnits: 'centimeters', weight: 400, weightUnits: 'grams', price: 25, apparel: false, productGroup: null,
  day: '2026-07-01', ...over,
});

describe('rate card choice', () => {
  it('picks the card in force on the day; before the first card, the first one; no card for other marketplaces', () => {
    expect(cardFor('USA', '2026-06-01')!.name).toBe('US 2026');
    expect(cardFor('USA', '2027-01-14')!.name).toBe('US 2026');
    expect(cardFor('USA', '2027-01-15')!.name).toBe('US 2027');
    expect(cardFor('USA', '2025-05-01')!.name).toBe('US 2026');
    expect(cardFor('AUS', '2026-12-23')!.name).toBe('AU Jun 2026');
    expect(cardFor('GBR', '2026-12-23')).toBeNull();
    expect(fulfillmentFee(us({ region: 'GBR' }))).toBeNull();
  });

  it('cannot price an item without sides or weight', () => {
    expect(fulfillmentFee(us({ longest: null }))).toBeNull();
    expect(fulfillmentFee(us({ weight: 0 }))).toBeNull();
  });
});

describe('US tiers and bands (2026 card, before the 17 Apr 2026 surcharge)', () => {
  it('small standard is priced on unit weight, per price column, apparel apart', () => {
    const small = us({ longest: 12, median: 9, shortest: 0.5, weight: 5, weightUnits: 'ounces' });
    expect(fulfillmentFee(small)).toMatchObject({ tier: 'Small standard', fee: 3.45 });
    expect(fulfillmentFee({ ...small, price: 8 })!.fee).toBe(2.56);
    expect(fulfillmentFee({ ...small, price: 60 })!.fee).toBe(3.71);
    expect(fulfillmentFee({ ...small, apparel: true })!.fee).toBe(3.59);
    // the limits are inclusive: exactly 15 x 12 x 0.75 in and 16 oz is still small standard
    expect(fulfillmentFee(us({ longest: 15, median: 12, shortest: 0.75, weight: 16, weightUnits: 'oz' }))).toMatchObject({ tier: 'Small standard', fee: 3.96 });
  });

  it('an item over one small-standard side is large standard (any single side moves it up, sides in any order)', () => {
    // 10 x 8 x 4 in was priced as small standard by the 2022 ladder; dimensional weight 320/139 = 2.30 lb beats 1 lb
    expect(fulfillmentFee(us({ longest: 4, median: 10, shortest: 8 }))).toMatchObject({ tier: 'Large standard', fee: 6.1 });
    expect(fulfillmentFee(us({ longest: 17, median: 10, shortest: 3, weight: 5 }))).toMatchObject({ tier: 'Large standard' });
  });

  it('large standard above 3 lb adds $0.08 per started 4 oz (apparel $0.16 per half lb)', () => {
    const heavy = us({ longest: 12, median: 10, shortest: 4, weight: 5.1 }); // dim 3.45 lb < 5.1
    expect(fulfillmentFee(heavy)!.fee).toBe(Math.round((6.97 + 9 * 0.08) * 100) / 100);
    expect(fulfillmentFee({ ...heavy, apparel: true })!.fee).toBe(Math.round((6.97 + 5 * 0.16) * 100) / 100);
  });

  it('bulky uses length + girth and shipping weight; heavy items take the 150+ lb rate on unit weight', () => {
    // 30 x 20 x 10 in: small bulky, dim weight 43.2 lb
    expect(fulfillmentFee(us({ longest: 30, median: 20, shortest: 10, weight: 10 }))).toMatchObject({ tier: 'Small bulky', fee: Math.round((7.55 + 43 * 0.38) * 100) / 100 });
    // 50 x 30 x 30 in: length + girth 170 > 130, so extra-large even though each side fits large bulky
    expect(fulfillmentFee(us({ longest: 50, median: 30, shortest: 30, weight: 40 }))!.tier).toBe('Extra-large');
    expect(fulfillmentFee(us({ longest: 50, median: 30, shortest: 30, weight: 160 }))).toMatchObject({ tier: 'Extra-large 150+ lb', fee: Math.round((194.95 + 9 * 0.19) * 100) / 100 });
  });

  it('the 3.5% fuel surcharge applies from 17 Apr 2026', () => {
    const small = us({ longest: 12, median: 9, shortest: 0.5, weight: 5, weightUnits: 'ounces' });
    expect(fulfillmentFee({ ...small, day: '2026-04-16' })!.fee).toBe(3.45);
    expect(fulfillmentFee({ ...small, day: '2026-04-17' })!.fee).toBe(Math.round(3.45 * 1.035 * 100) / 100);
  });

  it('the 2027 card has the split bulky and the new oversize tiers', () => {
    const day = '2027-02-01';
    expect(fulfillmentFee(us({ day, longest: 26, median: 20, shortest: 10, weight: 30 }))!.tier).toBe('Small bulky');
    expect(fulfillmentFee(us({ day, longest: 35, median: 15, shortest: 10, weight: 30 }))!.tier).toBe('Medium bulky');
    expect(fulfillmentFee(us({ day, longest: 70, median: 8, shortest: 8, weight: 30 }))!.tier).toBe('Small oversize');
    expect(fulfillmentFee(us({ day, longest: 100, median: 10, shortest: 10, weight: 30 }))!.tier).toBe('Long oversize');
    expect(fulfillmentFee(us({ day, longest: 12, median: 9, shortest: 0.5, weight: 1, weightUnits: 'oz' }))!.fee).toBe(Math.round(3.75 * 1.035 * 100) / 100);
  });

  it('Low-Price FBA: under $10 every product in 2026; from 15 Jan 2027 Automotive, Appliances, Instruments, Media and Computers pay the $10-$50 rate', () => {
    const small = us({ longest: 12, median: 9, shortest: 0.5, weight: 1, weightUnits: 'oz', price: 8 });
    const fuel = (n: number) => Math.round(n * 1.035 * 100) / 100;
    expect(fulfillmentFee({ ...small, productGroup: 'Book' })!.fee).toBe(2.43); // 2026: Low-Price for all
    expect(fulfillmentFee({ ...small, day: '2027-02-01', productGroup: 'Book' })!.fee).toBe(fuel(3.75));
    expect(fulfillmentFee({ ...small, day: '2027-02-01', productGroup: 'Automotive Parts and Accessories' })!.fee).toBe(fuel(3.75));
    expect(fulfillmentFee({ ...small, day: '2027-02-01', productGroup: 'Kitchen' })!.fee).toBe(fuel(2.64));
    expect(fulfillmentFee({ ...small, day: '2027-02-01', productGroup: 'Video Games' })!.fee).toBe(fuel(2.64)); // not in Amazon's list
    expect(fulfillmentFee({ ...small, day: '2027-02-01', productGroup: null })!.fee).toBe(fuel(2.64));
  });

  it('2027 oversize as Amazon\'s page gives it: large oversize $0.72 per lb above 71 lb; small and medium oversize change on 17 Feb 2027', () => {
    const fuel = (n: number) => Math.round(n * 1.035 * 100) / 100;
    const large = us({ day: '2027-02-01', longest: 90, median: 10, shortest: 8, weight: 80 }); // 90 in: past small/medium oversize, length + girth 126 in
    expect(fulfillmentFee(large)!).toMatchObject({ tier: 'Large oversize', fee: fuel(38.74 + 9 * 0.72) });
    const small = us({ longest: 70, median: 8, shortest: 8, weight: 40 }); // heavier than its dimensional weight (32.2 lb)
    expect(fulfillmentFee({ ...small, day: '2027-02-16' })!).toMatchObject({ tier: 'Small oversize', card: 'US 2027', fee: fuel(14.22 + 39 * 0.28) });
    expect(fulfillmentFee({ ...small, day: '2027-02-17' })!).toMatchObject({ tier: 'Small oversize', card: 'US 2027 (17 Feb)', fee: fuel(30.75 + 39 * 0.05) });
  });

  it('bulky and oversize: dimensional weight assumes a width and height of at least 2 in (a flat item is priced heavier)', () => {
    // 40 x 30 x 1 in, 5 lb: 40 x 30 x 2 / 139 = 17.27 lb, not 8.63; large bulky (longest over 37 in), 17 lb above the first
    expect(fulfillmentFee(us({ longest: 40, median: 30, shortest: 1, weight: 5 }))!).toMatchObject({ tier: 'Large bulky', fee: Math.round((9.35 + 17 * 0.38) * 100) / 100 });
  });

  it('converts centimetres and kilograms', () => {
    const inches = fulfillmentFee(us({ longest: 12, median: 10, shortest: 4, weight: 2 }))!;
    const metric = fulfillmentFee(us({ longest: 12 * 2.54, median: 10 * 2.54, shortest: 4 * 2.54, dimensionUnits: 'cm', weight: 2 * 0.45359237, weightUnits: 'kg' }))!;
    expect(metric.fee).toBe(inches.fee);
  });
});

describe('AU tiers, columns and per-kg rates', () => {
  it('columns depend on price and product group', () => {
    expect(auColumn(10, 'Kitchen')).toBe(0);
    expect(auColumn(10, 'Toys')).toBe(1);
    expect(auColumn(15, 'Sports')).toBe(2);
    expect(auColumn(15, 'Toys')).toBe(3);
    expect(auColumn(25, 'Kitchen')).toBe(3);
    expect(auColumn(null, 'Kitchen')).toBe(3);
  });

  it('the 2.2% fuel and logistics surcharge applies from 1 Jan 2027', () => {
    const before = fulfillmentFee(au({ day: '2026-12-31' }))!.fee;
    expect(fulfillmentFee(au({ day: '2027-01-01' }))!.fee).toBe(Math.round(before * 1.022 * 100) / 100);
  });

  it('from 1 Feb 2027: changed bands, Extra Large in four weight bands, and an item of exactly 35 kg is Extra Large', () => {
    const fuel = (n: number) => Math.round(n * 1.022 * 100) / 100;
    const day = '2027-02-01';
    // a 9.5 kg parcel, $25: 12.96 from 1 Feb (was 11.27)
    expect(fulfillmentFee(au({ day: '2027-01-31', longest: 40, median: 30, shortest: 15, weight: 9500 }))!.fee).toBe(fuel(11.27));
    expect(fulfillmentFee(au({ day, longest: 40, median: 30, shortest: 15, weight: 9500 }))!).toMatchObject({ card: 'AU Feb 2027', fee: fuel(12.96) });
    const big = (g: number) => fulfillmentFee(au({ day, longest: 110, median: 50, shortest: 20, weight: g }))!; // dimensional weight 27.5 kg: priced on unit weight
    expect(big(35000)).toMatchObject({ tier: 'Extra large', fee: fuel(78) });
    expect(big(34999).tier).toBe('Large oversize');
    expect(big(60000).fee).toBe(fuel(104.5));
    expect(big(80000).fee).toBe(fuel(138 + 5 * 0.2));
  });

  it('envelopes use unit weight; parcels the greater of unit and dimensional weight (cm / 4000)', () => {
    expect(fulfillmentFee(au({ longest: 30, median: 20, shortest: 2, weight: 200 }))).toMatchObject({ tier: 'Standard envelope', fee: 5.26 });
    // 30 x 20 x 10 cm: dim weight 1.5 kg beats 400 g
    expect(fulfillmentFee(au({}))).toMatchObject({ tier: 'Parcel', shippingWeight: 1500, fee: 8.88 });
    expect(fulfillmentFee(au({ price: 10, productGroup: 'Pet Products' }))!.fee).toBe(6.19);
  });

  it('any one side over the parcel limit makes it oversize (the 2022 ladder needed all three)', () => {
    expect(fulfillmentFee(au({ longest: 50, median: 10, shortest: 5, weight: 600 }))).toMatchObject({ tier: 'Small oversize', fee: 9.94 });
    expect(fulfillmentFee(au({ longest: 120, median: 30, shortest: 20, weight: 3000 }))!.tier).toBe('Large oversize');
  });

  it('the per-kg rate applies only above the threshold', () => {
    // 100 x 60 x 60 cm: dim weight 90 kg on a 20 kg item, standard oversize above 22 kg: 19.39 + 68 kg * 0.01
    expect(fulfillmentFee(au({ longest: 100, median: 60, shortest: 60, weight: 20000 }))).toMatchObject({ tier: 'Standard oversize', fee: Math.round((19.39 + 68 * 0.01) * 100) / 100 });
    expect(fulfillmentFee(au({ longest: 120, median: 60, shortest: 60, weight: 40, weightUnits: 'kg' }))).toMatchObject({ tier: 'Extra large' });
  });
});

describe('real charges and the holiday peak (BAR-U-EAT, a small US grocery seller, Sep-Dec 2026)', () => {
  // Grocery, $39.95, large standard; Amazon's own measurements from its fees report
  const amazonRow = (weight: number, charged: number) => newFeeProtector({
    feeProtectorType: 'Amazon', category: 'Other', longest: 6.18, median: 6.14, shortest: 2.44, dimensionUnits: 'inches', weight, weightUnits: 'pounds',
    fulfillmentFee: charged, salesPrice: 39.95, productGroup: 'Grocery', unitsSold: 100,
  });
  const sellerRow = (amazon: FeeProtector, weight: number) => newFeeProtector({ ...amazon, feeProtectorType: 'Actual', weight, fulfillmentFee: null });

  it('the US 2026 card matches what Amazon charged before the peak (15 Oct), fuel surcharge included', () => {
    expect(fulfillmentFee(us({ longest: 6.14, median: 6.14, shortest: 2.4, weight: 1.48, price: 39.95, day: '2026-10-01' }))!.fee).toBe(5.61);
    expect(fulfillmentFee(us({ longest: 6.18, median: 6.14, shortest: 2.44, weight: 1.52, price: 39.95, day: '2026-10-01' }))!.fee).toBe(5.76);
  });

  it('a peak fee Amazon adds to the charged fee cancels out: only the measurement difference is claimed', () => {
    // in peak Amazon charged 6.10 at 1.52 lb (card: 5.76) and 5.93 at 1.25-1.5 lb (card: 5.61)
    const amazon = amazonRow(1.52, 6.1);
    expect(correctFulfillmentFee(sellerRow(amazon, 1.52), amazon, 'USA', '2026-12-24')).toBe(6.1); // same measurements: no claim
    const lighter = correctFulfillmentFee(sellerRow(amazon, 1.45), amazon, 'USA', '2026-12-24')!;
    expect(lighter).toBe(5.95); // 6.10 - (5.76 - 5.61)
    expect(moneyLostOf(amazon, lighter)).toBe(15); // 0.15 x 100 units; Amazon's own peak difference was 0.17, so never more than owed here
  });
});

describe('US oversize handling fees (Seller Central GGCGMQHGX95C5CB8 and G7BWWPF848CW9DGH, read 24 Dec 2026)', () => {
  it('2026: the overmax fee on an Extra-large item over 96 in, by shipping weight, none above 150 lb', () => {
    // 100 x 10 x 10 in, dim weight 71.9 lb: Extra-large 70-150 lb band, longest side over 96 in: $25
    const r = fulfillmentFee(us({ longest: 100, median: 10, shortest: 10, weight: 20 }))!;
    expect(r).toMatchObject({ tier: 'Extra-large', handlingFee: 25 });
    expect(r.fee).toBe(Math.round((51.32 + 1 * 0.75 + 25) * 100) / 100);
    // 90 x 10 x 10 in: longest under 96 and length + girth exactly 130: not overmax; 95 x 10 x 10 (135 in): overmax, 50-70 lb band
    expect(fulfillmentFee(us({ longest: 90, median: 10, shortest: 10, weight: 20 }))!.handlingFee).toBeUndefined();
    expect(fulfillmentFee(us({ longest: 95, median: 10, shortest: 10, weight: 20 }))!.handlingFee).toBe(21);
    // the flat product fee does not exist yet
    expect(fulfillmentFee(us({ longest: 60, median: 26, shortest: 3, weight: 20 }))!.handlingFee).toBeUndefined();
  });

  it('2027: flat product fee (shortest under 4 in, median 25 in or more) and overhang fee (median over 43 in), added after the surcharge', () => {
    const day = '2027-01-20';
    // 60 x 26 x 3 in, dim weight 33.7 lb: Small oversize, flat: $8.40 on top of 14.22 + 33 x 0.28 with the 3.5% surcharge
    const flat = fulfillmentFee(us({ day, longest: 60, median: 26, shortest: 3, weight: 20 }))!;
    expect(flat).toMatchObject({ tier: 'Small oversize', handlingFee: 8.4 });
    expect(flat.fee).toBe(Math.round(((14.22 + 33 * 0.28) * 1.035 + 8.4) * 100) / 100);
    // 100 x 44 x 2 in: length + girth 192, Special oversize light; flat $21.67 and overhang $5.23 both apply
    const both = fulfillmentFee(us({ day, longest: 100, median: 44, shortest: 2, weight: 20 }))!;
    expect(both.tier).toBe('Special oversize light');
    expect(both.handlingFee).toBeCloseTo(26.9, 9);
    expect(both.fee).toBe(Math.round(((71.87 + 63 * 0.30) * 1.035 + 26.9) * 100) / 100);
    // the 17 Feb 2027 card keeps them; no overmax fee from 2027
    expect(fulfillmentFee(us({ day: '2027-03-01', longest: 60, median: 26, shortest: 3, weight: 20 }))!.handlingFee).toBe(8.4);
    expect(fulfillmentFee(us({ day, longest: 100, median: 10, shortest: 10, weight: 20 }))!.handlingFee).toBeUndefined();
  });
});

describe('US hazmat (dangerous goods) rates, standard size (Seller Central GABBX6GZPA8MSZGW, read 24 Dec 2026)', () => {
  it('small and large standard hazmat rows as Amazon\'s page gives them; bulky hazmat items keep the regular rates', () => {
    const small = us({ longest: 12, median: 9, shortest: 0.5, weight: 5, weightUnits: 'ounces', hazmat: true });
    expect(fulfillmentFee(small)).toMatchObject({ tier: 'Small standard', fee: 4.37 }); // 4+ to 6 oz, $10-$50
    expect(fulfillmentFee({ ...small, day: '2027-01-20' })!.fee).toBe(Math.round(4.75 * 1.035 * 100) / 100);
    // 1.52 lb large standard (6 x 6 x 4 in, dim weight 1.04 lb), $10-$50: hazmat 6.17 against 5.57 regular
    const large = us({ longest: 6, median: 6, shortest: 4, weight: 1.52, hazmat: true });
    expect(fulfillmentFee(large)!.fee).toBe(6.17);
    expect(fulfillmentFee({ ...large, hazmat: false })!.fee).toBe(5.57);
    // 5 lb: 7.43 + 8 x 0.08
    expect(fulfillmentFee(us({ longest: 6, median: 6, shortest: 4, weight: 5, hazmat: true }))!.fee).toBe(Math.round((7.43 + 8 * 0.08) * 100) / 100);
    const bulky = us({ longest: 30, median: 20, shortest: 10, weight: 10 });
    expect(fulfillmentFee({ ...bulky, hazmat: true })!.fee).toBe(fulfillmentFee(bulky)!.fee);
  });

  it('a hazmat product\'s claim prices both measurements at hazmat rates', () => {
    const fp = (over: Partial<FeeProtector>): FeeProtector => newFeeProtector({ id: 'x', personId: 'p', region: 'USA', personTokenId: 't', sku: 's', fnSKU: 'f', asin: 'a',
      highlightColor: 0, feeProtectorType: 'Amazon', longest: 6, median: 6, shortest: 4, dimensionUnits: 'inches', weight: 2.9, weightUnits: 'pounds',
      salesPrice: 25, fulfillmentFee: 7.13, isActive: true, ...over });
    const amazon = fp({}), mine = fp({ feeProtectorType: 'Actual', weight: 1.9 });
    // charged 7.13 (hazmat 2.75-3 lb). Hazmat rows: 7.13 - 6.31 (1.75-2 lb) = 0.82 over; regular rows would say 6.67 - 5.82 = 0.85
    expect(correctFulfillmentFee(mine, amazon, 'USA', '2026-03-01', true)).toBe(6.31);
    expect(correctFulfillmentFee(mine, amazon, 'USA', '2026-03-01', false)).toBe(6.28);
  });
});
