import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { UNAUTHORIZED_EVENT, send, type ApiResponse } from '../api/client';
import { takeBootSession } from '../lib/bootSession';
import { setSignedInHint } from '../lib/signedInHint';

/**
 * ISessionStorage: the client's view of the login. It is kept in memory like the Blazor singleton, but with `restore` (the app does this in main.tsx)
 * it is rebuilt from the server session (GET Authentication/session) on start, so a browser refresh no longer logs the user out.
 */
export interface SessionState {
  isUserLoggedIn: boolean;
  isUserAmazonConnected: boolean;
  userName: string;
  userId: string;
}
export interface SessionApi extends SessionState {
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
}

const EMPTY: SessionState = { isUserLoggedIn: false, isUserAmazonConnected: false, userName: '', userId: '00000000-0000-0000-0000-000000000000' };
const Ctx = createContext<SessionApi | null>(null);

export function SessionProvider({ children, initial, restore = false }: { children: ReactNode; initial?: Partial<SessionState>; restore?: boolean }) {
  const [s, setS] = useState<SessionState>({ ...EMPTY, ...initial });
  const [ready, setReady] = useState(!restore);
  const set = useCallback((patch: Partial<SessionState>) => {
    if (patch.isUserLoggedIn !== undefined) setSignedInHint('app', patch.isUserLoggedIn);
    setS((p) => ({ ...p, ...patch }));
  }, []);
  const reset = useCallback(() => { setSignedInHint('app', false); setS(EMPTY); }, []);
  const restoring = useRef(false);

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
        const info = r.ok ? r.json<ServerSessionInfo>() : null;
        setSignedInHint('app', !!info && typeof info.personId === 'string');
        if (info && typeof info.personId === 'string') {
          setS((p) => ({
            ...p, isUserLoggedIn: true, isUserAmazonConnected: (info.tokenCount ?? 0) > 0, userName: info.name ?? '', userId: info.personId,
          }));
        }
      } catch (e) {
        console.error(e); // network failure / non-JSON answer: carry on as logged out
      } finally {
        setReady(true);
      }
    })();
  }, [restore]);

  const value = useMemo<SessionApi>(() => ({ ...s, ready, set, reset }), [s, ready, set, reset]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): SessionApi {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSession needs a SessionProvider');
  return v;
}
