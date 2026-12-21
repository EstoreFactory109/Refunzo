/**
 * SellerQI's reimbursement numbers come from Refunzo's own findings (POST /internal/v1/data/reimbursements, scope data:read, read only).
 * SellerQI shows nothing Refunzo does not have: its Reimbursement page, Dashboard card, all-marketplaces tile and QMate read this answer
 * instead of working the claims out themselves.
 *
 * Body: { sfUserId, marketplaceId, from?, to?, itemsFrom?, maxItems?, kinds? }. Days are YYYY-MM-DD, inclusive; `to` defaults to today,
 * `from` to 365 days before it (at most 400 days), `itemsFrom` to `from`, `maxItems` to 5000 per kind (0 = money only).
 *
 * Answer, per kind (shipments, lost, damaged, disposed, missing, underpaid, fee):
 *   total   SUM(ExpectedAmount) of the rows Refunzo created from..to (the customer dashboard's rule, negatives included; unrounded)
 *   count   claims with something to claim (ExpectedAmount > 0) in the same days
 *   claimTotal  the money of those claims only (no negative rows)
 *   days    { day: [total, count, claimTotal] }, so SellerQI can add up any window inside from..to the same way
 *   items   those claims (itemsFrom..to, and open balances), highest value first, in SellerQI's own field names; `truncated` when there were more
 * plus `state` / `amazon` of this marketplace's connection (Refunzo keeps one connection per marketplace; the pure rules of
 * esf/dataStatus.ts), so SellerQI can say "loading" or "connect / reconnect" instead of showing 0. An unknown person is 404.
 */
import { z } from 'zod';
import { nowNaive } from '../common/dates.js';
import { HttpError } from '../http/httpError.js';
import type { Repositories } from '../repositories/index.js';
import { REIMBURSEMENT_KINDS, type KindRead, type PriceInfo, type ReimbursementKind } from '../repositories/esfReimbursementsRepository.js';
import { amazonHealthOf, dataStateOf, type AmazonHealth, type DataState, type TokenRun } from './dataStatus.js';

export const MAX_ITEMS = 5000;
export const MAX_WINDOW_DAYS = 400;
const DEFAULT_WINDOW_DAYS = 365;
const DAY_MS = 86_400_000;

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const bodySchema = z.object({
  sfUserId: z.string().trim().min(1).max(64),
  marketplaceId: z.string().trim().min(1).max(40),
  from: ymd.optional(),
  to: ymd.optional(),
  itemsFrom: ymd.optional(),
  maxItems: z.number().int().min(0).max(MAX_ITEMS).optional(),
  kinds: z.array(z.enum(REIMBURSEMENT_KINDS)).min(1).optional(),
});

export interface KindAnswer {
  total: number;
  count: number;
  claimTotal: number;
  /** Per day the claim happened: [money incl. negatives, claims, claims money]. */
  days: Record<string, [number, number, number]>;
  /** The same for claims with no day (lost, fees, an undated shipment): open balances, counted in every window. */
  open: [number, number, number];
  items: Record<string, unknown>[];
  truncated: boolean;
}

export interface ReimbursementsAnswer {
  marketplaceId: string;
  region: string;
  from: string;
  to: string;
  itemsFrom: string;
  state: DataState;
  amazon: AmazonHealth;
  kinds: Partial<Record<ReimbursementKind, KindAnswer>>;
}

const dayOf = (d: Date): string => d.toISOString().slice(0, 10);
const addDays = (day: string, n: number): string => dayOf(new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS));
const daysBetween = (a: string, b: string): number => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);

const num = (v: unknown): number => {
  if (v === null || v === undefined || v === '') return 0;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
};
const text = (v: unknown): string => (v === null || v === undefined ? '' : String(v).trim());
/** A DATETIME as YYYY-MM-DD (mysql2 may hand a Date or a string). */
const dayText = (v: unknown): string => {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? '' : dayOf(v);
  const s = text(v);
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : '';
};

const common = (r: Record<string, unknown>) => ({
  id: text(r.Id),
  date: r.EventDay === null || r.EventDay === undefined ? null : text(r.EventDay), // the day it happened; null = open balance
  expectedAmount: num(r.ExpectedAmount),
  reimbursedAmount: num(r.ReimbursedAmount),
  caseId: text(r.CaseId),
  caseStatus: text(r.CaseStatus),
  currency: text(r.Currency),
});

/** Pure: one claim in SellerQI's field names (controllers/finance/ReimbursementController.js). */
export function toSellerQiItem(kind: ReimbursementKind, r: Record<string, unknown>, prices: Map<string, PriceInfo> = new Map()): Record<string, unknown> {
  const c = common(r);
  const price = (fnsku: string) => prices.get(fnsku);
  switch (kind) {
    case 'shipments':
      return {
        ...c, shipmentId: text(r.ShipmentId), shipmentName: text(r.ShipmentName), asin: '', sku: '',
        quantityShipped: num(r.ShippedQuantity), quantityReceived: num(r.LocatedQuantity), discrepancyUnits: num(r.DiscrepancyQuantity),
        unitsReimbursed: 0, unitsOnOtherSku: 0,
      };
    case 'lost':
      return {
        ...c, asin: text(r.ASIN), sku: text(r.SKU), fnsku: text(r.FnSKU), lostUnits: num(r.LostUnits), foundUnits: num(r.FoundUnits),
        reimbursedUnits: num(r.ReimbursedUnits), discrepancyUnits: num(r.DiscrepancyUnits), isUnderpaid: false, underpaidExpectedAmount: 0,
      };
    case 'damaged':
    case 'disposed':
    case 'missing': {
      const fnsku = text(r.FnSKU);
      const p = price(fnsku);
      const units = num(r.DiscrepancyUnits);
      return {
        ...c, eventDate: dayText(r.DateAndTime), referenceId: text(r.ReferenceId), asin: text(r.ASIN), sku: text(p?.sku), fnsku,
        reasonCode: text(r.ReasonCode), disposition: text(r.Disposition), units,
        ...(kind === 'damaged' ? { damagedUnits: units } : kind === 'disposed' ? { disposedUnits: units } : { missingUnits: units }),
        salesPrice: num(p?.salesPrice), fees: num(p?.fees), reimbursementPerUnit: num(p?.reimbursementPerUnit),
      };
    }
    case 'underpaid':
      return {
        ...c, asin: text(r.ASIN), sku: text(r.SKU), fnsku: text(r.FnSKU), reimbursementId: text(r.ReimbursementId),
        reimbursedDate: dayText(r.ReimbursedDate), reasonCode: text(r.ReasonCode), reimbursedUnits: num(r.ReimbursedUnits),
        amountPerUnitReimbursed: num(r.AmountPerUnitReimbursed), amountPerUnitActual: num(r.AmountPerUnitActual),
      };
    case 'fee':
      return {
        ...c, asin: text(r.ASIN), sku: text(r.SKU), fnsku: text(r.FnSKU), quantity: num(r.Quantity),
        chargedFee: num(r.ChargedFee), actualFee: num(r.ActualFee), differenceInFees: num(r.DifferenceInFees),
      };
  }
}

/** Pure: the money and the count of a kind from its open balances and per-day figures, added in day order. */
export function kindTotals(
  days: Record<string, [number, number, number]>,
  open: [number, number, number] = [0, 0, 0],
): { total: number; count: number; claimTotal: number } {
  let total = open[0];
  let count = open[1];
  let claimTotal = open[2];
  for (const day of Object.keys(days).sort()) {
    const [v, n, p] = days[day]!;
    total += v;
    count += n;
    claimTotal += p;
  }
  return { total, count, claimTotal };
}

/** Pure: the window asked for, checked. */
export function resolveWindow(body: { from?: string; to?: string; itemsFrom?: string }, today: string): { from: string; to: string; itemsFrom: string } {
  const to = body.to ?? today;
  const from = body.from ?? addDays(to, -DEFAULT_WINDOW_DAYS);
  if (from > to) throw new HttpError(400, 'Invalid request: from is after to.');
  if (daysBetween(from, to) > MAX_WINDOW_DAYS) throw new HttpError(400, `Invalid request: at most ${MAX_WINDOW_DAYS} days.`);
  const itemsFrom = body.itemsFrom ?? from;
  if (itemsFrom < from || itemsFrom > to) throw new HttpError(400, 'Invalid request: itemsFrom must be inside from..to.');
  return { from, to, itemsFrom };
}

const INVENTORY_KINDS: ReimbursementKind[] = ['damaged', 'disposed', 'missing'];

export async function reimbursementsFor(
  repos: Pick<Repositories, 'persons' | 'personTokens' | 'fetch' | 'amazonRegions' | 'esfReimbursements'>,
  body: unknown,
  now: () => Date = nowNaive,
): Promise<ReimbursementsAnswer> {
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) throw new HttpError(400, 'Invalid request: sfUserId and marketplaceId are required; days are YYYY-MM-DD.');
  const b = parsed.data;
  const window = resolveWindow(b, dayOf(now()));
  const regions = await repos.amazonRegions.getAllRegions();
  const market = regions.find((r) => r.marketPlaceId.trim() === b.marketplaceId);
  if (!market) throw new HttpError(400, 'Unknown marketplace.');
  const person = await repos.persons.getBySfUserId(b.sfUserId);
  if (!person) throw new HttpError(404, 'Unknown person.');
  // this marketplace's connection: whether its first fetch is in and whether Amazon still accepts it
  const tokens = (await repos.personTokens.getTokensForPerson(person.id)).filter((t) => (t.region ?? '').trim() === market.region);
  const runs: TokenRun[] = [];
  for (const tk of tokens) runs.push({ createdOn: tk.createdOn ?? null, run: await repos.fetch.firstRunOfToken(tk.id) });
  const noAccess = new Set((await repos.fetch.noAccessSellers()).map((x) => x.personTokenId.toLowerCase()));
  const amazon = amazonHealthOf(tokens.map((tk) => ({ isActive: tk.isActive, isInError: tk.isInError, noAccess: noAccess.has(tk.id.toLowerCase()) })));
  const state = dataStateOf(runs, now(), person.createdOn ?? null).state;
  const maxItems = b.maxItems ?? MAX_ITEMS;
  const kinds = b.kinds ?? [...REIMBURSEMENT_KINDS];
  const reads = await Promise.all(kinds.map((k) => repos.esfReimbursements.readKind(k, person.id, market.region, window.from, window.to, window.itemsFrom, maxItems)));
  const fnSkus = kinds.flatMap((k, i) => (INVENTORY_KINDS.includes(k) ? reads[i]!.items.map((r) => text(r.FnSKU)) : []));
  const prices = fnSkus.length ? await repos.esfReimbursements.pricesByFnSku(person.id, market.region, fnSkus) : new Map<string, PriceInfo>();
  const out: Partial<Record<ReimbursementKind, KindAnswer>> = {};
  kinds.forEach((k, i) => {
    const read: KindRead = reads[i]!;
    out[k] = { ...kindTotals(read.days, read.open), days: read.days, open: read.open, items: read.items.map((r) => toSellerQiItem(k, r, prices)), truncated: read.truncated };
  });
  return {
    marketplaceId: b.marketplaceId, region: market.region, ...window,
    state, amazon, kinds: out,
  };
}
