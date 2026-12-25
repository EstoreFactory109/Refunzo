/**
 * FBA fulfillment fee rate cards (Phase 4 of the 2026 reimbursement review). Each card is one Amazon fee schedule with the day it took effect;
 * fulfillmentFee() (index.ts) picks the card in force on a day and prices one item from its packaged sides and weight.
 *
 * Sources:
 * - US 2026 and 2027: the non-peak rate cards as copied by GOAT Consulting (9 Nov 2026) and AMZ Prep (26 Nov 2026). Read on Amazon's own
 *   page on 24 Dec 2026 (Seller Central GABBX6GZPA8MSZGW): every standard-size, apparel, bulky and extra-large / oversize row of both
 *   years matches, except 2027 large oversize (fixed: $37.96 / $38.74 + $0.72 per lb above 71 lb); so do the 3.5% fuel surcharge (from
 *   17 Apr 2026) and the 2027 Low-Price exceptions (GMUTB89XM7AATPR3). The 17 Feb 2027 small and medium oversize rates are their own
 *   card. The size limits match Amazon's "Product size tiers" page (GG5KW835AHDJCH8W), girth and dimensional weight G53Z9EKF8VVZVH29
 *   (volume / 139; bulky and oversize take a width and height of at least 2 in). The cards stay `verified: false` only for what Amazon's
 *   pages leave out: the rounding of shipping weight and the 2027 flat-product and overhang handling fee amounts.
 * - AU: sell.amazon.com.au/pricing (fetched 23 Dec 2026), after the 10 Jun 2026 reduction. Tier limits, dimensional weight (cm / 4,000)
 *   and rounding up to the gram match Seller Central G201105770 and G201112670. Every row that changes on 1 Feb 2027 was read
 *   with its old value on Seller Central G4UU2ZQNHJNKAG5Y, and all match; its column headings confirm auColumn (the fifth column, $20 and
 *   above, equals the fourth in every row). The 1 Feb 2027 rows are their own card; the 2.2% surcharge from 1 Jan 2027 is from that page.
 * Not modelled: holiday peak rates (15 Oct - 14 Jan: a peak fee cancels out of the fee claim, both sides being priced on the same card),
 * dangerous goods (the fees report has no hazmat flag), the 2027 flat-product and overhang handling fees, the 2026 overmax surcharge.
 */

/** A weight band: up to `upTo` (inclusive), in the card's weight unit (lb for the US, g for AU). */
export interface Band<F> { upTo: number; fees: F }

/** A price-banded flat fee plus `perUnit` for every started `step` above `above` (same unit as the bands). */
export interface Rate<F> { base: F; perUnit: number; step: number; above: number }

/** US price columns: under $10, $10 to $50, over $50. */
export type UsFees = readonly [number, number, number];
/** AU columns A-D (see auColumn in index.ts). */
export type AuFees = readonly [number, number, number, number];

export interface UsOversizeTier {
  tier: string;
  /** sides in inches, null = any */
  maxLongest: number | null; maxMedian: number | null; maxShortest: number | null;
  /** longest + 2 * (median + shortest), inches, null = any */
  maxLengthGirth: number | null;
  /** shipping weight limit in lb, null = any */
  maxWeight: number | null;
  /** priced by weight band (first band that holds the shipping weight); the last band's rate continues above it */
  bands: Array<Band<Rate<UsFees>>>;
}

export interface UsCard {
  name: string;
  region: 'USA';
  /** first day the card applies, YYYY-MM-DD */
  effective: string;
  verified: boolean;
  /** fuel and logistics surcharge, a share of the fee, from a day */
  surcharge: { from: string; rate: number } | null;
  /** product groups (Amazon's fees report) that pay the $10-$50 rate even under $10 (the Low-Price FBA exceptions) */
  lowPriceExcluded?: RegExp;
  /** `hazmat`: dangerous goods, standard size only (Seller Central GABBX6GZPA8MSZGW, read 24 Dec 2026); bulky and larger hazmat items use the regular rows */
  smallStandard: { nonApparel: Array<Band<UsFees>>; apparel: Array<Band<UsFees>>; hazmat?: Array<Band<UsFees>> };
  largeStandard: { nonApparel: Array<Band<UsFees>>; apparel: Array<Band<UsFees>>; hazmat?: Array<Band<UsFees>>; over3: { nonApparel: Rate<UsFees>; apparel: Rate<UsFees>; hazmat?: Rate<UsFees> } };
  /** bulky / extra-large / oversize tiers, tried in order; items heavier than `heavyAbove` lb (unit weight) take `heavy` */
  oversize: UsOversizeTier[];
  heavyAbove: number;
  heavy: UsOversizeTier;
  /** handling fees added to some oversize items (per unit, no price columns) */
  handling?: UsHandling;
}

/**
 * Oversize handling fees (Seller Central, read 24 Dec 2026). Through 14 Jan 2027 the overmax fee (GGCGMQHGX95C5CB8): an Extra-large item up
 * to 150 lb over 96 in longest side or 130 in length + girth, by shipping weight. From 15 Jan 2027 (G7BWWPF848CW9DGH) the flat product fee
 * (shortest side under 4 in and median 25 in or more) and the overhang fee (median over 43 in), per tier; one item can pay both.
 */
export interface UsHandling {
  overmax?: { tier: string; maxLongest: number; maxLengthGirth: number; bands: Array<{ upTo: number; fee: number }> };
  flat?: Readonly<Record<string, number>>;
  overhang?: Readonly<Record<string, number>>;
}

export interface AuTier {
  tier: string;
  /** sides in cm */
  maxLongest: number | null; maxMedian: number | null; maxShortest: number | null;
  /** the tier's weight limit in g: unit weight for envelopes and oversize, shipping weight for parcels */
  maxWeight: number | null;
  limitOn: 'unit' | 'shipping';
  /** envelopes are priced on unit weight, the rest on the greater of unit and dimensional weight */
  priceOn: 'unit' | 'shipping';
  bands: Array<Band<AuFees>>;
  /** above the last band: base + perKg for every started kg above `aboveG` */
  over?: { base: AuFees; perKg: number; aboveG: number };
}

export interface AuCard {
  name: string;
  region: 'AUS';
  effective: string;
  verified: boolean;
  /** fuel and logistics surcharge, a share of the fee, from a day */
  surcharge: { from: string; rate: number } | null;
  tiers: AuTier[];
}

export type RateCard = UsCard | AuCard;
