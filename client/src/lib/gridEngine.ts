/**
 * The pure part of the data grid: what the search box, the per-column filters and the sort do to the rows, and how the pager clamps the page.
 * `components/DataGrid.tsx` runs it in the browser; `server/src/grids/engine.ts` is a line-for-line port that runs it on the server for the paged list endpoints,
 * and the golden fixtures (`test/golden/grids.json`, replayed by the server tests) pin the two to the same answers. Change one, change both.
 */
import { containsCI, str } from './format';

/** The part of a grid column the engine needs (the grid's `Column<T>` has more: widths, renderers ...). */
export interface EngineColumn<T> {
  key: string;
  caption: string;
  /** default true */
  filterable?: boolean;
  /** default true */
  sortable?: boolean;
  /** sort key and (unless `filterText` / `text` is given) filter text */
  value?: (row: T) => string | number | boolean | null | undefined;
  filterText?: (row: T) => string;
  /** @deprecated older name of `filterText` */
  text?: (row: T) => string;
  /** take part in the search box (default true, except the "Action" column) */
  searchable?: boolean;
}

export type SortDir = 'asc' | 'desc';
export interface SortState { key: string; dir: SortDir }
export interface GridState { search: string; filters: Record<string, string>; sort: SortState | null }

export function filterTextOf<T>(c: EngineColumn<T>, r: T): string {
  const f = c.filterText ?? c.text;
  return f ? f(r) : str(c.value ? c.value(r) : (r as Record<string, unknown>)[c.key]);
}
export const cellText = <T>(c: EngineColumn<T>, r: T): string => str(c.value ? c.value(r) : (r as Record<string, unknown>)[c.key]);

/** Search box first (trimmed, any searchable column), then every non-blank column filter (the needle is NOT trimmed), then the single-column sort (stable). */
export function processRows<T>(columns: EngineColumn<T>[], data: T[], { search, filters, sort }: GridState, locale?: string): T[] {
  let rows = data;
  const q = search.trim();
  if (q !== '') {
    const cols = columns.filter((c) => c.searchable ?? (c.filterable !== false && c.caption !== 'Action'));
    rows = rows.filter((r) => cols.some((c) => containsCI(filterTextOf(c, r), q)));
  }
  for (const c of columns) {
    const f = filters[c.key];
    if (f && f.trim() !== '') rows = rows.filter((r) => containsCI(filterTextOf(c, r), f));
  }
  if (sort) {
    const c = columns.find((x) => x.key === sort.key);
    if (c) {
      const val = (r: T) => (c.value ? c.value(r) : (r as Record<string, unknown>)[c.key]) as string | number | null | undefined;
      const sign = sort.dir === 'asc' ? 1 : -1;
      rows = [...rows].sort((a, b) => {
        const x = val(a), y = val(b);
        if (x === y) return 0;
        if (x === null || x === undefined) return -sign;
        if (y === null || y === undefined) return sign;
        return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), locale)) * sign;
      });
    }
  }
  return rows;
}

/** The pager: the page is clamped into 1..totalPages; `from` / `to` are the footer's "from-to of total" (0-0 when empty). */
export function pageOf(total: number, page: number, pageSize: number): { totalPages: number; current: number; from: number; to: number } {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(page, totalPages);
  return { totalPages, current, from: total === 0 ? 0 : (current - 1) * pageSize + 1, to: Math.min(current * pageSize, total) };
}
