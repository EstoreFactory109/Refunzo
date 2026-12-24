import { sql, type SQL } from 'drizzle-orm';

/**
 * What one unit of a claim is worth.
 *
 * Since 31 March 2025 Amazon pays units lost or damaged BEFORE a customer order (inbound, warehouse lost / damaged / missing, disposed in
 * error, removal orders) at the seller's sourcing cost (Amazon's word since 2025, was "manufacturing cost"), which the seller enters on the Product costs page (ProductCostsRepository).
 * Without a cost Amazon uses its own estimate, which Refunzo cannot know: such a claim carries no amount (basis 'amazon_estimate').
 * Units lost AFTER a customer order (customer returns) are still paid at the sale price minus fees.
 * Units that were already unsellable when Amazon damaged them are paid a reduced value (UNSELLABLE_FACTOR).
 * Amazon pays at most $5,000 per unit (MAX_UNIT_VALUE), whatever the cost or price.
 */
export type ValuationBasis = 'cost' | 'partial_cost' | 'reduced_cost' | 'amazon_estimate' | 'sale_price' | 'refund' | 'fee';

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
 * The most Amazon pays for one unit: $5,000 (FBA inventory reimbursement policy, G200213130, US). Other marketplaces use the same number in
 * their own currency until checked; for Australia (AUD) that is less than US$5,000, so it can only under-claim.
 */
export const MAX_UNIT_VALUE = 5000;
/** A unit value capped at MAX_UNIT_VALUE (null stays null). */
export const capUnitValue = (v: number | null): number | null => (v === null ? null : Math.min(v, MAX_UNIT_VALUE));

/** A unit lost before a customer order: the seller's cost (times `factor` for units that were unsellable already); no cost: Amazon's estimate. */
export function preOrderValue(cost: number | null | undefined, factor = 1): UnitValuation {
  if (cost === null || cost === undefined || !Number.isFinite(cost)) return { unitValue: null, basis: 'amazon_estimate' };
  return { unitValue: capUnitValue(cost * factor), basis: factor === 1 ? 'cost' : 'reduced_cost' };
}

/** A unit lost after a customer order (customer returns): sale price minus Amazon's fees. */
export function postOrderValue(item: { salesPrice: number; estimatedFeesTotal: number } | null | undefined): UnitValuation {
  return item ? { unitValue: capUnitValue(item.salesPrice - item.estimatedFeesTotal), basis: 'sale_price' } : { unitValue: null, basis: 'amazon_estimate' };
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
  cost: 'Your cost', partial_cost: 'Your cost (some products have none)', reduced_cost: 'Reduced cost (unsellable)', amazon_estimate: "No sourcing cost: Amazon's estimate", sale_price: 'Sale price - fees', refund: 'Refund amount',
  fee: 'Fee charged in excess',
};
export const valuationLabel = (b: string | null | undefined): string => (b && Object.hasOwn(VALUATION_LABEL, b) ? VALUATION_LABEL[b as ValuationBasis] : '');

/** valuationLabel in SQL, for lists sorted and filtered by MySQL. */
export function valuationLabelSql(col: unknown): SQL {
  const whens = (Object.keys(VALUATION_LABEL) as ValuationBasis[]).map((k) => sql`WHEN ${k} THEN ${VALUATION_LABEL[k]}`);
  return sql`(CASE ${col} ${sql.join(whens, sql` `)} ELSE '' END)`;
}
