import { useCallback, useEffect, useRef, useState } from 'react';
import type { ServerGridQuery } from '../components/DataGrid';
import { ApiError } from '../api/client';
import { errorText } from './errors';

/** The answer of a paged list endpoint (`?page=` present). Endpoints may add members of their own (Fee Protector's `related`). */
export interface ServerPage<T> { rows: T[]; total: number; unfiltered: number; page: number; pageSize: number }

export type GridGet = <R>(path: string) => Promise<R | null>;

/** The query string of a grid request: the grid's own state (page, size, search, sort, per-column filters, the browser's locale) plus the page's fixed pre-filters. */
export function gridQueryString(q: ServerGridQuery, params: Record<string, string | undefined> = {}, locale: string | undefined = typeof navigator === 'undefined' ? undefined : navigator.language): string {
  const p = new URLSearchParams();
  p.set('page', String(q.page));
  p.set('pageSize', String(q.pageSize));
  if (q.search !== '') p.set('search', q.search);
  if (q.sort) { p.set('sort', q.sort.key); p.set('dir', q.sort.dir); }
  for (const [k, v] of Object.entries(q.filters)) if (v !== '') p.set(`f.${k}`, v);
  if (locale) p.set('locale', locale);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) p.set(k, v);
  return p.toString();
}

/**
 * Drives a server-paged `DataGrid`: it remembers what the grid last asked for (`onQuery`), fetches that page, and fetches again when the page's pre-filters (`params`) change
 * or `reload()` is called (after an edit). Answers of requests that were superseded are dropped, so a slow old answer can never overwrite a newer page. The rows stay on
 * screen while the next page is on its way (`loading` is true meanwhile), so the grid never blinks to empty.
 */
export const DEFAULT_QUERY: ServerGridQuery = { page: 1, pageSize: 10, search: '', filters: {}, sort: null };

export function useServerGrid<T, R extends ServerPage<T> = ServerPage<T>>({ path, get, params, enabled = true, what, initialQuery }: {
  path: string; get: GridGet; params?: Record<string, string | undefined>; enabled?: boolean; what: string;
  /** ask for this page before any grid has mounted (a list whose count is shown while its grid is not on screen, e.g. a tab badge) */
  initialQuery?: ServerGridQuery;
}) {
  const [query, setQuery] = useState<ServerGridQuery | null>(initialQuery ?? null);
  const [data, setData] = useState<R | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);
  const seq = useRef(0);
  /** `reload()` promises waiting for the request that is in flight to end */
  const waiters = useRef<((ok: boolean) => void)[]>([]);
  const settle = (ok: boolean) => { const w = waiters.current; waiters.current = []; for (const f of w) f(ok); };
  const paramsKey = JSON.stringify(params ?? {});

  useEffect(() => {
    if (!enabled || !query) return;
    const mine = ++seq.current;
    setLoading(true);
    get<R>(`${path}?${gridQueryString(query, params)}`)
      .then((r) => { if (mine === seq.current) { setData(r); setError(''); settle(true); } })
      .catch((e) => { if (mine === seq.current) { setError(errorText(e, what)); settle(false); } })
      .finally(() => { if (mine === seq.current) setLoading(false); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, query, paramsKey, tick, path]);

  // a grid that mounts with the state the hook already holds does not cause a second request
  const onQuery = useCallback((q: ServerGridQuery) => setQuery((cur) => (cur && JSON.stringify(cur) === JSON.stringify(q) ? cur : q)), []);
  /** ask for the current page again; resolves true when that request has delivered the page, false when it failed */
  const reload = useCallback((): Promise<boolean> => new Promise<boolean>((resolve) => { waiters.current.push(resolve); setTick((t) => t + 1); }), []);
  /** change the rows of the shown page in place (an optimistic edit), without asking the server */
  const patchRows = useCallback((fn: (rows: T[]) => T[]) => setData((d) => (d ? { ...d, rows: fn(d.rows) } : d)), []);
  return { rows: data?.rows ?? [], total: data?.total ?? 0, unfiltered: data?.unfiltered ?? 0, page: data?.page, data, loading, error, setError, onQuery, reload, patchRows, query };
}

export { ApiError };
