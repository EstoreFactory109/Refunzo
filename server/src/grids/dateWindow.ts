import { HttpError } from '../http/httpError.js';
import type { GridQuery } from './query.js';

/**
 * The date range a page is limited to (the shared date picker of the customer and back-office apps). Days are `YYYY-MM-DD`, both ends included.
 * No range (`from` and `to` both left out) is "All time". A row whose date is unknown always counts: it is an open balance or a case nobody has
 * dated yet, and hiding it would hide money that is owed.
 */
export interface DayWindow {
  from: string;
  to: string;
}

/** The two query-string parameters every dated list accepts (add them to the route's `extra`). */
export const DATE_EXTRA = ['from', 'to'] as const;

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function bad(field: string, message: string): HttpError {
  return new HttpError(400, 'One or more validation errors occurred.', { [field]: [message] });
}

/** A real calendar day written `YYYY-MM-DD`. */
export function isDay(s: string): boolean {
  const m = DAY_RE.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

/** The range of a list request: null for All time; 400 for half a range, a malformed day or a range that ends before it starts. */
export function dayWindow(q: GridQuery): DayWindow | null {
  const from = q.extra['from'], to = q.extra['to'];
  if ((from === undefined || from === '') && (to === undefined || to === '')) return null;
  if (from === undefined || from === '') throw bad('from', 'from is required when to is given.');
  if (to === undefined || to === '') throw bad('to', 'to is required when from is given.');
  if (!isDay(from)) throw bad('from', 'from must be a day written YYYY-MM-DD.');
  if (!isDay(to)) throw bad('to', 'to must be a day written YYYY-MM-DD.');
  if (from > to) throw bad('to', 'to must not be before from.');
  return { from, to };
}

/** The day of a list value: an API date-time (`2026-01-13T14:55:34.683`, UTC) or a Date; null when there is none. */
export function dayOf(v: unknown): string | null {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString().slice(0, 10);
  if (typeof v !== 'string' || v.length < 10) return null;
  const d = v.slice(0, 10);
  return isDay(d) ? d : null;
}

/** Whether a row with this day counts for the range (no range: always; no day: always). */
export function inDayWindow(day: string | null, w: DayWindow | null): boolean {
  return w === null || day === null || (day >= w.from && day <= w.to);
}

type Prefilter<R> = (rows: R[], q: GridQuery) => R[];

/** A list pre-filter that keeps the rows whose day (`pick`) falls in the request's range, and every row without a day. */
export function byDay<R>(pick: (r: R) => string | null): Prefilter<R> {
  return (rows, q) => {
    const w = dayWindow(q);
    return w === null ? rows : rows.filter((r) => inDayWindow(pick(r), w));
  };
}

/** A list pre-filter for rows that cover a whole month (`pick` = any day of it): kept when that month overlaps the range. */
export function byMonth<R>(pick: (r: R) => string | null): Prefilter<R> {
  return (rows, q) => {
    const w = dayWindow(q);
    if (w === null) return rows;
    return rows.filter((r) => {
      const d = pick(r);
      if (d === null) return true;
      return d.slice(0, 7) >= w.from.slice(0, 7) && d.slice(0, 7) <= w.to.slice(0, 7);
    });
  };
}

/** Pre-filters applied one after the other. */
export function chain<R>(...filters: (Prefilter<R> | undefined)[]): Prefilter<R> {
  return (rows, q) => filters.reduce((acc, f) => (f ? f(acc, q) : acc), rows);
}
