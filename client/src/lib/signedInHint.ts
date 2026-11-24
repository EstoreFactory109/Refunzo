/**
 * A paint hint, nothing more: "this browser was signed in on this side (app / admin) last time". It lets the start-up show the frame of the signed-in app
 * (sidebar, top bar) instead of a blank screen while the real session check is on its way. The server's answer always decides; a stale hint costs one round trip.
 * Storage can be blocked or throw (private windows): every access is guarded and the page works without it.
 */
export type Side = 'app' | 'admin';
const key = (side: Side) => `ux.signedin.${side}`;

export function hasSignedInHint(side: Side): boolean {
  try { return window.localStorage.getItem(key(side)) === '1'; } catch { return false; }
}
export function setSignedInHint(side: Side, signedIn: boolean): void {
  try {
    if (signedIn) window.localStorage.setItem(key(side), '1');
    else window.localStorage.removeItem(key(side));
  } catch { /* storage unavailable: no hint */ }
}
