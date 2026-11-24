import type { Request } from 'express';
import { HttpError } from '../http/httpError.js';
import type { EngineColumn, SortState } from './engine.js';

/** The page sizes the grid offers (client DataGrid `pageSizes`). */
export const PAGE_SIZES = [5, 10, 25, 100, 500] as const;
const MAX_TEXT = 200;

/** What a list endpoint knows how to filter and sort on: the grid's columns, keyed exactly like the client's column keys. */
export interface GridSpec<T> { name: string; columns: EngineColumn<T>[] }

export interface GridQuery {
  page: number;
  pageSize: number;
  search: string;
  filters: Record<string, string>;
  sort: SortState | null;
  /** the browser's language, so strings sort the way its own `localeCompare` sorts them */
  locale: string | undefined;
  /** the pre-filters of the page (seller / client / merchant ...), by name, as sent */
  extra: Record<string, string>;
}

/** A list request is a paged request when it carries `page`; without it the endpoint answers exactly as it always did (the whole list as a bare array). */
export const isPagedRequest = (req: Request): boolean => req.query['page'] !== undefined;

function one(req: Request, name: string): string | undefined {
  const v = req.query[name];
  if (v === undefined) return undefined;
  if (Array.isArray(v) || typeof v !== 'string') throw bad(name, `${name} must be given once.`);
  return v;
}
function bad(field: string, message: string): HttpError {
  return new HttpError(400, 'One or more validation errors occurred.', { [field]: [message] });
}

export function parseGridQuery<T>(req: Request, spec: GridSpec<T>, extraNames: readonly string[] = []): GridQuery {
  const pageText = one(req, 'page') ?? '1';
  if (!/^\d{1,9}$/.test(pageText) || Number(pageText) < 1) throw bad('page', 'page must be a whole number of 1 or more.');
  const sizeText = one(req, 'pageSize') ?? '10';
  const pageSize = Number(sizeText);
  if (!(PAGE_SIZES as readonly number[]).includes(pageSize)) throw bad('pageSize', `pageSize must be one of ${PAGE_SIZES.join(', ')}.`);

  const search = one(req, 'search') ?? '';
  if (search.length > MAX_TEXT) throw bad('search', 'search is too long.');

  let sort: SortState | null = null;
  const sortKey = one(req, 'sort');
  if (sortKey !== undefined && sortKey !== '') {
    const col = spec.columns.find((c) => c.key === sortKey);
    if (!col || col.sortable === false) throw bad('sort', `Unknown sort column "${sortKey}".`);
    const dir = one(req, 'dir') ?? 'asc';
    if (dir !== 'asc' && dir !== 'desc') throw bad('dir', 'dir must be asc or desc.');
    sort = { key: sortKey, dir };
  }

  const filters: Record<string, string> = {};
  for (const [name, raw] of Object.entries(req.query)) {
    if (!name.startsWith('f.')) continue;
    const key = name.slice(2);
    const col = spec.columns.find((c) => c.key === key);
    if (!col || col.filterable === false) throw bad(name, `Unknown filter column "${key}".`);
    if (Array.isArray(raw) || typeof raw !== 'string') throw bad(name, `${name} must be given once.`);
    if (raw.length > MAX_TEXT) throw bad(name, `${name} is too long.`);
    filters[key] = raw;
  }

  let locale: string | undefined;
  const loc = one(req, 'locale');
  if (loc) {
    try { locale = Intl.getCanonicalLocales(loc)[0]; } catch { locale = undefined; }
  }

  const extra: Record<string, string> = {};
  for (const n of extraNames) {
    const v = one(req, n);
    if (v !== undefined) extra[n] = v;
  }
  return { page: Number(pageText), pageSize, search, filters, sort, locale, extra };
}
