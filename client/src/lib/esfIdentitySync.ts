/**
 * One person everywhere: a Refunzo tab keeps its own server session, so after someone else signs in on eStore Factory (another tab or
 * app) this tab would go on showing the old person. When the tab comes back into view it asks the server (POST esf/check, which compares
 * the session's person with eStore Factory's esf_at):
 *   switched   -> sign in again as the person eStore Factory has (POST esf/session) and reload
 *   no_session -> renew eStore Factory's 15-minute cookie there once; still nobody -> end this session too (esf/check { end: true })
 * Only sessions of people eStore Factory took over (session.esf set) are checked.
 */
import { send } from '../api/client';
import { exchangeEsfSession } from './esfLogin';

export type EsfCheck = 'same' | 'switched' | 'signed-out' | 'unknown';

interface CheckAnswer { state?: string; refreshUrl?: string }

async function ask(end = false): Promise<CheckAnswer | null> {
  try {
    const r = await send('POST', 'esf/check', end ? { end: true } : undefined);
    return r.ok ? r.json<CheckAnswer>() : null;
  } catch {
    return null;
  }
}

async function renew(url: string | undefined): Promise<boolean> {
  if (!url) return false;
  try { return (await fetch(url, { method: 'POST', credentials: 'include' })).ok; } catch { return false; }
}

/** Default reload: the page starts again with the new session (or none: the app then sends the person to eStore Factory's sign-in). */
const reload = () => window.location.reload();

export async function checkEsfIdentity(onChange: () => void = reload): Promise<EsfCheck> {
  let a = await ask();
  if (a?.state === 'no_session') {
    if (await renew(a.refreshUrl)) a = await ask();
    if (a?.state === 'no_session') a = await ask(true);
  }
  switch (a?.state) {
    case 'same': return 'same';
    case 'switched': {
      const x = await exchangeEsfSession(false);
      if (!x.ok) return 'unknown';
      onChange();
      return 'switched';
    }
    case 'ended': onChange(); return 'signed-out';
    default: return 'unknown';
  }
}

const MIN_GAP_MS = 4000;

/** Checks now and whenever the tab comes back into view (at most one at a time, 4 s apart). Returns the stop function. */
export function startEsfIdentitySync(onChange?: () => void): () => void {
  let last = 0;
  let busy = false;
  const maybeCheck = () => {
    if (busy || document.visibilityState === 'hidden' || Date.now() - last < MIN_GAP_MS) return;
    busy = true;
    last = Date.now();
    void checkEsfIdentity(onChange).finally(() => { busy = false; });
  };
  maybeCheck();
  document.addEventListener('visibilitychange', maybeCheck);
  window.addEventListener('focus', maybeCheck);
  return () => {
    document.removeEventListener('visibilitychange', maybeCheck);
    window.removeEventListener('focus', maybeCheck);
  };
}
