/** Ports of the .NET string helpers the original code relies on. */
import { ArgumentOutOfRangeError } from './dotnetErrors.js';

/** char.IsWhiteSpace: Zs, Zl, Zp, U+0009-U+000D and U+0085. (JS \s also matches U+FEFF, which .NET does not treat as whitespace.) */
const WS_ONLY = /^[\p{Zs}\p{Zl}\p{Zp}\t\n\v\f\r\u0085]*$/u;

/** string.IsNullOrWhiteSpace */
export function isNullOrWhiteSpace(s: string | null | undefined): boolean {
  return s === null || s === undefined || WS_ONLY.test(s);
}

/** string.IsNullOrEmpty */
export function isNullOrEmpty(s: string | null | undefined): boolean {
  return s === null || s === undefined || s === '';
}

const collator = new Intl.Collator('en-US');
/**
 * Comparer<string>.Default / OrderBy(string): culture-sensitive comparison (CurrentCulture, assumed en-US). Intl.Collator('en-US') matches it for
 * ordinary text; punctuation / accent weighting can differ from Windows NLS in rare cases (TODO verify the production culture).
 */
export function compareCulture(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return -1; // null sorts first
  if (b === null) return 1;
  return collator.compare(a, b);
}

/** string.CompareOrdinal / == : UTF-16 code unit order. */
export function compareOrdinal(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Stable sort by a key with a comparison, like LINQ OrderBy. */
export function orderBy<T>(items: readonly T[], key: (t: T) => string | null, cmp = compareCulture): T[] {
  return [...items].sort((x, y) => cmp(key(x), key(y)));
}

const WS_CHARS = '\\p{Zs}\\p{Zl}\\p{Zp}\\t\\n\\v\\f\\r\\u0085';
const TRIM_RE = new RegExp(`^[${WS_CHARS}]+|[${WS_CHARS}]+$`, 'gu');

/** string.Trim(): strips char.IsWhiteSpace characters from both ends. */
export function dotnetTrim(s: string): string {
  return s.replace(TRIM_RE, '');
}

/** string.Remove(startIndex, count): throws like .NET when the range is outside the string. */
export function dotnetRemove(s: string, startIndex: number, count: number): string {
  if (startIndex < 0) throw new ArgumentOutOfRangeError("Non-negative number required. (Parameter 'startIndex')");
  if (count < 0) throw new ArgumentOutOfRangeError("Count cannot be less than zero. (Parameter 'count')");
  if (count > s.length - startIndex) throw new ArgumentOutOfRangeError("Index and count must refer to a location within the string. (Parameter 'count')");
  return s.slice(0, startIndex) + s.slice(startIndex + count);
}

/** string.Substring(start, length). */
export function dotnetSubstring(s: string, start: number, length?: number): string {
  const len = length ?? s.length - start;
  if (start < 0 || start > s.length) throw new ArgumentOutOfRangeError("startIndex cannot be larger than length of string. (Parameter 'startIndex')");
  if (len < 0 || start + len > s.length) throw new ArgumentOutOfRangeError("Index and length must refer to a location within the string. (Parameter 'length')");
  return s.substr(start, len);
}

/**
 * string.Split(separator, StringSplitOptions.RemoveEmptyEntries) (removeEmpty = true) or string.Split(separator) (false).
 * Whitespace-only entries are kept; only zero-length ones are dropped.
 */
export function splitString(s: string, separator: string, removeEmpty = false): string[] {
  const parts = s.split(separator);
  return removeEmpty ? parts.filter((p) => p !== '') : parts;
}

/** List<T>[index]: throws ArgumentOutOfRangeException outside 0..length-1 (a missing header gives IndexOf == -1). */
export function listAt<T>(list: readonly T[], index: number): T {
  if (index < 0 || index >= list.length) throw new ArgumentOutOfRangeError();
  return list[index] as T;
}

/** Path.GetExtension (Windows rules): from the last '.' that follows the last '/' or '\\'; '' when none or the '.' is last; null stays null. */
export function pathGetExtension(path: string | null): string | null {
  if (path === null) return null;
  for (let i = path.length - 1; i >= 0; i--) {
    const ch = path[i];
    if (ch === '.') return i !== path.length - 1 ? path.slice(i) : '';
    if (ch === '/' || ch === '\\') break;
  }
  return '';
}
