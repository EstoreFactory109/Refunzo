/**
 * The admin back office talks to /admin/api with its own cookie session (cookie `.Refunds.Admin.Session`, path /admin). Same shapes as the customer
 * `src/api/client.ts` (ApiError, ApiResponse are shared); only the base address and the "session is gone" event differ, so the two apps never react to each other.
 *   get<T>()    = GetFromJsonAsync<T>: throws ApiError on a non-2xx answer, resolves null for an empty / 204 body
 *   send()      = never throws on a status code, gives back { ok, status, text, json() }
 *   post<T>()   = PostAsJsonAsync + ReadFromJsonAsync<T>: throws on a non-2xx answer
 */
import { ApiError, type ApiResponse } from '../api/client';
import { RequestFailed } from '../lib/apiErrors';

export const ADMIN_API_BASE = '/admin/api';
export const ADMIN_UNAUTHORIZED_EVENT = 'refunds:admin-unauthorized';

export const adminApiUrl = (path: string): string => `${ADMIN_API_BASE}/${path.replace(/^\/+/, '')}`;

type Method = 'GET' | 'POST' | 'DELETE';

export async function send(method: Method, path: string, body?: unknown, fetchImpl: typeof fetch = fetch): Promise<ApiResponse> {
  const res = await fetchImpl(adminApiUrl(path), {
    method,
    credentials: 'same-origin',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  // the server answers 401 when the admin cookie session is gone: tell the app (the provider resets, gated pages go to the sign-in page)
  if (res.status === 401 && typeof window !== 'undefined') window.dispatchEvent(new Event(ADMIN_UNAUTHORIZED_EVENT));
  return {
    ok: res.ok, status: res.status, text,
    json<T>() { return text.trim() === '' ? null : (JSON.parse(text) as T); },
  };
}

export async function get<T>(path: string): Promise<T | null> {
  const r = await send('GET', path);
  if (!r.ok) throw new ApiError(r.status, path);
  return r.json<T>();
}

export async function post<T>(path: string, body?: unknown): Promise<T | null> {
  const r = await send('POST', path, body);
  if (!r.ok) throw new ApiError(r.status, path);
  return r.json<T>();
}

/** send + status check that keeps the body (so a 400's `errors` text can be shown): throws RequestFailed on a non-2xx answer. */
export async function request<T>(method: Method, path: string, body?: unknown): Promise<T | null> {
  const r = await send(method, path, body);
  if (!r.ok) throw new RequestFailed(r.status, r.text);
  return r.json<T>();
}

export const adminApi = { get, post, send, request, url: adminApiUrl };
