import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { clearSharedRange } from '../../state/dateRange';
import { ADMIN_UNAUTHORIZED_EVENT, send } from '../api';
import type { ApiResponse } from '../../api/client';
import { takeBootSession } from '../../lib/bootSession';
import { setSignedInHint } from '../../lib/signedInHint';

/**
 * ISessionStorage of the admin tool (Blazor kept it in memory only and lost it on a refresh). Now it is rebuilt from the server session
 * (GET Authentication/session) on start, so a browser refresh no longer signs the admin out. IsAdmin here only decides what the menu shows;
 * the server checks it again on every endpoint that needs it.
 */
export interface AdminSessionState {
  isUserLoggedIn: boolean;
  userId: string;
  userName: string;
  userEmail: string;
  isAdmin: boolean;
  /** the client / merchant last chosen on a page (kept while moving between pages) */
  selectedClientId: string;
  selectedMerchantId: string;
}
export interface AdminSessionApi extends AdminSessionState {
  /** false while the start-up session check has not answered yet; always true without `restore`. */
  ready: boolean;
  set(patch: Partial<AdminSessionState>): void;
  reset(): void;
}

export const ZERO_GUID = '00000000-0000-0000-0000-000000000000';
const EMPTY: AdminSessionState = { isUserLoggedIn: false, userId: ZERO_GUID, userName: '', userEmail: '', isAdmin: false, selectedClientId: ZERO_GUID, selectedMerchantId: ZERO_GUID };
const Ctx = createContext<AdminSessionApi | null>(null);

interface ServerSessionInfo { personId: string; name: string | null; email: string; isAdmin: boolean }

export function AdminSessionProvider({ children, initial, restore = false }: { children: ReactNode; initial?: Partial<AdminSessionState>; restore?: boolean }) {
  const [s, setS] = useState<AdminSessionState>({ ...EMPTY, ...initial });
  const [ready, setReady] = useState(!restore);
  const set = useCallback((patch: Partial<AdminSessionState>) => {
    if (patch.isUserLoggedIn !== undefined) setSignedInHint('admin', patch.isUserLoggedIn);
    setS((p) => ({ ...p, ...patch }));
  }, []);
  const reset = useCallback(() => { setSignedInHint('admin', false); clearSharedRange('admin'); setS(EMPTY); }, []);
  const restoring = useRef(false);

  useEffect(() => {
    window.addEventListener(ADMIN_UNAUTHORIZED_EVENT, reset);
    return () => window.removeEventListener(ADMIN_UNAUTHORIZED_EVENT, reset);
  }, [reset]);

  useEffect(() => {
    if (!restore || restoring.current) return; // once (StrictMode runs effects twice)
    restoring.current = true;
    void (async () => {
      try {
        // main.tsx started this request together with the code and the stylesheet; without it the provider asks now
        const r = await (takeBootSession<ApiResponse>('admin') ?? send('GET', 'Authentication/session'));
        const info = r.ok ? r.json<ServerSessionInfo>() : null;
        setSignedInHint('admin', !!info && typeof info.personId === 'string');
        if (info && typeof info.personId === 'string') {
          setS((p) => ({ ...p, isUserLoggedIn: true, userId: info.personId, userName: info.name ?? '', userEmail: info.email ?? '', isAdmin: info.isAdmin === true }));
        }
      } catch (e) {
        console.error(e); // network failure / non-JSON answer: carry on as signed out
      } finally {
        setReady(true);
      }
    })();
  }, [restore]);

  const value = useMemo<AdminSessionApi>(() => ({ ...s, ready, set, reset }), [s, ready, set, reset]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAdminSession(): AdminSessionApi {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAdminSession needs an AdminSessionProvider');
  return v;
}
