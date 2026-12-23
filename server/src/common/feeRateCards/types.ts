/**
 * FBA fulfillment fee rate cards (Phase 4 of the 2026 reimbursement review). Each card is one Amazon fee schedule with the day it took effect;
 * fulfillmentFee() (index.ts) picks the card in force on a day and prices one item from its packaged sides and weight.
 *
 * Sources (no Seller Central page could be opened, so every card is `verified: false` until checked there):
 * - US 2026 and 2027: the non-peak rate cards as copied by GOAT Consulting (9 Nov 2026) and AMZ Prep (26 Nov 2026), which agree on every value.
 * - AU: sell.amazon.com.au/pricing (fetched 23 Dec 2026), the four price/category columns, after the 10 Jun 2026 reduction.
 * Not modelled: holiday peak rates (15 Oct - 14 Jan, no per-tier numbers found), dangerous goods, the 2027 flat-product and overhang
 * handling fees, the 2026 overmax surcharge, the 2027 Low-Price exceptions for five categories.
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
  smallStandard: { nonApparel: Array<Band<UsFees>>; apparel: Array<Band<UsFees>> };
  largeStandard: { nonApparel: Array<Band<UsFees>>; apparel: Array<Band<UsFees>>; over3: { nonApparel: Rate<UsFees>; apparel: Rate<UsFees> } };
  /** bulky / extra-large / oversize tiers, tried in order; items heavier than `heavyAbove` lb (unit weight) take `heavy` */
  oversize: UsOversizeTier[];
  heavyAbove: number;
  heavy: UsOversizeTier;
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
  tiers: AuTier[];
}

export type RateCard = UsCard | AuCard;
