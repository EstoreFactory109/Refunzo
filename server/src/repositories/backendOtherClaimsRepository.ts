import { and, eq } from 'drizzle-orm';
import { guidEq, newGuid } from '../common/guid.js';
import { CommonRepository } from '../db/commonRepository.js';
import { backendOtherClaims } from '../db/schema/tables.js';
import { tableMeta } from '../db/schema/meta.js';
import { newBackendOtherClaims, type BackendOtherClaims, type FeeProtector, type OtherClaimType, type PersonTokens } from '../db/schema/entities.js';
import { ruleFor, stampClaim } from '../claims/claimRules.js';
import { capUnitValue, type ValuationBasis } from '../claims/valuation.js';
import { listAt, splitString } from '../common/dotnetString.js';
import type { RepoDeps } from './support.js';
import { splitLines } from './importSupport.js';
import type { Repositories } from './index.js';

const DAY_MS = 86_400_000;
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const dayOf = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

/** A claim as a detector finds it; the repository adds the ids, the window and keeps the case columns of an existing row. */
export interface FoundClaim {
  claimKey: string;
  sku: string; fnSKU: string; asin: string;
  orderId: string | null;
  units: number;
  unitValue: number | null;
  basis: ValuationBasis;
  currency: string | null;
  eventDate: Date | null;
  details: string;
}

/** Customer returns refunded more than this many days ago are no longer read (the window closes at day 120). */
export const RETURNS_LOOKBACK_DAYS = 150;

/** A length in cm. */
function toCm(v: number, units: string | null | undefined): number {
  const u = (units ?? '').trim().toLowerCase();
  if (['in', 'inch', 'inches'].includes(u)) return v * 2.54;
  if (['mm', 'millimeter', 'millimeters'].includes(u)) return v / 10;
  if (['m', 'meter', 'meters', 'metre', 'metres'].includes(u)) return v * 100;
  return v; // cm, or unknown
}

/** One line of the monthly storage fee report (GET_FBA_STORAGE_FEE_CHARGES_DATA), the fields the storage claim uses. */
export interface StorageFeeLine {
  asin: string; fnsku: string; month: string;
  longest: number; median: number; shortest: number; units: string;
  averageQuantity: number; fee: number; currency: string;
}

export function parseStorageFees(text: string): StorageFeeLine[] {
  const lines = splitLines(text);
  const h = splitString(listAt(lines, 0), '\t', true).map((x) => x.trim().toLowerCase());
  const ix = (n: string) => h.indexOf(n);
  const c = {
    asin: ix('asin'), fnsku: ix('fnsku'), month: ix('month_of_charge'), l: ix('longest_side'), m: ix('median_side'), s: ix('shortest_side'),
    units: ix('measurement_units'), qty: ix('average_quantity_on_hand'), fee: ix('estimated_monthly_storage_fee'), cur: ix('currency'),
  };
  const out: StorageFeeLine[] = [];
  const n = (t: string[], i: number) => { const v = Number.parseFloat(i >= 0 ? listAt(t, i) : ''); return Number.isFinite(v) ? v : 0; };
  for (let i = 1; i < lines.length; i++) {
    if (lines[i]!.trim() === '') continue;
    const t = splitString(lines[i]!, '\t');
    const at = (k: number) => (k >= 0 ? listAt(t, k).trim() : '');
    if (at(c.fnsku) === '' || at(c.month) === '') continue;
    out.push({
      asin: at(c.asin), fnsku: at(c.fnsku), month: at(c.month).slice(0, 7), longest: n(t, c.l), median: n(t, c.m), shortest: n(t, c.s), units: at(c.units),
      averageQuantity: n(t, c.qty), fee: n(t, c.fee), currency: at(c.cur),
    });
  }
  return out;
}

/**
 * The storage fee charged above what the seller's own measurements would cost, per FNSKU and month: storage is billed on cubic volume, so the
 * fee shrinks by the ratio of the seller's volume to Amazon's. Only products with the seller's measurements (a Fee Protector Actual row).
 */
export function storageClaims(lines: StorageFeeLine[], actualByFnSku: Map<string, FeeProtector>, amazonByFnSku: Map<string, FeeProtector>): FoundClaim[] {
  const groups = new Map<string, StorageFeeLine[]>();
  for (const l of lines) {
    const k = `${l.fnsku}|${l.month}`;
    const g = groups.get(k);
    if (g) g.push(l); else groups.set(k, [l]);
  }
  const out: FoundClaim[] = [];
  for (const [key, g] of groups) {
    const first = g[0]!;
    const actual = actualByFnSku.get(first.fnsku);
    if (!actual || !actual.longest || !actual.median || !actual.shortest) continue;
    const units = amazonByFnSku.get(first.fnsku)?.dimensionUnits || actual.dimensionUnits;
    const theirs = toCm(first.longest, first.units) * toCm(first.median, first.units) * toCm(first.shortest, first.units);
    const ours = toCm(actual.longest, units) * toCm(actual.median, units) * toCm(actual.shortest, units);
    if (!(theirs > 0) || !(ours > 0) || ours >= theirs) continue;
    const fee = g.reduce((s, l) => s + l.fee, 0), qty = g.reduce((s, l) => s + l.averageQuantity, 0);
    const over = round2(fee * (1 - ours / theirs));
    if (over <= 0) continue;
    const [y, m] = first.month.split('-').map(Number) as [number, number];
    out.push({
      claimKey: key, sku: actual.sku, fnSKU: first.fnsku, asin: first.asin || actual.asin, orderId: first.month, units: round2(qty),
      unitValue: qty > 0 ? over / qty : over, basis: 'fee', currency: first.currency || null,
      // storage fees are charged between the 7th and the 15th of the next month
      eventDate: Number.isFinite(y) && Number.isFinite(m) ? new Date(Date.UTC(y, m, 7)) : null,
      details: `storage ${first.month}: fee ${round2(fee)} on ${round2(theirs / 1000)} L per unit, ${round2(ours / 1000)} L by your measurements`,
    });
  }
  return out;
}

/** The new claim types (BackendOtherClaims, migration 020; QUIRKS #59). */
export class BackendOtherClaimsRepository extends CommonRepository<BackendOtherClaims> {
  constructor(deps: RepoDeps, private readonly repos: Repositories) {
    super(deps.db, backendOtherClaims, tableMeta.backendOtherClaims, { now: deps.now });
  }

  private active(token: PersonTokens, type: OtherClaimType): Promise<BackendOtherClaims[]> {
    return this.get((c) => c.isActive === true && c.claimType === type && guidEq(c.personTokenId, token.id),
      and(eq(backendOtherClaims.personTokenId, token.id.toLowerCase()), eq(backendOtherClaims.claimType, type), eq(backendOtherClaims.isActive, true)));
  }

  /** The removed rows of one type (IsActive = 0): their keys are still taken (UX_BackendOtherClaims_Key). */
  private removed(token: PersonTokens, type: OtherClaimType): Promise<BackendOtherClaims[]> {
    return this.get((c) => c.isActive === false && c.claimType === type && guidEq(c.personTokenId, token.id),
      and(eq(backendOtherClaims.personTokenId, token.id.toLowerCase()), eq(backendOtherClaims.claimType, type), eq(backendOtherClaims.isActive, false)));
  }

  /**
   * Writes the claims a detector found: new ones are inserted, existing ones (same type and key) updated, keeping their case. Rows the detector
   * would have found but no longer does (`stale` says which rows it looked at) are removed unless a case was filed for them.
   * A claim found again after it was removed keeps its row (the key is unique, removed rows included): brought back when Refunzo removed it
   * (removed in the seller's name: a detector run, a report taken back), left removed when the team deleted it in the back office.
   */
  async apply(token: PersonTokens, type: OtherClaimType, found: FoundClaim[], stale: (row: BackendOtherClaims) => boolean): Promise<{ inserted: number; updated: number; removed: number }> {
    const today = this.nowFn();
    const existing = await this.active(token, type);
    const byKey = new Map(existing.map((e) => [e.claimKey, e]));
    const removedByKey = new Map((await this.removed(token, type)).map((e) => [e.claimKey, e]));
    const inserts: BackendOtherClaims[] = [], updates: BackendOtherClaims[] = [];
    for (const f of found) {
      const removed = byKey.has(f.claimKey) ? undefined : removedByKey.get(f.claimKey.slice(0, 255));
      if (removed) {
        if (!guidEq(removed.modifiedBy ?? '', token.personId)) continue; // deleted by the team: stays deleted
        removed.isActive = true;
        byKey.set(f.claimKey, removed);
      }
      const expected = f.unitValue === null ? null : round2(f.units * f.unitValue);
      const row = byKey.get(f.claimKey) ?? newBackendOtherClaims({
        id: newGuid(), personId: token.personId, region: token.region, personTokenId: token.id, claimType: type, claimKey: f.claimKey.slice(0, 255), reimbursedAmount: 0, caseId: '', caseStatus: '',
      });
      Object.assign(row, {
        sku: f.sku, fnSKU: f.fnSKU, asin: f.asin, orderId: f.orderId, units: f.units, unitValue: f.unitValue === null ? null : round2(f.unitValue),
        expectedAmount: expected, valuationBasis: f.basis, currency: f.currency, eventDate: f.eventDate, details: f.details.slice(0, 1000),
      });
      stampClaim(row, type, f.eventDate, today);
      (byKey.has(f.claimKey) ? updates : inserts).push(row);
    }
    const keys = new Set(found.map((f) => f.claimKey));
    const gone = existing.filter((e) => !keys.has(e.claimKey) && (e.caseId ?? '').trim() === '' && stale(e));
    if (inserts.length) await this.insertRange(inserts, token.personId);
    if (updates.length) await this.updateRange(updates, token.personId);
    for (const g of gone) await this.delete(g, token.personId);
    return { inserted: inserts.length, updated: updates.length, removed: gone.length };
  }

  /**
   * Customer returns: units refunded (Finances API) but neither sent back (customer returns report) nor paid by Amazon (reimbursements report),
   * once the refund is old enough to claim (ruleFor('returns', region).fromDays). Valued as Amazon pays it (QUIRKS #60): the refunded principal less
   * the referral fee refunded with it (both from the refund) and less the fulfillment fee (the Amazon fees report, Fee Protector's Amazon row
   * for the SKU). Without a fulfillment fee on file the value stays at principal less referral, and Details says so.
   */
  async detectReturns(token: PersonTokens) {
    const today = dayOf(this.nowFn());
    const from = new Date(today.getTime() - RETURNS_LOOKBACK_DAYS * DAY_MS);
    const to = new Date(today.getTime() - (ruleFor('returns', token.region).fromDays - 1) * DAY_MS);
    const fulfillment = new Map<string, number>();
    for (const f of await this.repos.feeProtector.getAllByPersonId(token.personId)) {
      if (f.feeProtectorType === 'Amazon' && guidEq(f.personTokenId, token.id) && f.sku && f.fulfillmentFee !== null && f.fulfillmentFee > 0) fulfillment.set(f.sku, f.fulfillmentFee);
    }
    const found: FoundClaim[] = [];
    const refunded = await this.repos.returnEvents.refundedOrders(token.id, from, to);
    const orderFees = await this.repos.returnEvents.orderFulfillmentFees(token.id, refunded.map((o) => o.orderId));
    for (const o of refunded) {
      const units = o.refunded - Math.max(0, o.returned) - Math.max(0, o.reimbursed);
      if (units <= 0 || o.refunded <= 0) continue;
      const order = orderFees.get(o.orderId);
      if (order?.fba === false) continue; // shipped by the seller: Amazon owes nothing for a unit not sent back
      const net = o.refundAmount > 0 ? o.refundAmount / o.refunded : null; // principal less referral, per unit
      // the fee Amazon charged on this order (what it takes off when it pays, spec US-3), else today's fee report
      const own = order?.fees.get(o.sku) ?? (order?.fees.size === 1 ? [...order.fees.values()][0]! : null);
      const fee = own ?? fulfillment.get(o.sku) ?? null;
      const unitValue = net === null ? null : capUnitValue(Math.max(0, net - (fee ?? 0)), token.region);
      found.push({
        claimKey: `${o.orderId}|${o.sku}`, sku: o.sku, fnSKU: o.fnSku ?? '', asin: o.asin ?? '', orderId: o.orderId, units,
        unitValue, basis: net !== null ? 'refund' : 'amazon_estimate', currency: o.currency, eventDate: o.firstRefund,
        details: `refunded ${o.refunded}, returned ${o.returned}, reimbursed ${o.reimbursed}; `
          + (net === null ? 'no refund amount' : fee === null ? 'refund less referral fee (fulfillment fee unknown)'
            : `refund less referral fee and fulfillment fee ${round2(fee)} ${own !== null ? 'from the order' : "from today's fee report"}`),
      });
    }
    await this.repos.returnEvents.deleteBefore(token.id, new Date(today.getTime() - (RETURNS_LOOKBACK_DAYS + 60) * DAY_MS));
    return this.apply(token, 'returns', found, (e) => !!e.eventDate && e.eventDate >= from && e.eventDate < to);
  }

  /**
   * Removal orders sent back to the seller: on a completed (or cancelled) Return order, the units neither cancelled, shipped, disposed nor still
   * in process are missing. Valued at the seller's cost (Product costs); without one Amazon uses its own estimate.
   * Amazon's window (removal claims, G9ZB3H4DP4H72U6R): no sooner than 15 days after the last confirmed movement, and within 75 days of the
   * removal shipment's creation. The claim's day is the order's request date (the shipment is created after it, so 75 days from it can only
   * end early, never late), and a claim is only listed from 15 days after the order's last update.
   */
  async detectRemovals(token: PersonTokens) {
    const costs = await this.repos.productCosts.costIndex(token.id, token.region);
    const found: FoundClaim[] = [];
    const settledBefore = dayOf(this.nowFn()).getTime() - ruleFor('removals', token.region).fromDays * DAY_MS;
    for (const o of await this.repos.removalOrders.forToken(token.id)) {
      if (o.orderType.toLowerCase() !== 'return' || !['completed', 'cancelled'].includes(o.orderStatus.toLowerCase())) continue;
      const lastMoved = o.lastUpdatedDate ?? o.requestDate;
      if (lastMoved && dayOf(lastMoved).getTime() > settledBefore) continue; // too early to file: listed once 15 days have passed
      const missing = o.requested - o.cancelled - o.shipped - o.disposed - o.inProcess;
      if (missing <= 0) continue;
      const cost = costs.find(null, o.fnSku, o.sku);
      found.push({
        claimKey: `${o.orderId}|${o.fnSku}|${o.disposition}`, sku: o.sku, fnSKU: o.fnSku, asin: '', orderId: o.orderId, units: missing,
        unitValue: capUnitValue(cost, token.region), basis: cost === null ? 'amazon_estimate' : costs.kind === 'proceeds' ? 'proceeds' : 'cost', currency: o.currency || null, eventDate: o.requestDate ?? o.lastUpdatedDate,
        details: `${o.disposition || 'removal'}: requested ${o.requested}, cancelled ${o.cancelled}, shipped ${o.shipped}, disposed ${o.disposed}, in process ${o.inProcess}`,
      });
    }
    return this.apply(token, 'removals', found, () => true);
  }

  /**
   * Removal order units the seller reported as arrived damaged or wrongly graded (RemovalProblems, the Shipments page): one claim per order,
   * FNSKU and problem, valued like a missing removal unit (the seller's cost, in Australia estimated proceeds; Amazon's estimate without one).
   * The claim's day: the day received for damaged units everywhere and for grading in the US (Removal claims G9ZB3H4DP4H72U6R, "60 days after
   * delivery"); the removal date (the order's request date) for grading in Australia (spec AU-5).
   */
  async detectRemovalProblems(token: PersonTokens) {
    const costs = await this.repos.productCosts.costIndex(token.id, token.region);
    const day = (s: string | null) => (s === null ? null : new Date(`${s}T00:00:00Z`));
    const found = { removal_damaged: [] as FoundClaim[], removal_grading: [] as FoundClaim[] };
    for (const p of await this.repos.removalProblems.forToken(token.id)) {
      const type = p.problemType === 'damaged' ? 'removal_damaged' : 'removal_grading';
      const cost = costs.find(null, p.fnSku, p.sku);
      const auGrading = type === 'removal_grading' && (token.region ?? '').toUpperCase() === 'AUS';
      found[type].push({
        claimKey: `${p.orderId}|${p.fnSku}`, sku: p.sku, fnSKU: p.fnSku, asin: '', orderId: p.orderId, units: p.units,
        unitValue: capUnitValue(cost, token.region), basis: cost === null ? 'amazon_estimate' : costs.kind === 'proceeds' ? 'proceeds' : 'cost', currency: p.currency || null,
        eventDate: auGrading ? day(p.requestDate) ?? day(p.receivedDate) : day(p.receivedDate) ?? day(p.requestDate),
        details: `${p.problemType === 'damaged' ? 'arrived damaged' : 'graded wrong'}: ${p.units} of ${p.shipped} shipped, received ${p.receivedDate ?? 'date not given'}`
          + (p.note ? `; seller's note: ${p.note}` : '') + (p.photos > 0 ? `; ${p.photos} photo${p.photos === 1 ? '' : 's'}` : '; no photos yet'),
      });
    }
    const a = await this.apply(token, 'removal_damaged', found.removal_damaged, () => true);
    const b = await this.apply(token, 'removal_grading', found.removal_grading, () => true);
    return { inserted: a.inserted + b.inserted, updated: a.updated + b.updated, removed: a.removed + b.removed };
  }

  /** Storage fees (monthly storage fee report) charged on Amazon's measurements where the seller's are smaller. */
  async storeStorageFees(text: string, token: PersonTokens) {
    const lines = parseStorageFees(text);
    const fees = (await this.repos.feeProtector.getAllByPersonId(token.personId)).filter((f) => guidEq(f.personTokenId, token.id));
    const actual = new Map<string, FeeProtector>(), amazon = new Map<string, FeeProtector>();
    for (const f of fees) (f.feeProtectorType === 'Actual' ? actual : amazon).set(f.fnSKU, f);
    const found = storageClaims(lines, actual, amazon);
    const months = new Set(lines.map((l) => l.month));
    return this.apply(token, 'storage', found, (e) => months.has(e.orderId ?? ''));
  }
}
