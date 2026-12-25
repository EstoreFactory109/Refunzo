import { AU_2026, AU_2027_FEB } from './au.js';
import { US_2026, US_2027, US_2027_FEB } from './us.js';
import type { AuCard, AuFees, Band, Rate, RateCard, UsCard, UsFees, UsOversizeTier } from './types.js';

export type { RateCard } from './types.js';

/** Every card, oldest first per marketplace. Add a card here when Amazon publishes a new schedule. */
export const RATE_CARDS: readonly RateCard[] = [US_2026, US_2027, US_2027_FEB, AU_2026, AU_2027_FEB];

/** The card in force on `day` (YYYY-MM-DD) for a marketplace; before the first card, the first one. */
export function cardFor(region: string, day: string): RateCard | null {
  const cards = RATE_CARDS.filter((c) => c.region === region).sort((a, b) => a.effective.localeCompare(b.effective));
  if (cards.length === 0) return null;
  return [...cards].reverse().find((c) => c.effective <= day) ?? cards[0]!;
}

export interface FeeInput {
  region: string;
  longest: number | null; median: number | null; shortest: number | null;
  dimensionUnits: string | null;
  weight: number | null;
  weightUnits: string | null;
  /** the item's sale price in the marketplace currency; picks the price column (null: $10-$50 in the US, column D in AU) */
  price: number | null;
  /** US apparel rates (the seller's Apparel/Other category) */
  apparel: boolean;
  /** Amazon's product group from the fees report: AU columns depend on it */
  productGroup: string | null;
  /** dangerous goods (the seller's Hazmat tick on Product costs): US standard-size hazmat rates */
  hazmat?: boolean;
  /** the day priced, YYYY-MM-DD */
  day: string;
}

/** `handlingFee`: the oversize handling fees included in `fee` (US), when any apply. */
export interface FeeResult { fee: number; tier: string; card: string; shippingWeight: number; handlingFee?: number }

const EPS = 1e-9;
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** A length in the region's unit (inches for the US, cm for AU). Unknown units are taken as the region's own. */
function toLength(v: number, units: string | null, region: string): number {
  const u = (units ?? '').trim().toLowerCase();
  const inches = ['in', 'inch', 'inches'].includes(u) ? v
    : ['cm', 'centimeter', 'centimeters', 'centimetre', 'centimetres'].includes(u) ? v / 2.54
      : ['mm', 'millimeter', 'millimeters'].includes(u) ? v / 25.4
        : ['m', 'meter', 'meters', 'metre', 'metres'].includes(u) ? v / 0.0254
          : null;
  if (inches === null) return v;
  return region === 'AUS' ? inches * 2.54 : inches;
}

/** A weight in the region's unit (lb for the US, g for AU). Unknown units are taken as the region's own. */
function toWeight(v: number, units: string | null, region: string): number {
  const u = (units ?? '').trim().toLowerCase();
  const lb = ['lb', 'lbs', 'pound', 'pounds'].includes(u) ? v
    : ['oz', 'ozs', 'ounce', 'ounces'].includes(u) ? v / 16
      : ['kg', 'kgs', 'kilogram', 'kilograms'].includes(u) ? v / 0.45359237
        : ['g', 'gr', 'gram', 'grams'].includes(u) ? v / 453.59237
          : null;
  if (lb === null) return v;
  return region === 'AUS' ? lb * 453.59237 : lb;
}

const fits = (v: number, max: number | null) => max === null || v <= max + EPS;
/** 1 + the card's fuel and logistics surcharge in force on `day`, else 1 */
const surcharged = (card: RateCard, day: string) => (card.surcharge && day >= card.surcharge.from ? 1 + card.surcharge.rate : 1);
const band = <F>(bands: Array<Band<F>>, w: number): Band<F> | undefined => bands.find((b) => w <= b.upTo + EPS);
const steps = (w: number, above: number, step: number) => Math.max(0, Math.ceil((w - above) / step - EPS));
const rated = (r: Rate<UsFees>, w: number, col: number) => r.base[col]! + steps(w, r.above, r.step) * r.perUnit;

/** US columns: under $10, $10 to $50, over $50. A product group the card excludes from Low-Price FBA pays the $10-$50 rate under $10. */
function usColumn(card: UsCard, price: number | null, productGroup: string | null): number {
  if (price === null || !(price > 0)) return 1;
  if (price < 10) return card.lowPriceExcluded && productGroup && card.lowPriceExcluded.test(productGroup) ? 1 : 0;
  return price <= 50 ? 1 : 2;
}

/**
 * AU columns: A = under $13 in Home & Kitchen or Pet; B = under $13, other categories; C = $13 to under $20 in Home & Kitchen, Pet,
 * Grocery or Sports & Outdoors; D = $13 to under $20 in other categories, or $20 and up.
 */
export function auColumn(price: number | null, productGroup: string | null): number {
  const g = (productGroup ?? '').toLowerCase();
  const homePet = /home|kitchen|pet/.test(g);
  if (price === null || !(price > 0)) return 3;
  if (price < 13) return homePet ? 0 : 1;
  if (price < 20) return homePet || /grocery|gourmet|sport|outdoor/.test(g) ? 2 : 3;
  return 3;
}

function usFee(card: UsCard, l: number, m: number, s: number, unit: number, price: number | null, apparel: boolean, productGroup: string | null, hazmat = false): FeeResult {
  const col = usColumn(card, price, productGroup);
  const dim = (l * m * s) / 139;
  const ship = Math.max(unit, dim);
  const out = (fee: number, tier: string, w: number) => ({ fee, tier, card: card.name, shippingWeight: w });
  // small standard: unit weight only
  if (fits(l, 15) && fits(m, 12) && fits(s, 0.75) && fits(unit, 1)) {
    const b = band(hazmat && card.smallStandard.hazmat ? card.smallStandard.hazmat : apparel ? card.smallStandard.apparel : card.smallStandard.nonApparel, unit)!;
    return out(b.fees[col]!, 'Small standard', unit);
  }
  if (fits(l, 18) && fits(m, 14) && fits(s, 8) && fits(ship, 20)) {
    const hz = hazmat && card.largeStandard.hazmat && card.largeStandard.over3.hazmat;
    const b = band(hz ? card.largeStandard.hazmat! : apparel ? card.largeStandard.apparel : card.largeStandard.nonApparel, ship);
    const fee = b ? b.fees[col]! : rated(hz ? card.largeStandard.over3.hazmat! : apparel ? card.largeStandard.over3.apparel : card.largeStandard.over3.nonApparel, ship, col);
    return out(fee, 'Large standard', ship);
  }
  const lengthGirth = l + 2 * (m + s);
  // bulky and oversize: dimensional weight assumes a width and height of at least 2 in (Seller Central G53Z9EKF8VVZVH29)
  const bigShip = Math.max(unit, (l * Math.max(m, 2) * Math.max(s, 2)) / 139);
  const priced = (t: UsOversizeTier, w: number) => {
    const r = out(rated((band(t.bands, w) ?? t.bands[t.bands.length - 1]!).fees, w, col), t.tier, w);
    const handlingFee = usHandling(card, t.tier, l, m, s, lengthGirth, w);
    return handlingFee > 0 ? { ...r, handlingFee } : r;
  };
  if (unit > card.heavyAbove + EPS) return priced(card.heavy, unit);
  for (const t of card.oversize) {
    if (fits(l, t.maxLongest) && fits(m, t.maxMedian) && fits(s, t.maxShortest) && fits(lengthGirth, t.maxLengthGirth) && fits(bigShip, t.maxWeight)) return priced(t, bigShip);
  }
  return priced(card.heavy, bigShip);
}

/** The oversize handling fees an item pays on top of its tier's fee (0 for none). */
function usHandling(card: UsCard, tier: string, l: number, m: number, s: number, lengthGirth: number, w: number): number {
  const h = card.handling;
  if (!h) return 0;
  let fee = 0;
  if (h.overmax && tier === h.overmax.tier && (l > h.overmax.maxLongest + EPS || lengthGirth > h.overmax.maxLengthGirth + EPS)) {
    fee += h.overmax.bands.find((b) => w <= b.upTo + EPS)?.fee ?? 0; // "Extra-large (up to 150 lb)": none above
  }
  if (h.flat && Object.hasOwn(h.flat, tier) && s < 4 - EPS && m >= 25 - EPS) fee += h.flat[tier]!;
  if (h.overhang && Object.hasOwn(h.overhang, tier) && m > 43 + EPS) fee += h.overhang[tier]!;
  return round2(fee);
}

function auFee(card: AuCard, l: number, m: number, s: number, unitG: number, price: number | null, productGroup: string | null): FeeResult {
  const col = auColumn(price, productGroup);
  const unit = Math.ceil(unitG - EPS);
  const ship = Math.max(unit, Math.ceil(((l * m * s) / 4000) * 1000 - EPS));
  for (const t of card.tiers) {
    const limitW = t.limitOn === 'unit' ? unit : ship;
    if (!(fits(l, t.maxLongest) && fits(m, t.maxMedian) && fits(s, t.maxShortest) && fits(limitW, t.maxWeight))) continue;
    const w = t.priceOn === 'unit' ? unit : ship;
    const b = band(t.bands, w);
    const fee = b ? b.fees[col]! : t.over ? t.over.base[col]! + steps(w, t.over.aboveG, 1000) * t.over.perKg : t.bands[t.bands.length - 1]!.fees[col]!;
    return { fee, tier: t.tier, card: card.name, shippingWeight: w };
  }
  /* c8 ignore next */
  return { fee: (card.tiers[card.tiers.length - 1]!.bands[0]!.fees as AuFees)[col]!, tier: 'Extra large', card: card.name, shippingWeight: ship };
}

/**
 * The FBA fulfillment fee Amazon's rate card gives one unit, or null when it cannot be priced (marketplace without a card, missing sides or
 * weight). Sides are sorted, so any order works. Surcharges in force on the day are included; the result is rounded to the cent.
 */
export function fulfillmentFee(input: FeeInput): FeeResult | null {
  const card = cardFor(input.region, input.day);
  if (!card) return null;
  const raw = [input.longest, input.median, input.shortest];
  if (raw.some((v) => v === null || !Number.isFinite(v) || v! <= 0) || input.weight === null || !Number.isFinite(input.weight) || input.weight <= 0) return null;
  const [l, m, s] = raw.map((v) => toLength(v!, input.dimensionUnits, card.region)).sort((a, b) => b - a) as [number, number, number];
  const w = toWeight(input.weight, input.weightUnits, card.region);
  if (card.region === 'USA') {
    const r = usFee(card, l, m, s, w, input.price, input.apparel, input.productGroup, input.hazmat === true);
    // handling fees are added after the fuel surcharge: Amazon names the surcharge on fulfillment fees only, so this can only under-claim
    return { ...r, fee: round2(r.fee * surcharged(card, input.day) + (r.handlingFee ?? 0)) };
  }
  const r = auFee(card, l, m, s, w, input.price, input.productGroup);
  return { ...r, fee: round2(r.fee * surcharged(card, input.day)) };
}
