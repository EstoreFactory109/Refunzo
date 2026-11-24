/**
 * Ports of the .NET parsing calls the importers rely on. Culture is assumed en-US/invariant ('.' decimal, ',' thousands).
 * TODO(verify): confirm the production server culture; if it is not en-US/invariant these must change.
 */

const WS = /^[\t-\r ]+|[\t-\r ]+$/g; // .NET "white" = U+0009..U+000D and U+0020

export class FormatError extends Error {
  constructor(message = 'The input string was not in a correct format.') {
    super(message);
    this.name = 'FormatError';
  }
}

/** double.TryParse(s, out v) — NumberStyles.Float | AllowThousands. Failure -> 0 (callers use the default(double) value). */
export function tryParseDouble(s: string | null | undefined): number {
  const r = parseDoubleCore(s);
  return r === undefined ? 0 : r;
}

/** int.TryParse(s, out v) — NumberStyles.Integer (no thousands separators). Overflow or failure -> 0. */
export function tryParseInt(s: string | null | undefined): number {
  if (s == null) return 0;
  const t = s.replace(WS, '');
  if (!/^[+-]?\d+$/.test(t)) return 0;
  const n = Number(t);
  if (n < -2147483648 || n > 2147483647) return 0;
  return n;
}

/** Convert.ToDouble(string): null -> 0; otherwise double.Parse, throwing FormatError on failure (including ""). */
export function convertToDouble(s: string | null | undefined): number {
  if (s == null) return 0;
  const r = parseDoubleCore(s);
  if (r === undefined) throw new FormatError();
  return r;
}

function parseDoubleCore(s: string | null | undefined): number | undefined {
  if (s == null) return undefined;
  const t = s.replace(WS, '');
  if (t === '') return undefined;
  if (t === 'NaN') return NaN;
  if (t === 'Infinity' || t === '+Infinity') return Infinity;
  if (t === '-Infinity') return -Infinity;
  // sign? integer-part (digits with optional thousands commas) fraction? exponent?
  const m = /^([+-]?)(\d[\d,]*)?(\.\d*)?([eE][+-]?\d+)?$/.exec(t);
  if (!m) return undefined;
  const intPart = m[2] ?? '';
  const frac = m[3] ?? '';
  if (intPart === '' && frac.length <= 1) return undefined; // need at least one digit
  const cleaned = `${m[1] ?? ''}${intPart.replace(/,/g, '') || '0'}${frac === '.' ? '' : frac}${m[4] ?? ''}`;
  const n = Number(cleaned);
  return Number.isNaN(n) ? undefined : n;
}

/**
 * Naive wall-clock date: a JS Date whose UTC fields hold the wall-clock digits (no timezone semantics).
 * Mirrors DateTimeOffset.Parse(s).DateTime, which KEEPS the wall-clock digits and drops the offset (no conversion).
 * Supports the ISO-8601 forms Amazon reports use. Other formats throw (extend with real samples when found).
 */
export function dateTimeOffsetParseKeepWallClock(s: string): Date {
  const t = s.trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,7}))?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/.exec(t);
  if (!m) throw new FormatError(`The string '${s}' was not recognized as a valid DateTimeOffset.`);
  const ms = m[7] ? Math.floor(Number(`0.${m[7]}`) * 1000) : 0;
  const d = new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0), ms));
  if (d.getUTCFullYear() !== +m[1]! || d.getUTCMonth() !== +m[2]! - 1 || d.getUTCDate() !== +m[3]!) {
    throw new FormatError(`The string '${s}' was not recognized as a valid DateTimeOffset.`);
  }
  return d;
}
