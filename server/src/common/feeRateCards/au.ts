import type { AuCard, AuFees, AuTier, Band } from './types.js';

const b = (upTo: number, fees: AuFees): Band<AuFees> => ({ upTo, fees });
const ac = (a: number, c: number): AuFees => [a, a, c, c];

/**
 * Amazon.com.au FBA, sell.amazon.com.au/pricing (AUD ex GST), the tables in force after the 10 Jun 2026 reduction.
 * The page prints two different large-envelope 476-975 g rows (columns B/D 6.33/7.24 in the four-column table, 7.38/8.29 in the two-column
 * one): the four-column table is used. Its third envelope list ($1.48-$5.40) contradicts both and is ignored.
 */
const TIERS: AuTier[] = [
  { tier: 'Small envelope', maxLongest: 20, maxMedian: 15, maxShortest: 1, maxWeight: 75, limitOn: 'unit', priceOn: 'unit',
    bands: [b(75, [3.20, 3.64, 4.55, 4.55])] },
  { tier: 'Standard envelope', maxLongest: 33, maxMedian: 23, maxShortest: 2.5, maxWeight: 475, limitOn: 'unit', priceOn: 'unit',
    bands: [b(75, [3.30, 3.67, 4.58, 4.58]), b(225, [3.44, 4.35, 4.60, 5.26]), b(475, [3.72, 4.70, 5.06, 5.61])] },
  { tier: 'Large envelope', maxLongest: 33, maxMedian: 23, maxShortest: 5, maxWeight: 975, limitOn: 'unit', priceOn: 'unit',
    bands: [b(225, [3.72, 5.87, 5.06, 6.78]), b(475, [3.98, 6.11, 5.06, 7.02]), b(975, [3.98, 6.33, 5.06, 7.24])] },
  { tier: 'Parcel', maxLongest: 45, maxMedian: 34, maxShortest: 20, maxWeight: 12000, limitOn: 'shipping', priceOn: 'shipping',
    bands: [b(250, [3.98, 6.14, 5.48, 7.05]), b(500, [4.18, 6.14, 5.48, 7.05]), b(1000, [4.36, 6.33, 5.48, 7.24]), b(1500, [6.19, 7.97, 6.19, 8.88]),
      b(2000, [6.64, 8.90, 6.64, 9.81]), b(3000, ac(8.95, 9.86)), b(4000, ac(9.27, 10.18)), b(5000, ac(9.28, 10.19)), b(6000, ac(10.19, 11.10)),
      b(7000, ac(10.35, 11.26)), b(8000, ac(10.35, 11.26)), b(9000, ac(10.36, 11.27)), b(10000, ac(10.36, 11.27)), b(11000, ac(12.89, 13.80)),
      b(12000, ac(13.02, 13.93))] },
  { tier: 'Small oversize', maxLongest: 61, maxMedian: 46, maxShortest: 46, maxWeight: 2000, limitOn: 'unit', priceOn: 'shipping',
    bands: [b(1000, [5.33, 9.03, 7.48, 9.94]), b(1250, [6.27, 9.50, 8.41, 10.41]), b(1500, ac(9.74, 10.65)), b(1750, ac(9.75, 10.66)), b(2000, ac(9.75, 10.66))],
    over: { base: ac(10.52, 11.43), perKg: 0.01, aboveG: 2000 } },
  { tier: 'Standard oversize', maxLongest: 105, maxMedian: 60, maxShortest: 60, maxWeight: 22000, limitOn: 'unit', priceOn: 'shipping',
    bands: [b(1000, ac(11.39, 12.30)), b(2000, ac(12.04, 12.95)), b(3000, ac(12.13, 13.04)), b(4000, ac(12.27, 13.18)), b(5000, ac(12.50, 13.41)),
      b(6000, ac(13.40, 14.31)), b(7000, ac(13.55, 14.46)), b(8000, ac(13.57, 14.48)), b(9000, ac(13.61, 14.52)), b(10000, ac(13.61, 14.52)),
      b(15000, ac(14.95, 15.86)), b(20000, ac(15.51, 16.42)), b(22000, ac(15.51, 16.42))],
    over: { base: ac(18.48, 19.39), perKg: 0.01, aboveG: 22000 } },
  { tier: 'Large oversize', maxLongest: null, maxMedian: null, maxShortest: null, maxWeight: 35000, limitOn: 'unit', priceOn: 'shipping',
    bands: [b(5000, ac(16.89, 17.80)), b(10000, ac(18.44, 19.35)), b(15000, ac(20.24, 21.15)), b(20000, ac(20.57, 21.48)), b(25000, ac(21.61, 22.52)),
      b(30000, ac(25.97, 26.88)), b(35000, ac(26.00, 26.91))],
    over: { base: ac(37.68, 38.59), perKg: 0.10, aboveG: 35000 } },
  { tier: 'Extra large', maxLongest: null, maxMedian: null, maxShortest: null, maxWeight: null, limitOn: 'unit', priceOn: 'shipping',
    bands: [b(35000, ac(89.09, 90.00))], over: { base: ac(89.09, 90.00), perKg: 0.10, aboveG: 35000 } },
];

/** 2.2% of the fulfillment fee from 1 Jan 2027, FBA and MCF in Australia (Seller Central G4UU2ZQNHJNKAG5Y). */
const FUEL_2027 = { from: '2027-01-01', rate: 0.022 };

export const AU_2026: AuCard = { name: 'AU Jun 2026', region: 'AUS', effective: '2026-06-10', verified: false, surcharge: FUEL_2027, tiers: TIERS };

/** Replaces the fees of the bands ending at the given weights (g) of one tier. */
const patch = (tiers: AuTier[], tier: string, fees: Record<number, AuFees>, over?: AuTier['over']): AuTier[] =>
  tiers.map((t) => t.tier !== tier ? t : { ...t, bands: t.bands.map((x) => (fees[x.upTo] ? b(x.upTo, fees[x.upTo]!) : x)), ...(over ? { over } : {}) });

/**
 * Amazon.com.au FBA from 1 Feb 2027 (Seller Central G4UU2ZQNHJNKAG5Y, read 24 Dec 2026): changed rates for some weight bands, an item of
 * exactly 35 kg moves from Large Oversize to Extra Large, and Extra Large's single fee becomes four weight bands. The page's fifth column
 * ($20 and above) equals the fourth in every row, so the four columns stay.
 */
let FEB_2027 = patch(TIERS, 'Small envelope', { 75: [3.20, 3.64, 4.55, 5.01] });
FEB_2027 = patch(FEB_2027, 'Standard envelope', { 75: [3.30, 3.67, 4.58, 5.08], 225: [3.44, 4.35, 4.60, 5.61] });
FEB_2027 = patch(FEB_2027, 'Parcel', { 6000: ac(10.35, 11.26), 10000: ac(12.05, 12.96), 11000: ac(14.69, 15.60), 12000: ac(14.69, 15.60) });
FEB_2027 = patch(FEB_2027, 'Standard oversize', { 6000: ac(13.61, 14.52), 7000: ac(13.61, 14.52), 8000: ac(13.61, 14.52), 15000: ac(17.32, 18.23), 20000: ac(17.97, 18.88),
  22000: ac(17.97, 18.88) }, { base: ac(21.39, 22.30), perKg: 0.01, aboveG: 22000 });
FEB_2027 = patch(FEB_2027, 'Large oversize', { 15000: ac(22.72, 23.63), 20000: ac(22.72, 23.63), 25000: ac(22.74, 23.65) });
FEB_2027 = FEB_2027.map((t) => {
  if (t.tier === 'Large oversize') return { ...t, maxWeight: 34999, bands: t.bands.map((x) => (x.upTo === 35000 ? b(34999, x.fees) : x)) };
  if (t.tier === 'Extra large') {
    return { ...t, bands: [b(45000, ac(77.09, 78.00)), b(55000, ac(89.09, 90.00)), b(75000, ac(103.59, 104.50))], over: { base: ac(137.09, 138.00), perKg: 0.20, aboveG: 75000 } };
  }
  return t;
});

export const AU_2027_FEB: AuCard = { name: 'AU Feb 2027', region: 'AUS', effective: '2027-02-01', verified: false, surcharge: FUEL_2027, tiers: FEB_2027 };
