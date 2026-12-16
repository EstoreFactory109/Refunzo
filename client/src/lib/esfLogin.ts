/**
 * Common login with eStore Factory (server: src/esf/sessionRoutes.ts). A person signed in on eStore Factory has the cookie esf_at on the
 * shared parent domain; POST esf/session turns it into the Refunzo session. Off (404 ESF_DISABLED) unless the server has ESF_SHARED_LOGIN.
 */
import { send } from '../api/client';

/** What GET Authentication/session adds for people eStore Factory bills. */
export interface EsfInfo {
  accountUrl: string;
  /** eStore Factory's pages (absent from older servers). */
  signInUrl?: string;
  refreshUrl?: string;
  forgotUrl?: string;
  servicesUrl?: string;
  logoutUrl?: string;
  sharedLogin?: boolean;
  billing: {
    status: 'active' | 'payment_failed';
    unpaid: { invoiceId: string; period: string; currency: string; amount: number; hostedUrl: string | null; lastError: string | null }[];
  };
  loginSource: string;
}

export type EsfExchange =
  | { ok: true }
  | { ok: false; code: string; message: string; signInUrl: string | null; forgotUrl: string | null };

interface EsfError { code?: string; message?: string; signInUrl?: string; refreshUrl?: string; forgotUrl?: string }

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
    return { ok: false, code: error.code ?? 'ESF_UNAVAILABLE', message: error.message ?? 'Signing in with eStore Factory failed.', signInUrl: error.signInUrl ?? null, forgotUrl: error.forgotUrl ?? null };
  })().finally(() => { pending = null; });
  return pending;
}

/** Signs the person out of eStore Factory too (its sign-out address, called with its cookies). Never throws. */
export async function signOutOfEsf(logoutUrl: string | undefined | null): Promise<void> {
  if (!logoutUrl) return;
  try { await fetch(logoutUrl, { method: 'POST', credentials: 'include' }); } catch { /* signed out of Refunzo anyway */ }
}

/** `?direct=1` keeps Refunzo's own sign-in and forgot-password pages (people not moved to eStore Factory yet, staff). */
export const wantsDirect = (search: string) => new URLSearchParams(search).get('direct') === '1';
