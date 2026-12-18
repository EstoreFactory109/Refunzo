/**
 * Sales numbers from Amazon's All Orders report (GET_FLAT_FILE_ALL_ORDERS_DATA_BY_ORDER_DATE_GENERAL) instead of one
 * orderMetrics call per product. Pure functions: the report parser and the planner of which date ranges to request.
 *
 * Checked against orderMetrics for a real seller (30 days, 10 ASINs): per-ASIN units match exactly when cancelled rows are
 * left out and only the seller's own marketplace counts (the report also lists e.g. Amazon.com.mx and "Non-Amazon" rows).
 */
import { COUNTRY_DOMAIN } from './amazonMarketplace.js';

/** The `sales-channel` value of a seller's own marketplace, e.g. USA -> "amazon.com" (lower case). Null for an unknown region. */
export function salesChannelOf(region: string | null | undefined): string | null {
  const domain = COUNTRY_DOMAIN[(region ?? '').trim().toUpperCase()];
  return domain ? `amazon${domain}` : null;
}

/**
 * Sales-channel names Amazon uses that differ from "amazon" + the marketplace domain, found by comparing whole reports with Amazon's own
 * per-product sales numbers (a seller's report in Belgium labels its orders "Amazon.com.be"; the site address is amazon.be).
 */
const CHANNEL_ALIASES: Record<string, string[]> = { BEL: ['amazon.com.be'] };

/** Every sales-channel name that counts as the seller's own marketplace (lower case): the name from the domain, plus the known aliases. */
export function salesChannelsOf(region: string | null | undefined): string[] {
  const main = salesChannelOf(region);
  return main ? [main, ...(CHANNEL_ALIASES[(region ?? '').trim().toUpperCase()] ?? [])] : [];
}

/**
 * Same time zones as SellerQI (utils/marketplaceTimezone.js): Seller Central and the Ads console count a day in the marketplace's own
 * time; Amazon reports the North American marketplaces in Pacific time.
 */
const MARKETPLACE_TZ: Record<string, string> = {
  USA: 'America/Los_Angeles', CAN: 'America/Los_Angeles', MEX: 'America/Los_Angeles', BRA: 'America/Sao_Paulo',
  IE: 'Europe/Dublin', ESP: 'Europe/Madrid', GBR: 'Europe/London', FRA: 'Europe/Paris', BEL: 'Europe/Brussels', NLD: 'Europe/Amsterdam',
  DEU: 'Europe/Berlin', ITA: 'Europe/Rome', SWE: 'Europe/Stockholm', ZAF: 'Africa/Johannesburg', POL: 'Europe/Warsaw', EGY: 'Africa/Cairo',
  TUR: 'Europe/Istanbul', SAU: 'Asia/Riyadh', ARE: 'Asia/Dubai', IND: 'Asia/Kolkata', SGP: 'Asia/Singapore', AUS: 'Australia/Sydney', JPN: 'Asia/Tokyo',
};

/**
 * The time zone orders are counted in. ESF_MARKETPLACE_DAYS=true: the marketplace's own day, as SellerQI and BidBison count it (central
 * fetch: one day boundary in every app). Unset: UTC days, as before.
 */
export function orderDayZone(region: string | null | undefined): string {
  if (String(process.env.ESF_MARKETPLACE_DAYS ?? '').trim().toLowerCase() !== 'true') return 'UTC';
  return MARKETPLACE_TZ[(region ?? '').trim().toUpperCase()] ?? 'America/Los_Angeles';
}

const dayFormats = new Map<string, Intl.DateTimeFormat>();
/** The calendar day (YYYY-MM-DD) of an instant in `zone`. */
export function dayIn(epochMs: number, zone: string): string {
  if (zone === 'UTC') return new Date(epochMs).toISOString().slice(0, 10);
  let f = dayFormats.get(zone);
  if (!f) dayFormats.set(zone, (f = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' })));
  return f.format(new Date(epochMs));
}

/** The instant a calendar day starts in `zone` (handles summer time: the offset is read for that day). */
export function dayStartIn(day: string, zone: string): number {
  const utcMidnight = Date.parse(`${day}T00:00:00Z`);
  if (zone === 'UTC') return utcMidnight;
  let t = utcMidnight;
  for (let i = 0; i < 3; i++) { // converge on the local midnight (one step usually; a second across a change of offset)
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(t));
    const g = (k: string) => Number(parts.find((p) => p.type === k)!.value);
    const shownAsUtc = Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'), g('second'));
    t -= shownAsUtc - utcMidnight;
  }
  return t;
}

/** The days of `zone` that lie wholly inside [from, to] (ISO times). */
export function fullDaysIn(from: string, to: string, zone: string): string[] {
  const start = Date.parse(from);
  const end = Date.parse(to);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return [];
  const out: string[] = [];
  let day = dayIn(start, zone);
  if (dayStartIn(day, zone) < start) day = addDaysText(day, 1);
  for (let i = 0; i < 800; i++) {
    const next = addDaysText(day, 1);
    if (dayStartIn(next, zone) - 1 > end) break;
    out.push(day);
    day = next;
  }
  return out;
}

export interface ParsedOrders {
  /** units per day (YYYY-MM-DD, UTC or the marketplace's day: orderDayZone) per ASIN */
  days: Map<string, Map<string, number>>;
  /** order lines in the report (any channel / status): 0 means the report was empty */
  lines: number;
  /** units kept */
  units: number;
}

/** Sums `quantity` per purchase day (in `zone`, UTC by default) and ASIN; skips cancelled orders and other channels than `salesChannel`. */
export function parseOrders(text: string, salesChannel: string | readonly string[], zone = 'UTC'): ParsedOrders {
  const out: ParsedOrders = { days: new Map(), lines: 0, units: 0 };
  if (text.trim() === '') return out; // Amazon sometimes finishes a report with an EMPTY document: no lines, not a malformed report
  const lines = text.split(/\r?\n/);
  const head = (lines[0] ?? '').split('\t').map((h) => h.trim().toLowerCase());
  const col = { date: head.indexOf('purchase-date'), status: head.indexOf('order-status'), channel: head.indexOf('sales-channel'), asin: head.indexOf('asin'), qty: head.indexOf('quantity') };
  if (col.date < 0 || col.asin < 0 || col.qty < 0) throw new Error(`orders report without the expected columns (header: ${head.slice(0, 12).join(', ')})`);
  const channels = new Set((typeof salesChannel === 'string' ? [salesChannel] : salesChannel).map((c) => c.toLowerCase()));
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim() === '') continue;
    out.lines++;
    const f = line.split('\t');
    if (col.status >= 0 && (f[col.status] ?? '').trim().toLowerCase() === 'cancelled') continue;
    if (col.channel >= 0 && !channels.has((f[col.channel] ?? '').trim().toLowerCase())) continue;
    const asin = (f[col.asin] ?? '').trim();
    const qty = Number.parseInt((f[col.qty] ?? '').trim(), 10);
    const when = new Date((f[col.date] ?? '').trim());
    if (!asin || !Number.isFinite(qty) || qty <= 0 || Number.isNaN(when.getTime())) continue;
    const day = dayIn(when.getTime(), zone);
    const perAsin = out.days.get(day) ?? out.days.set(day, new Map()).get(day)!;
    perAsin.set(asin, (perAsin.get(asin) ?? 0) + qty);
    out.units += qty;
  }
  return out;
}

const DAY_MS = 86_400_000;
const dayOf = (s: string) => Date.parse(`${s}T00:00:00Z`);
export const addDaysText = (s: string, n: number) => new Date(dayOf(s) + n * DAY_MS).toISOString().slice(0, 10);
/** Every day from `from` to `to`, both included. */
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = dayOf(from); t <= dayOf(to); t += DAY_MS) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

/** Days per report by how busy the seller is: a 30-day report of a very busy seller does not finish in time (SellerQI uses 3). */
export function daysPerReport(unitsPerDay: number): number {
  if (unitsPerDay >= 2000) return 3;
  if (unitsPerDay >= 300) return 7;
  return 30;
}

export interface DayRange { from: string; to: string }

/**
 * The ranges to request tonight: every day of the window not fetched yet, plus the last `resyncDays` (orders change status
 * after they are placed), cut into runs of consecutive days of at most `perReport` days, newest first, at most `cap` ranges.
 */
export function planRanges(o: { windowFrom: string; yesterday: string; fetched: Set<string>; resyncDays: number; perReport: number; cap: number }): DayRange[] {
  const resyncFrom = addDaysText(o.yesterday, -(o.resyncDays - 1));
  const wanted = daysBetween(o.windowFrom, o.yesterday).filter((d) => d >= resyncFrom || !o.fetched.has(d)).reverse(); // newest first
  const ranges: DayRange[] = [];
  let cur: { from: string; to: string; n: number } | null = null;
  for (const d of wanted) {
    if (cur && addDaysText(cur.from, -1) === d && cur.n < o.perReport) { cur.from = d; cur.n++; continue; }
    if (cur) ranges.push({ from: cur.from, to: cur.to });
    if (ranges.length >= o.cap) return ranges;
    cur = { from: d, to: d, n: 1 };
  }
  if (cur && ranges.length < o.cap) ranges.push({ from: cur.from, to: cur.to });
  return ranges;
}

export const rangeChunk = (r: DayRange) => `${r.from}_${r.to}`;
export function chunkRange(chunk: string): DayRange {
  const [from, to] = chunk.split('_');
  if (!from || !to) throw new Error(`bad orders chunk "${chunk}"`);
  return { from, to };
}
