import { regionToCurrency } from '../common/countryCurrency.js';
import { dotnetTrim } from '../common/dotnetString.js';

/** Line separator used when WRITING text (CSV download). */
export const NEW_LINE = '\r\n';

/** Report lines, empty lines dropped. Fix #49: CRLF and LF both work (the original split on CRLF only, so an LF report was read as one line). */
export const splitLines = (data: string): string[] => data.split(/\r?\n/).filter((l) => l !== '');

/** The token's marketplace currency (fix #1: was CountryToCurrency[Region.Substring(0, 2)]). An unknown region throws. */
export function tokenCurrency(region: string): string {
  return regionToCurrency(region);
}

/** A quoted ledger cell without its surrounding whitespace and quotes (fix #48: the original removed the wrong character or threw for padded cells). */
export function stripQuoted(raw: string): string {
  const t = dotnetTrim(raw);
  return t.length >= 2 && t.startsWith('"') && t.endsWith('"') ? t.slice(1, -1) : t;
}

// ---- batched lookups for the report imports
// An import used to look its existing row up once per report line (one query per line, each reading every row of the person, or of the table).
// It now loads the rows of a batch of ASINs with one query and looks them up in memory. Same answers: every import writes only after its loop, so
// each per-line lookup saw the database as it was at the start of the call; the FIRST matching row (table order) wins, as `get(...)[0]` did.

/** ASINs per batch: bounds memory (only these ASINs' rows are loaded) and keeps queries few. */
export const ASIN_BATCH = 500;

/** `items` in slices of `size` (the last one shorter). */
export function* inBatches<T>(items: readonly T[], size = ASIN_BATCH): Generator<T[]> {
  for (let i = 0; i < items.length; i += size) yield items.slice(i, i + size);
}

/**
 * A lookup key from string fields, compared exactly (ordinal, case-sensitive) like the C# predicates. A row with a missing (null) field never matched
 * a report line (null !== string), so it gets no key.
 */
export const keyOf = (...parts: (string | null | undefined)[]): string | null =>
  (parts.every((p) => typeof p === 'string') ? parts.join('\u0000') : null);

/** The first row per key, in the order given (rows without a key are left out). */
export function firstBy<T>(rows: Iterable<T>, key: (r: T) => string | null, into = new Map<string, T>()): Map<string, T> {
  for (const r of rows) {
    const k = key(r);
    if (k !== null && !into.has(k)) into.set(k, r);
  }
  return into;
}

/** C# int arithmetic (unchecked 32-bit wrap). */
export const i32 = (n: number): number => n | 0;

/** Lifted nullable arithmetic: `a - b`, `a * b`, `a + b` on double?/int? yield null when either side is null. */
export const nSub = (a: number | null, b: number | null): number | null => (a === null || b === null ? null : a - b);
export const nMul = (a: number | null, b: number | null): number | null => (a === null || b === null ? null : a * b);
export const nAdd = (a: number | null, b: number | null): number | null => (a === null || b === null ? null : a + b);
