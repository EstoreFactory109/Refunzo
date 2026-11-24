import type { Request } from 'express';
import 'express-session';
import { ArgumentNullError } from '../common/dotnetErrors.js';
import { HttpError } from './httpError.js';
import { tryParseGuid } from '../common/guid.js';
import { ZERO_GUID } from '../db/csharpDefaults.js';

/** The ISession of AddSession(): string / int32 values by key, idle timeout 20 minutes, cookie `.AspNetCore.Session`. */
export type SessionData = Record<string, string | number | undefined>;

declare module 'express-session' {
  interface SessionData {
    values?: Record<string, string | number>;
  }
}

/**
 * A live view of the express-session values: reading never creates the session (so no cookie is issued for a request that only reads), writing does
 * (ASP.NET issues the session cookie on the first write too).
 */
export function sessionOf(req: Request): SessionData {
  return new Proxy({} as SessionData, {
    get: (_t, key: string) => req.session?.values?.[key],
    set: (_t, key: string, value: string | number | undefined) => {
      if (!req.session) return false;
      (req.session.values ??= {})[key] = value as string | number;
      return true;
    },
  });
}

/** SessionExtensions.GetString */
export const getString = (s: SessionData, key: string): string | null => {
  const v = s[key];
  return typeof v === 'string' ? v : null;
};
/** SessionExtensions.SetString: a null value throws (Encoding.GetBytes(null)). */
export function setString(s: SessionData, key: string, value: string | null | undefined): void {
  if (value === null || value === undefined) throw new ArgumentNullError('s');
  s[key] = value;
}
export const getInt32 = (s: SessionData, key: string): number | null => {
  const v = s[key];
  return typeof v === 'number' ? v : null;
};
export const setInt32 = (s: SessionData, key: string, value: number): void => { s[key] = value; };

/**
 * The logged-in person's id, or 401. (The original answered 500 for a missing session on most endpoints and silently did nothing on the
 * highlight endpoints: fixed, PARITY-QUIRK 22.)
 */
export function requirePerson(s: SessionData): string {
  const g = tryParseGuid(getString(s, 'PersonId') ?? '');
  if (g === null || g === ZERO_GUID) throw new HttpError(401, 'Unauthorized');
  return g;
}

/**
 * The admin tool's session (separate cookie and store, see app.ts): the signed-in BackendPersons id, or 401. The original had no checks at all on most
 * admin endpoints (ADMIN_QUIRKS 3) and read the id under two different keys; here every admin endpoint starts with this call.
 */
export function requireAdmin(s: SessionData): string {
  const g = tryParseGuid(getString(s, 'AdminId') ?? '');
  if (g === null || g === ZERO_GUID) throw new HttpError(401, 'Unauthorized');
  return g;
}
/** Whether the signed-in admin-tool user has IsAdmin (stored server-side at login; the original trusted the client's copy). */
export function isSuperAdmin(s: SessionData): boolean { return getInt32(s, 'AdminIsAdmin') === 1; }
/** Like requireAdmin, and 403 unless the user has IsAdmin. */
export function requireSuperAdmin(s: SessionData): string {
  const id = requireAdmin(s);
  if (!isSuperAdmin(s)) throw new HttpError(403, 'Forbidden');
  return id;
}
