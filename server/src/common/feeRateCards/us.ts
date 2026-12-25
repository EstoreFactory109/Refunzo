import type { Band, Rate, UsCard, UsFees, UsOversizeTier } from './types.js';

const oz = (n: number) => n / 16;
const b = (upTo: number, fees: UsFees): Band<UsFees> => ({ upTo, fees });
/** an oversize rate: base + perLb for every started lb above `above` lb */
const r = (base: UsFees, perLb: number, above: number): Rate<UsFees> => ({ base, perUnit: perLb, step: 1, above });
const two = (under10: number, from10: number): UsFees => [under10, from10, from10];
const tier = (t: string, l: number | null, m: number | null, s: number | null, lg: number | null, w: number | null, bands: Array<Band<Rate<UsFees>>>): UsOversizeTier =>
  ({ tier: t, maxLongest: l, maxMedian: m, maxShortest: s, maxLengthGirth: lg, maxWeight: w, bands });

const SMALL_BANDS = [2, 4, 6, 8, 10, 12, 14, 16].map(oz);
const LARGE_BANDS = [oz(4), oz(8), oz(12), oz(16), 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3];
const bands = (limits: number[], rows: UsFees[]): Array<Band<UsFees>> => limits.map((upTo, i) => b(upTo, rows[i]!));

/** 3.5% of the fulfillment fee from 17 Apr 2026 (US and Canada FBA; Seller Central GABBX6GZPA8MSZGW); not in the rate cards themselves. */
const FUEL_2026 = { from: '2026-04-17', rate: 0.035 };

/** US FBA, 15 Jan 2026 (non-peak). Bulky limits are the 2024 ones (37x28x20 and 59x33x33 in), which the 2027 split confirms. */
export const US_2026: UsCard = {
  name: 'US 2026', region: 'USA', effective: '2026-01-15', verified: false, surcharge: FUEL_2026,
  smallStandard: {
    nonApparel: bands(SMALL_BANDS, [[2.43, 3.32, 3.58], [2.49, 3.42, 3.68], [2.56, 3.45, 3.71], [2.66, 3.54, 3.80], [2.77, 3.68, 3.94], [2.82, 3.78, 4.04], [2.92, 3.91, 4.17], [2.95, 3.96, 4.22]]),
    apparel: bands(SMALL_BANDS, [[2.62, 3.51, 3.77], [2.64, 3.54, 3.80], [2.68, 3.59, 3.85], [2.81, 3.69, 3.95], [3.00, 3.91, 4.17], [3.10, 4.09, 4.35], [3.20, 4.20, 4.46], [3.30, 4.25, 4.51]]),
    hazmat: bands(SMALL_BANDS, [[3.40, 4.29, 4.55], [3.43, 4.36, 4.62], [3.48, 4.37, 4.63], [3.55, 4.43, 4.69], [3.64, 4.55, 4.81], [3.65, 4.61, 4.87], [3.73, 4.72, 4.98], [3.77, 4.78, 5.04]]),
  },
  largeStandard: {
    nonApparel: bands(LARGE_BANDS, [[2.91, 3.73, 3.99], [3.13, 3.95, 4.21], [3.38, 4.20, 4.46], [3.78, 4.60, 4.86], [4.22, 5.04, 5.30], [4.60, 5.42, 5.68],
      [4.75, 5.57, 5.83], [5.00, 5.82, 6.08], [5.10, 5.92, 6.18], [5.28, 6.10, 6.36], [5.44, 6.26, 6.52], [5.85, 6.67, 6.93]]),
    apparel: bands(LARGE_BANDS, [[3.48, 4.30, 4.56], [3.68, 4.50, 4.76], [3.90, 4.72, 4.98], [4.35, 5.17, 5.43], [5.05, 5.87, 6.13], [5.22, 6.04, 6.30],
      [5.32, 6.14, 6.40], [5.43, 6.25, 6.51], [5.78, 6.60, 6.86], [5.90, 6.72, 6.98], [5.95, 6.77, 7.03], [6.08, 6.90, 7.16]]),
    over3: {
      nonApparel: { base: [6.15, 6.97, 7.23], perUnit: 0.08, step: 0.25, above: 3 },
      apparel: { base: [6.15, 6.97, 7.23], perUnit: 0.16, step: 0.5, above: 3 },
      hazmat: { base: [6.61, 7.43, 7.69], perUnit: 0.08, step: 0.25, above: 3 },
    },
    // dangerous goods (hazmat), Amazon's page GABBX6GZPA8MSZGW, 2026 non-peak
    hazmat: bands(LARGE_BANDS, [[3.73, 4.55, 4.81], [3.94, 4.76, 5.02], [4.17, 4.99, 5.25], [4.37, 5.19, 5.45], [4.82, 5.64, 5.90], [5.20, 6.02, 6.28],
      [5.35, 6.17, 6.43], [5.49, 6.31, 6.57], [5.56, 6.38, 6.64], [5.74, 6.56, 6.82], [5.90, 6.72, 6.98], [6.31, 7.13, 7.39]]),
  },
  oversize: [
    tier('Small bulky', 37, 28, 20, 130, 50, [{ upTo: 50, fees: r(two(6.78, 7.55), 0.38, 1) }]),
    tier('Large bulky', 59, 33, 33, 130, 50, [{ upTo: 50, fees: r(two(8.58, 9.35), 0.38, 1) }]),
    tier('Extra-large', null, null, null, null, null, [
      { upTo: 50, fees: r(two(25.56, 26.33), 0.38, 1) },
      { upTo: 70, fees: r(two(36.55, 37.32), 0.75, 51) },
      { upTo: 150, fees: r(two(50.55, 51.32), 0.75, 71) },
    ]),
  ],
  heavyAbove: 150,
  heavy: tier('Extra-large 150+ lb', null, null, null, null, null, [{ upTo: Infinity, fees: r(two(194.18, 194.95), 0.19, 151) }]),
  // overmax handling fee, through 14 Jan 2027 (GGCGMQHGX95C5CB8)
  handling: { overmax: { tier: 'Extra-large', maxLongest: 96, maxLengthGirth: 130, bands: [{ upTo: 50, fee: 17 }, { upTo: 70, fee: 21 }, { upTo: 150, fee: 25 }] } },
};

/** US FBA, 15 Jan 2027 (non-peak): standard limits unchanged, bulky split in four, the extra-large tiers become six oversize tiers. */
export const US_2027: UsCard = {
  name: 'US 2027', region: 'USA', effective: '2027-01-15', verified: false, surcharge: FUEL_2026,
  // Low-Price FBA from 15 Jan 2027 (GMUTB89XM7AATPR3): under $10 in these groups pays the $10-$50 rate. Automotive and Powersports,
  // Compact Appliances, Musical Instruments and AV Production, Media (books, DVD, music, software, video) and Computers
  lowPriceExcluded: /automotive|powersports|appliance|musical|^\s*(books?|dvd|music|software|video|video dvd|pc|computers?|personal computers?)\s*$/i,
  smallStandard: {
    nonApparel: bands(SMALL_BANDS, [[2.64, 3.75, 4.31], [2.72, 3.78, 4.34], [2.80, 3.92, 4.47], [2.83, 3.97, 4.53], [2.87, 4.06, 4.62], [2.92, 4.16, 4.73], [2.96, 4.30, 4.85], [2.99, 4.32, 4.88]]),
    apparel: bands(SMALL_BANDS, [[2.83, 3.92, 4.54], [2.85, 3.95, 4.57], [2.90, 4.01, 4.62], [3.03, 4.11, 4.72], [3.17, 4.25, 4.74], [3.27, 4.43, 4.92], [3.38, 4.55, 5.03], [3.48, 4.60, 5.08]]),
    hazmat: bands(SMALL_BANDS, [[3.57, 4.59, 5.15], [3.62, 4.61, 5.17], [3.69, 4.75, 5.32], [3.71, 4.80, 5.37], [3.74, 4.88, 5.45], [3.75, 4.97, 5.54], [3.79, 5.01, 5.57], [3.83, 5.04, 5.60]]),
  },
  largeStandard: {
    nonApparel: bands(LARGE_BANDS, [[2.91, 3.79, 4.35], [3.13, 4.01, 4.57], [3.38, 4.26, 4.83], [3.78, 4.67, 5.23], [4.22, 5.19, 5.75], [4.60, 5.57, 6.14],
      [4.75, 5.72, 6.29], [5.00, 5.98, 6.54], [5.10, 6.08, 6.64], [5.28, 6.26, 6.83], [5.44, 6.42, 6.99], [5.85, 6.85, 7.41]]),
    apparel: bands(LARGE_BANDS, [[3.53, 4.36, 4.93], [3.74, 4.57, 5.13], [3.96, 4.79, 5.35], [4.42, 5.25, 5.81], [5.13, 5.96, 6.52], [5.30, 6.13, 6.69],
      [5.40, 6.23, 6.80], [5.51, 6.34, 6.91], [5.87, 6.70, 7.26], [5.99, 6.82, 7.38], [6.04, 6.87, 7.44], [6.17, 7.00, 7.57]]),
    over3: {
      nonApparel: { base: [6.15, 7.16, 7.73], perUnit: 0.08, step: 0.25, above: 3 },
      apparel: { base: [6.24, 7.07, 7.64], perUnit: 0.16, step: 0.5, above: 3 },
      hazmat: { base: [6.61, 7.63, 8.20], perUnit: 0.08, step: 0.25, above: 3 },
    },
    // dangerous goods (hazmat), Amazon's page GABBX6GZPA8MSZGW, 2027 non-peak
    hazmat: bands(LARGE_BANDS, [[3.73, 4.62, 5.18], [3.94, 4.83, 5.40], [4.17, 5.06, 5.63], [4.37, 5.27, 5.83], [4.82, 5.79, 6.36], [5.20, 6.18, 6.74],
      [5.35, 6.33, 6.90], [5.49, 6.47, 7.04], [5.56, 6.55, 7.11], [5.74, 6.73, 7.29], [5.90, 6.89, 7.45], [6.31, 7.32, 7.88]]),
  },
  oversize: [
    tier('Small bulky', 28, 24, 20, 130, 50, [{ upTo: 50, fees: r(two(6.73, 7.51), 0.39, 1) }]),
    tier('Medium bulky', 37, 28, 20, 130, 50, [{ upTo: 50, fees: r(two(6.88, 7.66), 0.39, 1) }]),
    tier('Large bulky', 52, 28, 28, 130, 50, [{ upTo: 50, fees: r(two(9.09, 9.88), 0.39, 1) }]),
    tier('Extra-large bulky', 59, 33, 33, 130, 50, [{ upTo: 50, fees: r(two(9.31, 10.09), 0.39, 1) }]),
    tier('Small oversize', 72, null, null, 130, 50, [{ upTo: 50, fees: r(two(13.44, 14.22), 0.28, 1) }]),
    tier('Medium oversize', 78, null, null, 130, 70, [{ upTo: 70, fees: r(two(27.36, 28.15), 0.56, 51) }]),
    tier('Large oversize', 96, null, null, 130, 150, [{ upTo: 150, fees: r(two(37.96, 38.74), 0.72, 71) }]), // Amazon's page: $0.72 per lb above 71 lb
    tier('Long oversize', 108, null, null, 165, 150, [{ upTo: 150, fees: r(two(62.97, 63.75), 0.30, 1) }]),
    tier('Special oversize light', null, null, null, null, 150, [{ upTo: 150, fees: r(two(71.09, 71.87), 0.30, 1) }]),
  ],
  heavyAbove: 150,
  heavy: tier('Special oversize heavy', null, null, null, null, null, [{ upTo: Infinity, fees: r(two(190.50, 191.28), 0.19, 151) }]),
  // from 15 Jan 2027 the overmax fee is gone; flat product and overhang handling fees per tier (G7BWWPF848CW9DGH)
  handling: {
    flat: { 'Small oversize': 8.40, 'Medium oversize': 8.65, 'Large oversize': 9.42, 'Long oversize': 10.48, 'Special oversize light': 21.67, 'Special oversize heavy': 29.53 },
    overhang: { 'Long oversize': 3.45, 'Special oversize light': 5.23, 'Special oversize heavy': 10.45 },
  },
};

/**
 * US FBA, 17 Feb 2027: Amazon's updated small and medium oversize fees take effect (until then the rates announced on 5 Nov 2026, the
 * 2027 card above). Everything else as the 2027 card (Seller Central GABBX6GZPA8MSZGW, read 24 Dec 2026).
 */
export const US_2027_FEB: UsCard = {
  ...US_2027, name: 'US 2027 (17 Feb)', effective: '2027-02-17',
  oversize: US_2027.oversize.map((t) => t.tier === 'Small oversize' ? { ...t, bands: [{ upTo: 50, fees: r(two(29.97, 30.75), 0.05, 1) }] }
    : t.tier === 'Medium oversize' ? { ...t, bands: [{ upTo: 70, fees: r(two(32.44, 33.21), 0.29, 51) }] } : t),
};
