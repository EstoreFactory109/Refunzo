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

/** C# int arithmetic (unchecked 32-bit wrap). */
export const i32 = (n: number): number => n | 0;

/** Lifted nullable arithmetic: `a - b`, `a * b`, `a + b` on double?/int? yield null when either side is null. */
export const nSub = (a: number | null, b: number | null): number | null => (a === null || b === null ? null : a - b);
export const nMul = (a: number | null, b: number | null): number | null => (a === null || b === null ? null : a * b);
export const nAdd = (a: number | null, b: number | null): number | null => (a === null || b === null ? null : a + b);
