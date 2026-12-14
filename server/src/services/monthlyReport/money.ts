import { regionToCurrency } from '../../common/countryCurrency.js';
import type { Money, ReportPeriod } from './types.js';

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** The calendar month "YYYY-MM" as a naive [start, end) period. Throws on a malformed key. */
export function monthPeriod(key: string): ReportPeriod {
  const m = /^(\d{4})-(\d{2})$/.exec(key.trim());
  if (!m || +m[2]! < 1 || +m[2]! > 12) throw new Error(`Month must look like 2026-11, got "${key}"`);
  const y = +m[1]!, mo = +m[2]! - 1;
  return {
    start: new Date(Date.UTC(y, mo, 1)),
    end: new Date(Date.UTC(y, mo + 1, 1)),
    key: `${m[1]}-${m[2]}`,
    label: `${MONTH_NAMES[mo]} ${y}`,
  };
}

/** The calendar month before the one `today` (naive) is in: the month a report sent on the 6th covers. */
export function previousMonth(today: Date): ReportPeriod {
  const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1));
  return monthPeriod(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
}

/** "Nov" for the trend chart. */
export const shortMonth = (d: Date): string => MONTH_NAMES[d.getUTCMonth()]!.slice(0, 3);

/** A case row's currency: its own column, else its marketplace's (BackendFees has no currency column). Empty when neither is known. */
export function currencyOf(region: string | null | undefined, currency: string | null | undefined): string {
  const own = (currency ?? '').trim().toUpperCase();
  if (own) return own;
  try { return regionToCurrency(region ?? ''); } catch { return ''; }
}

/** Sums per currency, never across them. */
export class MoneyBag {
  private readonly sums = new Map<string, number>();
  add(currency: string, amount: number | null | undefined): this {
    const v = Number(amount ?? 0);
    if (!Number.isFinite(v)) return this;
    this.sums.set(currency, (this.sums.get(currency) ?? 0) + v);
    return this;
  }
  addAll(list: Money[]): this {
    for (const m of list) this.add(m.currency, m.amount);
    return this;
  }
  /** Rounded to the cent, zero amounts left out, largest first. */
  list(): Money[] {
    return [...this.sums.entries()]
      .map(([currency, amount]) => ({ currency, amount: Math.round(amount * 100) / 100 }))
      .filter((m) => m.amount !== 0)
      .sort((a, b) => b.amount - a.amount || a.currency.localeCompare(b.currency));
  }
}

/** The amount in one currency, 0 when absent. */
export const amountIn = (list: Money[], currency: string): number => list.find((m) => m.currency === currency)?.amount ?? 0;

/**
 * "$1,234.50", "€980", "AED 1,200". Intl's en-US symbols are either ASCII or £ € ¥ ₹, which Poppins (the PDF font) draws; its no-break
 * space becomes a plain one for the same reason.
 */
export function formatMoney(m: Money, decimals = 2): string {
  if (!m.currency) return formatNumber(m.amount, decimals);
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: m.currency, minimumFractionDigits: decimals, maximumFractionDigits: decimals })
      .format(m.amount).replace(/ /g, ' ');
  } catch {
    return `${m.currency} ${formatNumber(m.amount, decimals)}`;
  }
}

/** Every currency of a total: "$1,234 + €210". `empty` when there is nothing. */
export function formatMoneyList(list: Money[], decimals = 2, empty = '-'): string {
  return list.length ? list.map((m) => formatMoney(m, decimals)).join(' + ') : empty;
}

export function formatNumber(v: number, decimals = 0): string {
  return new Intl.NumberFormat('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(v);
}

/** "12 Nov 2026" */
export function formatDay(d: Date | null): string {
  if (!d) return '-';
  return `${d.getUTCDate()} ${shortMonth(d)} ${d.getUTCFullYear()}`;
}
