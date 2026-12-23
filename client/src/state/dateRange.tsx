import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';

/** A chosen period, days written YYYY-MM-DD (both included); null = All time. */
export interface DayRange {
  start: string;
  end: string;
}
export type SharedRange = DayRange | null;

export interface DateRangeApi {
  range: SharedRange;
  setRange(r: SharedRange): void;
}

type Side = 'app' | 'admin';
const key = (side: Side) => `refunzo.dateRange.${side}`;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Forget the stored period (sign-out): the next sign-in starts at All time. */
export function clearSharedRange(side: Side): void {
  try { window.sessionStorage.removeItem(key(side)); } catch { /* storage blocked: nothing was kept */ }
}

/** The period this user chose earlier in this browser tab, or null (All time) when none was, or another user chose it. */
function read(side: Side, userId: string): SharedRange {
  try {
    const v = JSON.parse(window.sessionStorage.getItem(key(side)) ?? 'null') as { userId?: unknown; start?: unknown; end?: unknown } | null;
    if (!v || v.userId !== userId || typeof v.start !== 'string' || typeof v.end !== 'string' || !DAY.test(v.start) || !DAY.test(v.end)) return null;
    return { start: v.start, end: v.end };
  } catch {
    return null;
  }
}

function write(side: Side, userId: string, r: SharedRange): void {
  try {
    if (r === null) window.sessionStorage.removeItem(key(side));
    else window.sessionStorage.setItem(key(side), JSON.stringify({ userId, start: r.start, end: r.end }));
  } catch { /* storage blocked: the period lasts until the page reloads */ }
}

const Ctx = createContext<DateRangeApi | null>(null);

/**
 * The one period every dated page of an app shows (the dashboards, the lists): All time until the user picks one, then kept while they move between
 * pages and reload, for this signed-in user only (a sign-out clears it, another user starts at All time).
 */
export function DateRangeProvider({ side, userId, children }: { side: Side; userId: string; children: ReactNode }) {
  const [s, setS] = useState(() => ({ userId, range: read(side, userId) }));
  let cur = s;
  if (s.userId !== userId) {
    // another user signed in (or the session check just answered): their own period, or All time
    cur = { userId, range: read(side, userId) };
    setS(cur);
  }
  const setRange = useCallback((r: SharedRange) => {
    write(side, userId, r);
    setS({ userId, range: r });
  }, [side, userId]);
  return <Ctx.Provider value={{ range: cur.range, setRange }}>{children}</Ctx.Provider>;
}

/** The shared period; outside a provider (a page rendered on its own, in a test) a period of the page's own, starting at All time. */
export function useDateRange(): DateRangeApi {
  const shared = useContext(Ctx);
  const [local, setLocal] = useState<SharedRange>(null);
  return shared ?? { range: local, setRange: setLocal };
}

/** "All time", or the period as people read it ("Mar 01, 2026 – Mar 31, 2026"). */
export function rangeLabel(r: SharedRange): string {
  if (r === null) return 'All time';
  const f = (d: string) => {
    const [y, m, day] = d.split('-').map(Number) as [number, number, number];
    return new Date(Date.UTC(y, m - 1, day)).toLocaleDateString('en-US', { month: 'short', day: '2-digit', year: 'numeric', timeZone: 'UTC' });
  };
  return `${f(r.start)} – ${f(r.end)}`;
}

/** The list query-string parameters of the period (none for All time). */
export function rangeParams(r: SharedRange): { from?: string; to?: string } {
  return r === null ? {} : { from: r.start, to: r.end };
}
