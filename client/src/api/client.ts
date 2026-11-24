/**
 * HttpClient replacement. The Blazor client used a relative base address (`/app/`) and `api/...` paths with the browser cookie session;
 * this does the same against the Node server. Two flavours, matching what the pages used:
 *   get<T>()    = GetFromJsonAsync<T>: throws ApiError on a non-2xx answer, resolves null for an empty / 204 body
 *   send()      = GetAsync / PostAsJsonAsync: never throws on a status code, gives back { ok, status, json() }
 */
export const API_BASE = '/app/api';
export const UNAUTHORIZED_EVENT = 'refunds:unauthorized';

export class ApiError extends Error {
  constructor(readonly status: number, readonly url: string) {
    super(`Response status code does not indicate success: ${status}.`);
    this.name = 'HttpRequestException';
  }
}

export interface ApiResponse {
  ok: boolean;
  status: number;
  text: string;
  json<T>(): T | null;
}

export const apiUrl = (path: string): string => `${API_BASE}/${path.replace(/^\/+/, '')}`;

export async function send(method: 'GET' | 'POST', path: string, body?: unknown, fetchImpl: typeof fetch = fetch): Promise<ApiResponse> {
  const res = await fetchImpl(apiUrl(path), {
    method,
    credentials: 'same-origin',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  // the server answers 401 when the cookie session is gone: tell the app (SessionProvider resets, gated pages show <LogOff/>)
  if (res.status === 401 && typeof window !== 'undefined') window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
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

/** PostAsJsonAsync + ReadFromJsonAsync<T>: throws on a non-2xx answer. */
export async function post<T>(path: string, body: unknown): Promise<T | null> {
  const r = await send('POST', path, body);
  if (!r.ok) throw new ApiError(r.status, path);
  return r.json<T>();
}

export const api = { get, post, send, url: apiUrl };
