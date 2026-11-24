import { ApiError, api, type ApiResponse } from '../api/client';

export const TOO_MANY_ATTEMPTS = 'Too many attempts, please try again later.';
export const GENERIC_ERROR = 'Something went wrong.';

/** A non-2xx answer, with the body text kept so the server's problem `errors` can be shown. */
export class RequestFailed extends Error {
  constructor(readonly status: number, readonly text: string) {
    super(`Response status code does not indicate success: ${status}.`);
    this.name = 'RequestFailed';
  }
}

/** The texts of a problem document's `errors` ({ field: [messages] }), joined; '' when there are none or the body is not JSON. */
export function problemErrors(text: string): string {
  try {
    const doc = JSON.parse(text) as { errors?: unknown } | null;
    if (!doc || typeof doc !== 'object' || !doc.errors || typeof doc.errors !== 'object') return '';
    const msgs = Object.values(doc.errors as Record<string, unknown>).flatMap((v) => (Array.isArray(v) ? v : [v])).filter((m): m is string => typeof m === 'string' && m.trim() !== '');
    return msgs.join(' ');
  } catch {
    return '';
  }
}

/** A readable message for a failed request: 429 -> "Too many attempts...", 400 -> the server's `errors` text (if any), else `fallback`. */
export function messageForStatus(status: number, text: string, fallback = GENERIC_ERROR): string {
  if (status === 429) return TOO_MANY_ATTEMPTS;
  if (status === 400) return problemErrors(text) || fallback;
  return fallback;
}

export function errorMessage(e: unknown, fallback = GENERIC_ERROR): string {
  if (e instanceof RequestFailed) return messageForStatus(e.status, e.text, fallback);
  if (e instanceof ApiError) return e.status === 429 ? TOO_MANY_ATTEMPTS : fallback;
  return fallback;
}

/** api.send + status check: throws RequestFailed (with the body) on a non-2xx answer, else the parsed JSON (null for an empty body). */
export async function request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T | null> {
  const r: ApiResponse = await api.send(method, path, body);
  if (!r.ok) throw new RequestFailed(r.status, r.text);
  return r.json<T>();
}
