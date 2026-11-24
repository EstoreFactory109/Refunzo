/**
 * A stand-in for a paged list endpoint in page tests: it answers `?page=...` requests with the CLIENT's own grid logic (src/lib/gridEngine.ts + the grid's column
 * definitions), which is exactly what the real server is held to by the golden file and the real-data parity check. Without `page` it answers the whole list, like the real one.
 */
import { pageOf, processRows, type EngineColumn } from '../lib/gridEngine';

export interface MockOptions<T> {
  /** pre-filters of the page, by the parameters they arrive in (`token`, ...) */
  prefilter?: (rows: T[], params: URLSearchParams) => T[];
  /** extra members of the answer */
  decorate?: (all: T[], shown: T[], base: T[]) => Record<string, unknown>;
  /** applied to the whole list first (Fee Protector's money-lost recompute) */
  shape?: (rows: T[]) => T[];
}

export function pagedBody<T>(url: string, rows: T[], columns: EngineColumn<T>[], opts: MockOptions<T> = {}): unknown {
  const qs = url.includes('?') ? url.slice(url.indexOf('?') + 1) : '';
  const p = new URLSearchParams(qs);
  if (!p.has('page')) return rows;
  const all = opts.shape ? opts.shape(rows) : rows;
  const base = opts.prefilter ? opts.prefilter(all, p) : all;
  const filters: Record<string, string> = {};
  for (const [k, v] of p) if (k.startsWith('f.')) filters[k.slice(2)] = v;
  const sort = p.get('sort') ? { key: p.get('sort')!, dir: (p.get('dir') ?? 'asc') as 'asc' | 'desc' } : null;
  const processed = processRows(columns, base, { search: p.get('search') ?? '', filters, sort }, p.get('locale') ?? undefined);
  const pageSize = Number(p.get('pageSize') ?? 10);
  const { current } = pageOf(processed.length, Number(p.get('page')), pageSize);
  const shown = processed.slice((current - 1) * pageSize, current * pageSize);
  return { rows: shown, total: processed.length, unfiltered: base.length, page: current, pageSize, ...(opts.decorate ? opts.decorate(all, shown, base) : {}) };
}

/** `?token=` pre-filter: every row, or the rows of one seller account (case-insensitive guid match). */
export const tokenFilter = <T extends { personTokenId: string }>(rows: T[], p: URLSearchParams): T[] => {
  const t = p.get('token');
  return t === null || t === '00000000-0000-0000-0000-000000000000' ? rows : rows.filter((r) => r.personTokenId.toLowerCase() === t.toLowerCase());
};
