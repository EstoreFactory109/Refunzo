/**
 * The start-up session check (`GET Authentication/session`) is started by main.tsx at the same moment as the stylesheet and the app code are fetched, instead of after
 * React has mounted. The session provider takes the running request here; without one (tests, a provider mounted later) it makes its own.
 */
import type { Side } from './signedInHint';

const started: Partial<Record<Side, Promise<unknown>>> = {};

export function startBootSession<T>(side: Side, make: () => Promise<T>): void {
  if (started[side]) return;
  const p = make();
  p.catch(() => undefined); // a failure is handled where the answer is used
  started[side] = p;
}

/** The request started at boot (once), or null. */
export function takeBootSession<T>(side: Side): Promise<T> | null {
  const p = started[side] as Promise<T> | undefined;
  delete started[side];
  return p ?? null;
}
