import { createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { cellText as engineCellText, pageOf, processRows } from '../lib/gridEngine';
import { useUiVariant } from '../ui/variant';
import { EmptyState } from '../ui/EmptyState';
import { Skeleton } from '../ui/Skeleton';
import { Drawer, Table } from 'antd';
import type { ColumnType, ColumnsType } from 'antd/es/table';

/** a table row of the modern grid: a data row, or a placeholder row while the first answer is loading */
interface Row<T> { key: string; row?: T; skel?: boolean; i: number }

/** tbody of the antd table, marked busy while placeholder rows show (a stable component: a new one per render would remount every row) */
const BusyContext = createContext(false);
function BusyBody(props: React.HTMLAttributes<HTMLTableSectionElement>) {
  const busy = useContext(BusyContext);
  return <tbody {...props} aria-busy={busy || undefined} />;
}
const GRID_COMPONENTS = { body: { wrapper: BusyBody } };

/**
 * Stand-in for Blazorise DataGrid as the pages used it: per-column "contains" filters (case-insensitive on the displayed text), single-column
 * sorting, page sizes {5, 10, 25, 100, 500} with a pager. Filtering, sorting and paging run client-side over `data`, like the pages' OnReadData did.
 * The filter texts, the sort and the page size live in the grid, so they stay applied when the page hands it new `data` (a reload, a merchant
 * change): pages pre-filter `data` (e.g. by merchant) and the column filters compose on top of that. Give the grid a new `key` to reset it.
 */
export interface Column<T> {
  key: string;
  caption: string;
  /** e.g. "10%" */
  width?: string;
  /** default true */
  sortable?: boolean;
  /** default true */
  filterable?: boolean;
  /** sort key and (unless `text` is given) filter text */
  value?: (row: T) => string | number | boolean | null | undefined;
  /** text the filter matches against, case-insensitively: the text the cell DISPLAYS (e.g. the formatted date) */
  filterText?: (row: T) => string;
  /** @deprecated older name of `filterText` */
  text?: (row: T) => string;
  render?: (row: T) => ReactNode;
  cellClass?: string;
  headerClass?: string;
  /** modern look only: take part in the search box (default true, except the "Action" column) */
  searchable?: boolean;
  /** modern look only: keep this column pinned to the right edge while the table scrolls sideways (the Action column) */
  stickyRight?: boolean;
  /** modern look only: keep this column pinned to the left edge while the table scrolls sideways (the first column; only one column should use it) */
  stickyLeft?: boolean;
  /** modern look only: a heading over several neighbouring columns ("Amazon" over its Longest / Median / ... columns); columns without a group span both heading rows */
  group?: string;
}

export interface DataGridProps<T> {
  columns: Column<T>[];
  data: T[];
  rowKey: (row: T) => string;
  pageSizes?: number[];
  defaultPageSize?: number;
  rowClass?: (row: T) => string | undefined;
  rowStyle?: (row: T) => React.CSSProperties | undefined;
  /** inline row style set with `!important` priority (what Blazorise RowStyling did), e.g. {'background-color': 'red'} */
  rowImportantStyle?: (row: T) => Record<string, string> | undefined;
  /** modern look: the row highlight as a tone (tint + coloured edge); wins over `rowImportantStyle` */
  rowTone?: (row: T) => 'red' | 'yellow' | 'green' | 'black' | undefined;
  onRowClick?: (row: T) => void;
  emptyText?: string;
  /** default true; false hides the page-size select (Blazorise ShowPageSizes=false) */
  showPageSizes?: boolean;
  /** modern look: the page's own filters (seller account, client, merchant…), shown in the card's top row after search and Filters, as on Bid-Bison's list pages */
  toolbar?: ReactNode;
  /** modern look: while true and there are no rows yet, placeholder rows (and a placeholder count / footer) replace "No records"; rows already shown stay while a refresh runs */
  loading?: boolean;
  /**
   * Server mode (modern look): the page lists only the rows of the CURRENT page in `data`; the server does the searching, filtering, sorting and paging. The grid still owns the
   * search box, the filter boxes, the sort and the pager and tells the page what to ask for through `onQuery` (immediately for sort / page / page size, after a short pause for typing).
   * `total` is the grid's record count (what is left after search and filters), `page` the page the server really answered (it clamps).
   */
  server?: { total: number; page?: number; onQuery: (query: ServerGridQuery) => void };
}

export interface ServerGridQuery { page: number; pageSize: number; search: string; filters: Record<string, string>; sort: { key: string; dir: 'asc' | 'desc' } | null }

type Dir = 'asc' | 'desc';

/** Row highlight (the grids' "colour" select) as a tone for the modern look: the inline !important colours of the classic rows become a tint + a coloured edge. */
function toneOf(style: Record<string, string> | undefined): 'red' | 'yellow' | 'green' | 'black' | undefined {
  const c = style?.['background-color'];
  return c === 'orange' ? 'yellow' : c === 'red' || c === 'yellow' || c === 'green' || c === 'black' ? c : undefined;
}

/** Page numbers around the current page: 1 … 4 5 [6] 7 8 … 20 (null = gap). */
export function pageWindow(current: number, total: number): (number | null)[] {
  const out: (number | null)[] = [];
  const near = (n: number) => n === 1 || n === total || Math.abs(n - current) <= 1;
  for (let n = 1; n <= total; n++) {
    if (near(n)) out.push(n);
    else if (out[out.length - 1] !== null) out.push(null);
  }
  return out;
}

function Row({ className, style, importantStyle, onClick, children }: {
  className?: string; style?: React.CSSProperties; importantStyle?: Record<string, string>; onClick?: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLTableRowElement>(null);
  const key = importantStyle ? JSON.stringify(importantStyle) : '';
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !importantStyle) return;
    for (const [k, v] of Object.entries(importantStyle)) el.style.setProperty(k, v, 'important');
    return () => { for (const k of Object.keys(importantStyle)) el.style.removeProperty(k); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return <tr ref={ref} className={className} style={style} onClick={onClick}>{children}</tr>;
}

export function DataGrid<T>({ columns, data, rowKey, pageSizes = [5, 10, 25, 100, 500], defaultPageSize = 5, rowClass, rowStyle, rowImportantStyle, rowTone, onRowClick, emptyText = 'No records to display', showPageSizes = true, loading = false, server, toolbar }: DataGridProps<T>) {
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [sort, setSort] = useState<{ key: string; dir: Dir } | null>(null);
  const [page, setPage] = useState(1);
  const modern = useUiVariant() === 'modern';
  const [pageSize, setPageSize] = useState(modern && pageSizes.includes(10) ? Math.max(defaultPageSize, 10) : defaultPageSize); // the modern grid starts at 10 rows (the Blazor pages at 5) unless the page offers no 10
  const [search, setSearch] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersTitleId = useId();

  const cellText = (c: Column<T>, r: T) => engineCellText(c, r);
  const serverMode = !!server;
  const processed = useMemo(
    () => (serverMode ? data : processRows(columns, data, { search: modern ? search : '', filters, sort })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, columns, filters, sort, search, modern, serverMode],
  );
  const total = serverMode ? server!.total : processed.length;

  const { totalPages, current, from, to } = pageOf(total, serverMode && server!.page !== undefined ? server!.page : page, pageSize);
  const visible = serverMode ? data : processed.slice((current - 1) * pageSize, current * pageSize);

  // server mode: ask for what the grid state now says. Typing waits a moment; everything else asks at once.
  const onQueryRef = useRef(server?.onQuery);
  onQueryRef.current = server?.onQuery;
  const last = useRef<{ search: string; filters: string; sort: string; page: number; pageSize: number } | null>(null);
  const serverPage = server?.page;
  useEffect(() => {
    // the server answered with another page than asked (it clamps a page past the end): follow it, without asking again
    if (serverMode && serverPage !== undefined && serverPage !== page) {
      if (last.current) last.current.page = serverPage;
      setPage(serverPage);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverPage]);
  useEffect(() => {
    if (!serverMode) return undefined;
    const now = { search, filters: JSON.stringify(filters), sort: JSON.stringify(sort), page, pageSize };
    const prev = last.current; // what was last ASKED for (set when the question is sent, so a cancelled timer - StrictMode runs effects twice - leaves nothing behind)
    if (prev && prev.search === now.search && prev.filters === now.filters && prev.sort === now.sort && prev.page === now.page && prev.pageSize === now.pageSize) return undefined;
    const typing = !!prev && prev.sort === now.sort && prev.page === now.page && prev.pageSize === now.pageSize && (prev.search !== now.search || prev.filters !== now.filters);
    const t = setTimeout(() => { last.current = now; onQueryRef.current?.({ page, pageSize, search, filters, sort }); }, typing ? 300 : 0);
    return () => clearTimeout(t);
  }, [serverMode, search, filters, sort, page, pageSize]);

  const toneClass = (r: T) => { const t = rowTone?.(r) ?? toneOf(rowImportantStyle?.(r)); return t ? `tone-${t}` : ''; };
  const toggleSort = (key: string) => setSort((s) => (s?.key !== key ? { key, dir: 'asc' } : s.dir === 'asc' ? { key, dir: 'desc' } : null));

  if (modern) {
    const activeFilters = Object.values(filters).filter((v) => v.trim() !== '').length;
    const placeholder = loading && data.length === 0; // nothing to show yet: placeholder rows instead of "No records"
    const narrowed = search.trim() !== '' || activeFilters > 0;
    const stick = (c: Column<T>) => (c.stickyRight ? 'is-sticky-r' : c.stickyLeft ? 'is-sticky-l' : '');
    /** one antd column: the caption with our own sort control (the sort lives in the grid, also in server mode), pinned left / right like Bid-Bison's checkbox / action columns */
    const antCol = (c: Column<T>): ColumnType<Row<T>> => {
      const sortable = c.sortable !== false;
      const dir = sort?.key === c.key ? sort.dir : null;
      return {
        key: c.key,
        className: [c.cellClass, stick(c)].filter(Boolean).join(' ') || undefined,
        title: (
          <span className={`${sortable ? 'ui-sort' : ''}${dir ? ' is-sorted' : ''}`} onClick={sortable ? () => toggleSort(c.key) : undefined}>
            {c.caption}
            {sortable && <i className={`fa ${dir === 'asc' ? 'fa-arrow-up' : dir === 'desc' ? 'fa-arrow-down' : 'fa-sort'}`} aria-hidden="true" />}
          </span>
        ),
        onHeaderCell: () => ({ className: [c.headerClass, stick(c)].filter(Boolean).join(' ') || undefined, 'aria-sort': dir === 'asc' ? 'ascending' : dir === 'desc' ? 'descending' : undefined } as React.HTMLAttributes<HTMLElement>),
        render: (_: unknown, w: Row<T>) => (w.skel
          ? (c.stickyRight ? <Skeleton width="18px" /> : <Skeleton width={`${50 + ((w.i * 7 + columns.indexOf(c) * 13) % 45)}%`} />)
          : c.render ? c.render(w.row!) : cellText(c, w.row!)),
      };
    };
    // grouped headings ("Amazon dimensions" over Longest / Median / ...): a run of neighbouring columns of one group becomes one antd parent column
    const antColumns: ColumnsType<Row<T>> = [];
    for (let i = 0; i < columns.length; i++) {
      const c = columns[i]!;
      if (!c.group) { antColumns.push(antCol(c)); continue; }
      const run: Column<T>[] = [];
      while (columns[i]?.group === c.group) run.push(columns[i++]!);
      i--;
      antColumns.push({ key: `g-${c.key}`, title: c.group, className: 'ui-group-head', children: run.map(antCol) });
    }
    const rows: Row<T>[] = placeholder
      ? Array.from({ length: Math.min(pageSize, 8) }, (_, i) => ({ key: `skel${i}`, skel: true, i }))
      : visible.map((r, i) => ({ key: rowKey(r), row: r, i }));
    return (
      <div className="ui-grid rf-grid card">
        <div className="ui-grid-bar card-header border-0">
          <div className="ui-search">
            <i className="ki-outline ki-magnifier" aria-hidden="true" />
            <input type="search" className="form-control form-control-solid" aria-label="Search" placeholder="Search…" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
          </div>
          <button type="button" className="btn btn-primary btn-sm ui-filter-btn" aria-pressed={filtersOpen} onClick={() => setFiltersOpen((o) => !o)}>
            <i className="ki-outline ki-filter fs-2" aria-hidden="true" /> Filters{activeFilters > 0 && <span className="ui-badge-count ms-2" aria-label={`${activeFilters} active filters`}>{activeFilters}</span>}
          </button>
          {toolbar && <div className="ui-grid-tools">{toolbar}</div>}
          {narrowed && (
            <button type="button" className="btn btn-link btn-sm" onClick={() => { setSearch(''); setFilters({}); setPage(1); }}>Clear</button>
          )}
          <span className="ui-grid-spacer" />
          {placeholder ? <Skeleton width="80px" /> : <span className="ui-grid-count" aria-live="polite">{total} {total === 1 ? 'record' : 'records'}</span>}
        </div>
        <div className="separator separator-dashed" />
        <div className="ui-grid-scroll">
          <BusyContext.Provider value={placeholder}>
          <Table<Row<T>>
            className="esf-table ui-table"
            columns={antColumns}
            dataSource={rows}
            rowKey="key"
            pagination={false}
            components={GRID_COMPONENTS}
            locale={{ emptyText: <EmptyState title={emptyText} hint={narrowed ? 'Nothing matches the search or filters. Try clearing them.' : undefined} /> }}
            rowClassName={(w) => (w.skel ? 'ui-skel-row' : ['ui-row-in', toneClass(w.row!), rowClass?.(w.row!) ?? ''].filter(Boolean).join(' '))}
            onRow={(w) => (w.skel
              ? ({ 'aria-hidden': true } as React.HTMLAttributes<HTMLElement>)
              : { style: { ...rowStyle?.(w.row!), animationDelay: `${Math.min(w.i, 14) * 18}ms` }, onClick: onRowClick ? () => onRowClick(w.row!) : undefined })}
          />
          </BusyContext.Provider>
        </div>
        <Drawer
          title={<span id={filtersTitleId}>Filters</span>} aria-labelledby={filtersTitleId} placement="right" width="min(520px, 100vw)" open={filtersOpen} onClose={() => setFiltersOpen(false)} mask={false} zIndex={1100}
          footer={<div className="d-flex justify-content-end gap-2"><button type="button" className="btn btn-light" onClick={() => { setFilters({}); setPage(1); }}>Clear All Filters</button><button type="button" className="btn btn-primary" onClick={() => setFiltersOpen(false)}>Done</button></div>}
        >
          {columns.filter((c) => c.filterable !== false).map((c) => (
            <div key={c.key} className="mb-5">
              <label className="form-label fw-semibold" htmlFor={`rf-f-${c.key}`}>{`${c.group ? `${c.group} · ` : ''}${c.caption} contains`}</label>
              <input id={`rf-f-${c.key}`} className="form-control form-control-solid rf-filter" aria-label={`Filter ${c.caption}`} placeholder="Contains…" value={filters[c.key] ?? ''}
                onChange={(e) => { const v = e.target.value; setFilters((f) => ({ ...f, [c.key]: v })); setPage(1); }} />
            </div>
          ))}
        </Drawer>
        <div className="ui-grid-foot d-flex flex-stack flex-wrap gap-3">
          <div className="d-flex align-items-center gap-3">
            {showPageSizes && (
              <select className="form-select form-select-sm ui-page-size" aria-label="Page size" value={pageSize} onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }}>
                {pageSizes.map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            )}
            {placeholder ? <Skeleton width="160px" /> : <span className="fs-6 fw-bold text-gray-700">Showing Rows {from} to {to} of {total}</span>}
          </div>
          <nav className="ui-pager" aria-label="Pages">
            <button type="button" aria-label="First page" disabled={current === 1} onClick={() => setPage(1)}><i className="fa fa-angle-double-left" aria-hidden="true" /></button>
            <button type="button" aria-label="Previous page" disabled={current === 1} onClick={() => setPage(current - 1)}><i className="fa fa-angle-left" aria-hidden="true" /></button>
            {pageWindow(current, totalPages).map((n, i) => (n === null
              ? <span key={`gap${i}`} style={{ padding: '0 4px' }}>…</span>
              : <button type="button" key={n} aria-label={`Page ${n}`} aria-current={n === current ? 'page' : undefined} className={n === current ? 'is-current' : undefined} onClick={() => setPage(n)}>{n}</button>))}
            <button type="button" aria-label="Next page" disabled={current === totalPages} onClick={() => setPage(current + 1)}><i className="fa fa-angle-right" aria-hidden="true" /></button>
            <button type="button" aria-label="Last page" disabled={current === totalPages} onClick={() => setPage(totalPages)}><i className="fa fa-angle-double-right" aria-hidden="true" /></button>
          </nav>
        </div>
      </div>
    );
  }

  return (
    <>
    {toolbar && <div className="ui-card ui-toolbar">{toolbar}</div>}
    <div className="rf-grid table-responsive">
      <table className="table table-striped table-hover table-sm">
        <thead>
          <tr>
            {columns.map((c) => {
              const sortable = c.sortable !== false;
              const dir = sort?.key === c.key ? sort.dir : null;
              return (
                <th key={c.key} style={{ width: c.width }} className={c.headerClass}>
                  <span className={sortable ? 'rf-sort' : undefined} onClick={sortable ? () => toggleSort(c.key) : undefined}>
                    {c.caption}
                    {sortable && <i className={`fa ms-1 ${dir === 'asc' ? 'fa-arrow-up' : dir === 'desc' ? 'fa-arrow-down' : 'fa-sort'}`} aria-hidden="true" />}
                  </span>
                </th>
              );
            })}
          </tr>
          <tr>
            {columns.map((c) => (
              <th key={c.key}>
                {c.filterable !== false && (
                  <input className="form-control form-control-sm rf-filter" aria-label={`Filter ${c.caption}`} value={filters[c.key] ?? ''}
                    onChange={(e) => { const v = e.target.value; setFilters((f) => ({ ...f, [c.key]: v })); setPage(1); }} />
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {visible.length === 0 && <tr><td colSpan={columns.length} className="text-center">{emptyText}</td></tr>}
          {visible.map((r) => (
            <Row key={rowKey(r)} className={rowClass?.(r)} style={rowStyle?.(r)} importantStyle={rowImportantStyle?.(r)} onClick={onRowClick ? () => onRowClick(r) : undefined}>
              {columns.map((c) => (
                <td key={c.key} className={c.cellClass}>{c.render ? c.render(r) : cellText(c, r)}</td>
              ))}
            </Row>
          ))}
        </tbody>
      </table>
      <div className="rf-grid-pager">
        <span>{from} - {to} of {total}</span>
        <ul className="pagination mb-0">
          <li className={`page-item${current === 1 ? ' disabled' : ''}`}><button className="page-link" aria-label="First page" onClick={() => setPage(1)}>«</button></li>
          <li className={`page-item${current === 1 ? ' disabled' : ''}`}><button className="page-link" aria-label="Previous page" onClick={() => setPage(current - 1)}>‹</button></li>
          <li className="page-item active"><span className="page-link">{current}</span></li>
          <li className={`page-item${current === totalPages ? ' disabled' : ''}`}><button className="page-link" aria-label="Next page" onClick={() => setPage(current + 1)}>›</button></li>
          <li className={`page-item${current === totalPages ? ' disabled' : ''}`}><button className="page-link" aria-label="Last page" onClick={() => setPage(totalPages)}>»</button></li>
        </ul>
        {showPageSizes && <label className="mb-0">Page size{' '}
          <select className="form-select form-select-sm w-auto" value={pageSize} onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }}>
            {pageSizes.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>}
      </div>
    </div>
    </>
  );
}
