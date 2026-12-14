/**
 * Common login with eStore Factory (server: src/esf/sessionRoutes.ts). A person signed in on eStore Factory has the cookie esf_at on the
 * shared parent domain; POST esf/session turns it into the Refunzo session. Off (404 ESF_DISABLED) unless the server has ESF_SHARED_LOGIN.
 */
import { send } from '../api/client';

/** What GET Authentication/session adds for people eStore Factory bills. */
export interface EsfInfo {
  accountUrl: string;
  billing: {
    status: 'active' | 'payment_failed';
    unpaid: { invoiceId: string; period: string; currency: string; amount: number; hostedUrl: string | null; lastError: string | null }[];
  };
  loginSource: string;
}

export type EsfExchange =
  | { ok: true }
  | { ok: false; code: string; message: string; signInUrl: string | null };

interface EsfError { code?: string; message?: string; signInUrl?: string; refreshUrl?: string }

let pending: Promise<EsfExchange> | null = null;

async function exchangeOnce(explicit: boolean): Promise<{ status: number; error: EsfError | null }> {
  const r = await send('POST', 'esf/session', explicit ? { explicit: true } : undefined);
  if (r.ok) return { status: r.status, error: null };
  let error: EsfError | null = null;
  try { error = r.json<EsfError>(); } catch { error = null; }
  return { status: r.status, error: error ?? { code: 'ESF_UNAVAILABLE' } };
}

/** eStore Factory's access cookie lives 15 minutes: renew it there once (with credentials) before giving up. */
async function refreshEsf(url: string): Promise<boolean> {
  try {
    const r = await fetch(url, { method: 'POST', credentials: 'include' });
    return r.ok;
  } catch {
    return false;
  }
}

/**
 * Signs in with the eStore Factory login. `explicit` = the person pressed "Continue with eStore Factory" (also after signing out of
 * Refunzo, which otherwise blocks the automatic sign-in). Concurrent calls share one request.
 */
export function exchangeEsfSession(explicit = false): Promise<EsfExchange> {
  pending ??= (async (): Promise<EsfExchange> => {
    let { error } = await exchangeOnce(explicit);
    if (error?.code === 'ESF_NO_SESSION' && error.refreshUrl && (await refreshEsf(error.refreshUrl))) ({ error } = await exchangeOnce(explicit));
    if (!error) return { ok: true };
    return { ok: false, code: error.code ?? 'ESF_UNAVAILABLE', message: error.message ?? 'Signing in with eStore Factory failed.', signInUrl: error.signInUrl ?? null };
  })().finally(() => { pending = null; });
  return pending;
}
