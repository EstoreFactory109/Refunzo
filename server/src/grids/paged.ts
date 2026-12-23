import type { RequestHandler } from 'express';
import { action, type ActionContext } from '../http/mvc.js';
import { toJson } from '../http/json.js';
import { pageOf, processRows } from './engine.js';
import { isPagedRequest, parseGridQuery, type GridQuery, type GridSpec } from './query.js';
import type { Dependency, GridCache } from '../cache/gridCache.js';

/** One page of a list: `total` is what the grid's "N records" shows (after pre-filters, search and column filters), `unfiltered` what is left after the pre-filters only. */
export interface PagedResult<T> { rows: T[]; total: number; unfiltered: number; page: number; pageSize: number }

/** The rows as the browser has always received them: dates as naive ISO text, numbers as JSON numbers - the values the grid's own logic works on. */
export function toWire<T>(rows: unknown): T[] {
  return JSON.parse(toJson(rows)) as T[];
}

/** The page of `rows` (already in the endpoint's natural order) for the query: pre-filter, search, column filters, sort, clamp the page, slice. */
export function pageRows<T>(rows: T[], spec: GridSpec<T>, q: GridQuery, prefilter?: (rows: T[], q: GridQuery) => T[]): PagedResult<T> {
  const base = prefilter ? prefilter(rows, q) : rows;
  const processed = processRows(spec.columns, base, { search: q.search, filters: q.filters, sort: q.sort }, q.locale);
  const { current } = pageOf(processed.length, q.page, q.pageSize);
  return { rows: processed.slice((current - 1) * q.pageSize, current * q.pageSize), total: processed.length, unfiltered: base.length, page: current, pageSize: q.pageSize };
}

export interface GridRoute<T> {
  spec: GridSpec<T>;
  /** the endpoint's rows exactly as it has always built them (any shape `toJson` can write) */
  load: (ctx: ActionContext) => Promise<unknown> | unknown;
  /** names of the page's pre-filter parameters (e.g. `token`) */
  extra?: readonly string[];
  prefilter?: (rows: T[], q: GridQuery) => T[];
  /** applied to the whole wire list before anything else, only for paged requests (the legacy answer stays untouched) */
  shape?: (rows: T[]) => T[];
  /** extra members of the paged answer, from the whole list, the shown page and the list after the pre-filters (e.g. Fee Protector's related rows and summary) */
  decorate?: (all: T[], shown: T[], base: T[]) => Record<string, unknown>;
  /** the 30-minute cache of the (shaped) list; omit for lists that must always be read live */
  cached?: { cache: GridCache | undefined; grid: string; deps: readonly Dependency[]; owner: (ctx: ActionContext) => string | Promise<string> };
  /**
   * The page straight from SQL (sqlPaged.ts) instead of `load()` + the in-memory engine: for lists too big to load whole (the back-office reconciliation lists).
   * `load()` still answers a request without `page` (the old bare array); `shape`, `decorate`, `prefilter` and `cached` do not apply to SQL pages.
   */
  sqlPage?: (ctx: ActionContext, q: GridQuery) => Promise<PagedResult<T>>;
}

/**
 * A list endpoint that can answer in two ways: with no `page` parameter exactly as before (the whole list as a bare array); with one, a single page plus the counts.
 * Both start from the same `load()`, so a page is a slice of the very list the old answer contained.
 */
export function gridAction<T>(route: GridRoute<T>): RequestHandler {
  return action(async (ctx) => {
    if (!isPagedRequest(ctx.req)) return route.load(ctx);
    const q = parseGridQuery(ctx.req, route.spec, route.extra ?? []);
    if (route.sqlPage) return route.sqlPage(ctx, q);
    const compute = async (): Promise<T[]> => {
      const rows = toWire<T>(await route.load(ctx));
      return route.shape ? route.shape(rows) : rows;
    };
    const c = route.cached;
    const all = c?.cache ? await c.cache.rows(c.grid, await c.owner(ctx), c.deps, compute) : await compute();
    const result = pageRows(all, route.spec, q, route.prefilter);
    return route.decorate ? { ...result, ...route.decorate(all, result.rows, route.prefilter ? route.prefilter(all, q) : all) } : result;
  });
}
