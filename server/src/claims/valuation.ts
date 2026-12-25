import { sql, type SQL } from 'drizzle-orm';

/**
 * What one unit of a claim is worth.
 *
 * Since 31 March 2025 Amazon pays units lost or damaged BEFORE a customer order (inbound, warehouse lost / damaged / missing, disposed in
 * error, removal orders) at the seller's sourcing cost (Amazon's word since 2025, was "manufacturing cost"), which the seller enters on the Product costs page (ProductCostsRepository).
 * Without a cost Amazon uses its own estimate, which Refunzo cannot know: such a claim carries no amount (basis 'amazon_estimate').
 * Units lost AFTER a customer order (customer returns) are still paid at the sale price minus fees.
 * Units that were already unsellable when Amazon damaged them are paid a reduced value (UNSELLABLE_FACTOR).
 * Amazon pays at most $5,000 per unit in the US and AUD 6,500 in Australia (maxUnitValue), whatever the cost or price.
 *
 * Australia is different (AU FBA inventory reimbursement policy, sellercentral.amazon.com.au G200213130, read 24 Dec 2026): pre-order losses
 * are paid at "estimated proceeds", the estimated sale price minus referral and fulfilment fees, not at the seller's cost. For AUS connections
 * the cost index holds those proceeds (kind 'proceeds', from Amazon's fee report rows in FeeProtector) and costs the seller entered are not used.
 */
export type ValuationBasis = 'cost' | 'partial_cost' | 'reduced_cost' | 'proceeds' | 'partial_proceeds' | 'reduced_proceeds' | 'amazon_estimate' | 'sale_price' | 'refund' | 'fee';

/** What a cost index's numbers are: the seller's sourcing cost (US and the rest) or Amazon's estimated proceeds (Australia). */
export type CostKind = 'cost' | 'proceeds';
/** Where a pre-order value comes from: the kind of number and the connection's marketplace (for the per-unit cap). */
export interface ValueContext { kind?: CostKind; region?: string | null }

export interface UnitValuation { unitValue: number | null; basis: ValuationBasis }

/**
 * Ledger-detail damage codes and the share of the cost Amazon pays. All six mean "Damaged at Amazon fulfillment center"; the code says what
 * the unit was before (confirmed on Amazon's Inventory Ledger report help page, G4FKT5KQWFFJ7LDN, 24 Dec 2026): E sellable, 6 carrier-damaged,
 * 7 expired, U distributor-damaged, H customer-damaged, K defective. E: full cost. 6, 7 and U were unsellable already: Amazon pays a
 * "reduced estimated cost" (policy G200213130). H and K are not eligible ("not defective and not damaged by a customer") and are not claimed.
 * NOT VERIFIED: Amazon publishes no percentage for the reduced value; 0.5 is a placeholder. Check it against real payments and change it here.
 */
export const DAMAGE_CODE_FACTOR: Readonly<Record<string, number>> = { E: 1, '6': 0.5, '7': 0.5, U: 0.5 };
export const UNSELLABLE_FACTOR_VERIFIED = false;
export const isDamageCode = (reason: string): boolean => Object.hasOwn(DAMAGE_CODE_FACTOR, reason);

/**
 * The most Amazon pays for one unit, in the marketplace's currency: $5,000 in the US (policy G200213130) and AUD 6,500 in Australia (AU policy
 * G200213130), both read on Amazon's pages 24 Dec 2026. Other marketplaces use the US number in their own currency until checked.
 */
export const MAX_UNIT_VALUE = 5000;
export const MAX_UNIT_VALUE_BY_REGION: Readonly<Record<string, number>> = { AUS: 6500 };
export const maxUnitValue = (region?: string | null): number => (region && Object.hasOwn(MAX_UNIT_VALUE_BY_REGION, region) ? MAX_UNIT_VALUE_BY_REGION[region]! : MAX_UNIT_VALUE);
/** A unit value capped at the marketplace's maximum (null stays null). */
export const capUnitValue = (v: number | null, region?: string | null): number | null => (v === null ? null : Math.min(v, maxUnitValue(region)));

/**
 * A unit lost before a customer order: the seller's cost, or in Australia Amazon's estimated proceeds (times `factor` for units that were
 * unsellable already); nothing known: Amazon's estimate.
 */
export function preOrderValue(cost: number | null | undefined, factor = 1, ctx: ValueContext = {}): UnitValuation {
  if (cost === null || cost === undefined || !Number.isFinite(cost)) return { unitValue: null, basis: 'amazon_estimate' };
  const proceeds = ctx.kind === 'proceeds';
  return {
    unitValue: capUnitValue(Math.max(0, cost) * factor, ctx.region),
    basis: factor === 1 ? (proceeds ? 'proceeds' : 'cost') : (proceeds ? 'reduced_proceeds' : 'reduced_cost'),
  };
}

/** The basis of a claim made of several products: all known, some unknown, or none known. */
export function groupBasis(known: number, unknown: number, kind: CostKind = 'cost'): ValuationBasis {
  if (known === 0) return 'amazon_estimate';
  if (kind === 'proceeds') return unknown > 0 ? 'partial_proceeds' : 'proceeds';
  return unknown > 0 ? 'partial_cost' : 'cost';
}

/** A unit lost after a customer order (customer returns): sale price minus Amazon's fees. */
export function postOrderValue(item: { salesPrice: number; estimatedFeesTotal: number } | null | undefined, region?: string | null): UnitValuation {
  return item ? { unitValue: capUnitValue(item.salesPrice - item.estimatedFeesTotal, region), basis: 'sale_price' } : { unitValue: null, basis: 'amazon_estimate' };
}

/**
 * The claim's amount: units x unit value. No units: no amount. Nothing left to claim (0 or fewer units): 0, whether or not the value is
 * known, so empty rows are cleaned up as before. Units left but no value (no cost entered): null, shown as "Amazon's estimate".
 */
export function claimAmount(units: number | null | undefined, v: UnitValuation): number | null {
  if (units === null || units === undefined) return null;
  if (v.unitValue === null) return units > 0 ? null : 0;
  return units * v.unitValue;
}

/** Writes the valuation onto a claim row: UnitValue, ValuationBasis and ExpectedAmount. */
export function applyValuation<T extends { unitValue: number | null; valuationBasis: string | null; expectedAmount: number | null }>(
  row: T, units: number | null | undefined, v: UnitValuation,
): T {
  row.unitValue = v.unitValue;
  row.valuationBasis = v.basis;
  row.expectedAmount = claimAmount(units, v);
  return row;
}

/** The words the lists show for a basis. */
export const VALUATION_LABEL: Record<ValuationBasis, string> = {
  cost: 'Your cost', partial_cost: 'Your cost (some products have none)', reduced_cost: 'Reduced cost (unsellable)',
  proceeds: 'Estimated proceeds (price - fees)', partial_proceeds: 'Estimated proceeds (some products have none)', reduced_proceeds: 'Reduced proceeds (unsellable)', amazon_estimate: "No sourcing cost: Amazon's estimate", sale_price: 'Sale price - fees', refund: 'Refund amount',
  fee: 'Fee charged in excess',
};
export const valuationLabel = (b: string | null | undefined): string => (b && Object.hasOwn(VALUATION_LABEL, b) ? VALUATION_LABEL[b as ValuationBasis] : '');

/** valuationLabel in SQL, for lists sorted and filtered by MySQL. */
export function valuationLabelSql(col: unknown): SQL {
  const whens = (Object.keys(VALUATION_LABEL) as ValuationBasis[]).map((k) => sql`WHEN ${k} THEN ${VALUATION_LABEL[k]}`);
  return sql`(CASE ${col} ${sql.join(whens, sql` `)} ELSE '' END)`;
}
