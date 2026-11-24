import { ApiError, type ApiResponse } from '../api/client';

/** A readable sentence for a failed call: an ApiError (non-2xx answer), a network failure or any other exception. */
export function errorText(e: unknown, what = 'The request'): string {
  if (e instanceof ApiError) return statusText(e.status, what);
  if (e instanceof TypeError && /fetch|network/i.test(e.message)) return 'The server could not be reached. Please check your connection and try again.';
  const msg = e instanceof Error ? e.message : '';
  return msg ? `${what} failed: ${msg}` : `${what} failed. Please try again.`;
}

/** The same for an answer of `api.send` that was not ok. */
export function responseError(r: Pick<ApiResponse, 'status'>, what = 'The request'): string {
  return statusText(r.status, what);
}

function statusText(status: number, what: string): string {
  if (status === 401) return 'Your session has expired. Please sign in again.';
  if (status === 404) return `${what} failed: the item was not found.`;
  if (status === 400) return `${what} failed: the server did not accept the data.`;
  return `${what} failed (status ${status}). Please try again.`;
}
