/**
 * Replacements for DateTime.Now / DateTime.Today and the .NET date arithmetic/formatting the code depends on.
 *
 * "Naive" dates: JS Dates whose UTC fields hold the wall-clock digits in APP_TZ (no timezone semantics),
 * matching how the .NET code stored DateTime.Now (server-local, Kind=Local) in datetime2 columns.
 * Decision: APP_TZ = UTC. Every call site goes through here so changing it is one setting.
 */

let tz = 'UTC';
let clock: () => number = () => Date.now();

export function setTimeZone(zone: string): void {
  new Intl.DateTimeFormat('en-US', { timeZone: zone }); // throws on invalid zone
  tz = zone;
}
export function getTimeZone(): string {
  return tz;
}
/** Test hook: freeze/advance the clock. */
export function setClock(fn: (() => number) | null): void {
  clock = fn ?? (() => Date.now());
}

function wallClock(epochMs: number, zone: string): Date {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(epochMs));
  const g = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  return new Date(Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'), g('second'), epochMs % 1000));
}

/** Wall-clock (APP_TZ) digits of an instant, as a naive Date. Used for DateTime values that arrive with an offset (STJ converts them to server-local time). */
export function naiveFromInstant(epochMs: number): Date {
  return wallClock(epochMs, tz);
}

/** DateTime.Now */
export function nowNaive(): Date {
  return wallClock(clock(), tz);
}
/** DateTime.Today (local midnight) */
export function todayNaive(): Date {
  const n = nowNaive();
  return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate()));
}

const MS_DAY = 86_400_000;

/** SQL Server DATEDIFF(day, start, end): number of calendar-day boundaries crossed (time of day ignored). */
export function dateDiffDayBoundary(start: Date, end: Date): number {
  const s = Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate());
  const e = Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate());
  return Math.round((e - s) / MS_DAY);
}

/** (later - earlier).Days — TimeSpan.Days truncates toward zero (whole 24h periods). */
export function timeSpanDays(later: Date, earlier: Date): number {
  return Math.trunc((later.getTime() - earlier.getTime()) / MS_DAY);
}

/** DateTime.AddDays */
export function addDays(d: Date, n: number): Date {
  return new Date(d.getTime() + n * MS_DAY);
}
/** DateTime.AddMonths — clamps the day to the end of the target month (31 Mar -1 month = 28/29 Feb). */
export function addMonths(d: Date, n: number): Date {
  const total = d.getUTCFullYear() * 12 + d.getUTCMonth() + n;
  const y = Math.floor(total / 12);
  const m = ((total % 12) + 12) % 12;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(d.getUTCDate(), last), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds()));
}

export const DayOfWeek = { Sunday: 0, Monday: 1, Tuesday: 2, Wednesday: 3, Thursday: 4, Friday: 5, Saturday: 6 } as const;
/** DateTime.DayOfWeek (Sunday = 0) */
export function dayOfWeek(d: Date): number {
  return d.getUTCDay();
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const p2 = (n: number) => String(n).padStart(2, '0');

/** ToString("ddMMMyyyy") e.g. 17Nov2026 (month names hard-coded: en-US, not ICU dependent) */
export function formatDdMMMyyyy(d: Date): string {
  return `${p2(d.getUTCDate())}${MONTHS[d.getUTCMonth()]}${d.getUTCFullYear()}`;
}
/** ToString("MMM, yyyy") e.g. "Jan, 2024" */
export function formatMMMCommaYyyy(d: Date): string {
  return `${MONTHS[d.getUTCMonth()]}, ${d.getUTCFullYear()}`;
}
/** ToString("dd-MMM-yy HH:mm") used in worker log lines */
export function formatLogStamp(d: Date): string {
  return `${p2(d.getUTCDate())}-${MONTHS[d.getUTCMonth()]}-${String(d.getUTCFullYear()).slice(-2)} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
}

/** UTC offset of `zone` at the given instant, formatted like .NET "zzz" (+05:30, -07:00, +00:00). */
export function formatOffset(epochMs: number, zone = tz): string {
  const w = wallClock(epochMs, zone).getTime();
  const diffMin = Math.round((w - Math.floor(epochMs / 1000) * 1000) / 60_000);
  const sign = diffMin < 0 ? '-' : '+';
  const a = Math.abs(diffMin);
  return `${sign}${p2(Math.floor(a / 60))}:${p2(a % 60)}`;
}

/** ToString("yyyy-MM-ddTHH:mm:sszzz") of a naive local date — the SP-API date parameter format. */
export function formatSpApiDate(naive: Date, zone = tz): string {
  // find the instant whose wall-clock in `zone` equals `naive` (two-pass handles DST edges well enough)
  let epoch = naive.getTime();
  for (let i = 0; i < 2; i++) epoch = naive.getTime() - (wallClock(epoch, zone).getTime() - epoch);
  return `${naive.getUTCFullYear()}-${p2(naive.getUTCMonth() + 1)}-${p2(naive.getUTCDate())}T${p2(naive.getUTCHours())}:${p2(naive.getUTCMinutes())}:${p2(naive.getUTCSeconds())}${formatOffset(epoch, zone)}`;
}

/**
 * System.Text.Json serialisation of an Unspecified-kind DateTime: no zone suffix, fraction trimmed of trailing zeros
 * (omitted when zero), up to 7 digits. Pass a MySQL DATETIME(6) *string* to keep microseconds.
 */
export function toNaiveJson(value: Date | string): string {
  if (typeof value === 'string') {
    const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d+))?$/.exec(value);
    if (!m) throw new Error(`Unexpected DATETIME string: ${value}`);
    const frac = (m[3] ?? '').replace(/0+$/, '');
    return `${m[1]}T${m[2]}${frac ? '.' + frac : ''}`;
  }
  const frac = String(value.getUTCMilliseconds()).padStart(3, '0').replace(/0+$/, '');
  return `${value.getUTCFullYear()}-${p2(value.getUTCMonth() + 1)}-${p2(value.getUTCDate())}T${p2(value.getUTCHours())}:${p2(value.getUTCMinutes())}:${p2(value.getUTCSeconds())}${frac ? '.' + frac : ''}`;
}

/** Naive Date -> MySQL DATETIME(3) literal for parameter binding. */
export function toMySqlDateTime(d: Date): string {
  return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())}.${String(d.getUTCMilliseconds()).padStart(3, '0')}`;
}
