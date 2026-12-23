import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { clearSharedRange } from './dateRange';
import { UNAUTHORIZED_EVENT, send, type ApiResponse } from '../api/client';
import { takeBootSession } from '../lib/bootSession';
import { setSignedInHint } from '../lib/signedInHint';
import { exchangeEsfSession, type EsfInfo } from '../lib/esfLogin';
import { startEsfIdentitySync } from '../lib/esfIdentitySync';

/**
 * ISessionStorage: the client's view of the login. It is kept in memory like the Blazor singleton, but with `restore` (the app does this in main.tsx)
 * it is rebuilt from the server session (GET Authentication/session) on start, so a browser refresh no longer logs the user out.
 */
export interface SessionState {
  isUserLoggedIn: boolean;
  isUserAmazonConnected: boolean;
  userName: string;
  userId: string;
  /** People eStore Factory bills: their card and invoices are on eStore Factory, and whether a commission payment failed. */
  esf?: EsfInfo | null;
}
export interface SessionApi extends SessionState {
  /**
   * Sign-in with eStore Factory is on (shows "Continue with eStore Factory"); signInUrl / forgotUrl = its pages; code = why the automatic
   * sign-in did not work (ESF_NO_SESSION: not signed in there, so the sign-in page sends the person there).
   */
  esfLogin: { signInUrl: string | null; forgotUrl?: string | null; code?: string } | null;
  /** Reads the server session (GET Authentication/session) into this state; false = nobody is signed in. */
  load(): Promise<boolean>;
  /** false while the start-up session check (restore) has not answered yet; always true without restore. */
  ready: boolean;
  set(patch: Partial<SessionState>): void;
  reset(): void;
}

/** GET Authentication/session (401 without a server session). */
export interface ServerSessionInfo {
  personId: string;
  name: string | null;
  email: string;
  tokenCount: number;
  esf?: EsfInfo | null;
}

const EMPTY: SessionState = { isUserLoggedIn: false, isUserAmazonConnected: false, userName: '', userId: '00000000-0000-0000-0000-000000000000', esf: null };
const Ctx = createContext<SessionApi | null>(null);

export function SessionProvider({ children, initial, restore = false }: { children: ReactNode; initial?: Partial<SessionState>; restore?: boolean }) {
  const [s, setS] = useState<SessionState>({ ...EMPTY, ...initial });
  const [ready, setReady] = useState(!restore);
  const set = useCallback((patch: Partial<SessionState>) => {
    if (patch.isUserLoggedIn !== undefined) setSignedInHint('app', patch.isUserLoggedIn);
    setS((p) => ({ ...p, ...patch }));
  }, []);
  const reset = useCallback(() => { setSignedInHint('app', false); clearSharedRange('app'); setS(EMPTY); }, []);
  const restoring = useRef(false);
  const [esfLogin, setEsfLogin] = useState<SessionApi['esfLogin']>(null);

  const apply = useCallback((info: ServerSessionInfo | null) => {
    const ok = !!info && typeof info.personId === 'string';
    setSignedInHint('app', ok);
    if (ok) {
      setS((p) => ({
        ...p, isUserLoggedIn: true, isUserAmazonConnected: (info.tokenCount ?? 0) > 0, userName: info.name ?? '', userId: info.personId, esf: info.esf ?? null,
      }));
    }
    return ok;
  }, []);
  const load = useCallback(async () => {
    const r = await send('GET', 'Authentication/session');
    return apply(r.ok ? r.json<ServerSessionInfo>() : null);
  }, [apply]);

  useEffect(() => {
    window.addEventListener(UNAUTHORIZED_EVENT, reset);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, reset);
  }, [reset]);

  useEffect(() => {
    if (!restore || restoring.current) return; // once (StrictMode runs effects twice)
    restoring.current = true;
    void (async () => {
      try {
        // main.tsx started this request together with the code and the stylesheet; without it the provider asks now
        const r = await (takeBootSession<ApiResponse>('app') ?? send('GET', 'Authentication/session'));
        const signedIn = apply(r.ok ? r.json<ServerSessionInfo>() : null);
        // no Refunzo session: the person may be signed in on eStore Factory (common login)
        if (!signedIn && r.status === 401) {
          const x = await exchangeEsfSession(false);
          if (x.ok) await load();
          else if (x.code !== 'ESF_DISABLED') setEsfLogin({ signInUrl: x.signInUrl, forgotUrl: x.forgotUrl, code: x.code });
        }
      } catch (e) {
        console.error(e); // network failure / non-JSON answer: carry on as logged out
      } finally {
        setReady(true);
      }
    })();
  }, [restore, apply, load]);

  // one person everywhere: a session eStore Factory signed in follows whoever is signed in there (lib/esfIdentitySync.ts)
  const esfLinked = restore && s.isUserLoggedIn && !!s.esf;
  useEffect(() => (esfLinked ? startEsfIdentitySync() : undefined), [esfLinked]);

  const value = useMemo<SessionApi>(() => ({ ...s, ready, set, reset, esfLogin, load }), [s, ready, set, reset, esfLogin, load]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): SessionApi {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSession needs a SessionProvider');
  return v;
}
