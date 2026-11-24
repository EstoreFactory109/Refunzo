/**
 * The text helpers the grids filter on, copied from `client/src/lib/format.ts` (same code, same results): the server's paged lists must match, character for character,
 * what the browser's grid has always matched against. Pinned by test/golden/grids.json, which the client's own grid logic generated.
 */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const p2 = (n: number) => String(n).padStart(2, '0');

interface Parts { y: number; mo: number; d: number; h: number; mi: number; s: number }
export function parseNaive(iso: string | null | undefined): Parts | null {
  if (!iso) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(iso);
  if (!m) return null;
  return { y: +m[1]!, mo: +m[2]!, d: +m[3]!, h: +(m[4] ?? 0), mi: +(m[5] ?? 0), s: +(m[6] ?? 0) };
}

/** DateTime.ToString("dd-MMM-yyyy") etc. Supported tokens: yyyy, MMM, dd, HH, hh, mm, tt. Anything unparsable gives ''. */
export function formatDate(iso: string | null | undefined, pattern = 'dd-MMM-yyyy'): string {
  const t = parseNaive(iso);
  if (!t) return '';
  return pattern
    .replace('yyyy', String(t.y))
    .replace('MMM', MONTHS[t.mo - 1]!)
    .replace('dd', p2(t.d))
    .replace('HH', p2(t.h))
    .replace('hh', p2(t.h % 12 === 0 ? 12 : t.h % 12))
    .replace('mm', p2(t.mi))
    .replace('tt', t.h < 12 ? 'AM' : 'PM');
}

/** Convert.ToString(x) for the values grids filter on. */
export const str = (v: unknown): string => (v === null || v === undefined ? '' : String(v));
export const containsCI = (haystack: string, needle: string): boolean => haystack.toLowerCase().includes(needle.toLowerCase());
