/**
 * Page-private helpers shared by the sign-in family of pages (Index, Home, ForgotPassword, ResetPassword, Redirect, Results, Confirmation, LogOut, Help).
 * Replaces the bits of Blazor / Blazorise those pages leaned on: PageTitle, NavigationManager.NavigateTo for absolute URLs, QueryHelpers.ParseQuery,
 * Convert.ToInt32, Uri.UnescapeDataString, ReadFromJsonAsync<Guid> and the Blazorise Validations / ValidationError machinery.
 */
import { useEffect } from 'react';
import type { NavigateFunction } from 'react-router-dom';
import type { ApiResponse } from '../api/client';

export const ZERO_GUID = '00000000-0000-0000-0000-000000000000';
/** The fixed Guid that means "App Store login in progress" (Guid.Parse("997E9C25-DBC7-4B2A-8117-7C3C80D579C0")). */
export const APP_STORE_GUID = '997e9c25-dbc7-4b2a-8117-7c3c80d579c0';
export const sameGuid = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** `<PageTitle>Refunzo - eStore Factory</PageTitle>` */
export function usePageTitle(): void {
  useEffect(() => { document.title = 'Refunzo - eStore Factory'; }, []);
}

/** NavigationManager.NavigateTo(absoluteUrl) / NavigateTo(url, forceLoad: true): a full page load. (Tests mock this module's export.) */
export function hardNavigate(url: string | null | undefined): void {
  if (url === null || url === undefined) throw new Error('Value cannot be null. (Parameter \'uri\')');
  window.location.assign(url);
}

/**
 * NavigationManager.NavigateTo(url) without forceLoad for an origin-relative url ("/x"): inside the base ("/app/") it is a client-side navigation,
 * anything else is a full page load.
 */
export function blazorNavigate(url: string, navigate: NavigateFunction): void {
  const m = /^\/app(?:\/(.*))?$/is.exec(url);
  if (m) navigate('/' + (m[1] ?? ''));
  else hardNavigate(url);
}

/** QueryHelpers.ParseQuery: names are case-insensitive, a name can repeat. */
export function parseQuery(search: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [k, v] of new URLSearchParams(search)) {
    const key = k.toLowerCase();
    const list = out.get(key);
    if (list) list.push(v); else out.set(key, [v]);
  }
  return out;
}

/** `parsedQuery.TryGetValue(name, out v); v.First()`: throws (InvalidOperationException) when the name is missing. */
export function queryFirst(q: Map<string, string[]>, name: string): string {
  const v = q.get(name.toLowerCase());
  if (!v || v.length === 0) throw new Error('Sequence contains no elements');
  return v[0]!;
}

/** `TryGetValue(name, out StringValues v)` then `string? = v`: null when missing, several values are joined with ",". */
export function queryString(q: Map<string, string[]>, name: string): string | null {
  const v = q.get(name.toLowerCase());
  return v ? v.join(',') : null;
}

/** Convert.ToInt32(string) = int.Parse(s, current culture): throws FormatException / OverflowException. Convert.ToInt32(null) is 0. */
export function convertToInt32(v: string | null): number {
  if (v === null) return 0;
  const t = v.trim();
  if (!/^[+-]?\d+$/.test(t)) throw new Error('The input string \'' + v + '\' was not in a correct format.');
  const n = Number(t);
  if (n > 2147483647 || n < -2147483648) throw new Error('Value was either too large or too small for an Int32.');
  return n;
}

/** Uri.UnescapeDataString: decodes %XX sequences, leaves malformed ones alone. */
export function unescapeDataString(s: string): string {
  return s.replace(/(?:%[0-9a-fA-F]{2})+/g, (m) => { try { return decodeURIComponent(m); } catch { return m; } });
}

/** `await response.Content.ReadFromJsonAsync<Guid>()`: a bare JSON string; anything else throws (JsonException). An empty body gives Guid.Empty. */
export function readGuid(r: ApiResponse): string {
  const v = r.json<unknown>();
  if (v === null) return ZERO_GUID;
  if (typeof v !== 'string' || !/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(v)) {
    throw new Error('The JSON value could not be converted to System.Guid.');
  }
  return v.toLowerCase();
}

/** A Blazor event handler whose exception is unhandled: it is logged, the rest of the handler does not run and the page carries on. */
export function safe<A extends unknown[]>(fn: (...args: A) => Promise<void>): (...args: A) => void {
  return (...args: A) => { fn(...args).catch((e: unknown) => console.error(e)); };
}

// ---- Blazorise validation stand-in -------------------------------------------------------------------------------------------------------------

export type VStatus = 'none' | 'success' | 'error';
export interface VResult { status: VStatus; error?: string }
export const V_NONE: VResult = { status: 'none' };
export const V_OK: VResult = { status: 'success' };
export const vError = (error: string): VResult => ({ status: 'error', error });

/** The `is-valid` / `is-invalid` classes Blazorise puts on a validated input. */
/** the validation state as the `status` of a SearchableSelect */
export const vStatus = (r: VResult | undefined): 'valid' | 'invalid' | undefined => (r?.status === 'success' ? 'valid' : r?.status === 'error' ? 'invalid' : undefined);

export const vClass = (r: VResult | undefined): string => (r?.status === 'success' ? ' is-valid' : r?.status === 'error' ? ' is-invalid' : '');

/** `<Feedback><ValidationError /></Feedback>` */
export function ValidationError({ result }: { result: VResult | undefined }) {
  return result?.status === 'error' ? <div className="invalid-feedback">{result.error}</div> : null;
}

export type Rule = [key: string, validate: () => VResult | Promise<VResult>];

/** Validations.ValidateAll(): runs every validator, stores each status, true when none is an Error (a validator that sets nothing counts as fine). */
export async function validateAll(rules: Rule[], store: (patch: Record<string, VResult>) => void): Promise<boolean> {
  const out: Record<string, VResult> = {};
  let valid = true;
  try {
    for (const [key, fn] of rules) {
      const r = await fn();
      out[key] = r;
      if (r.status === 'error') valid = false;
    }
  } finally {
    store(out);
  }
  return valid;
}

/** The e-mail regex used by Index and ForgotPassword (unanchored and lower-case only, as in the original). */
export const EMAIL_REGEX = new RegExp("[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?");

export const isNullOrWhiteSpace = (s: string | null | undefined): boolean => s === null || s === undefined || s.trim() === '';

/**
 * Follows a sign-in returnUrl inside the SPA (client-side, so the session state is kept). Only origin-relative paths are accepted ("/x", not "//host"
 * or "https://..."); the "/app" base is stripped. Returns false when the value is not usable (the caller then goes to its default page).
 */
export function followReturnUrl(url: string | null | undefined, navigate: NavigateFunction): boolean {
  if (isNullOrWhiteSpace(url) || !url!.startsWith('/') || url!.startsWith('//') || url!.startsWith('/\\')) return false;
  const m = /^\/app(?=\/|\?|#|$)(.*)$/is.exec(url!);
  const target = m ? (m[1] === '' ? '/' : m[1]!.startsWith('/') ? m[1]! : '/' + m[1]!) : url!;
  navigate(target);
  return true;
}

/** The first value of a query parameter (case-insensitive name), or null when it is missing. */
export function queryFirstOrNull(q: Map<string, string[]>, name: string): string | null {
  const v = q.get(name.toLowerCase());
  return v && v.length > 0 ? v[0]! : null;
}
