import { useEffect, useState, useSyncExternalStore } from 'react';
import { BrandSplash, SPLASH_CYCLE_MS, splashPhaseMs } from './BrandSplash';

/*
 * How many loading screens (BootFallback) are on screen right now. The start-up splash stays until this has been 0 for a moment:
 * start-up swaps one loading screen for another (code chunk, session check, page chunk), and the count may touch 0 in between.
 */
let pending = 0;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());
export const bootLoading = {
  start() { pending += 1; notify(); },
  end() { pending = Math.max(0, pending - 1); notify(); },
  subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; },
  count: () => pending,
};

/** The logo is fully coloured from 70% to 88% of each drawing; the splash fades out inside that window (SPLASH_CYCLE_MS = 3 s). */
const FILLED_FROM = 0.72 * SPLASH_CYCLE_MS;
const FILLED_UNTIL = 0.86 * SPLASH_CYCLE_MS;
const FADE_MS = 400;
const SETTLED_MS = 150; // the app counts as loaded once no loading screen has been shown for this long

const reducedMotion = () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Time until the drawing next reaches its fully coloured hold, counted from the first splash (index.html). At least one whole drawing is shown. */
export function msUntilFilled(now = performance.now()): number {
  const t0 = window.__splashT0 ?? now;
  const elapsed = Math.max(0, now - t0);
  if (elapsed < FILLED_FROM) return FILLED_FROM - elapsed; // the first drawing is not finished yet
  const phase = splashPhaseMs(now);
  if (phase >= FILLED_FROM && phase < FILLED_UNTIL) return 0;
  return (phase < FILLED_FROM ? FILLED_FROM - phase : SPLASH_CYCLE_MS - phase + FILLED_FROM);
}

/**
 * SellerQI's start-up loader: when the page is opened, the splash covers the app until the Refunzo logo has been drawn and coloured at least
 * once AND the app has finished loading, then fades into the page, always while the logo is fully coloured (never mid-outline).
 * Shown once per page load (main.tsx); the app renders underneath meanwhile, so nothing waits on it but the eye.
 */
export function StartupSplash() {
  const count = useSyncExternalStore(bootLoading.subscribe, bootLoading.count, bootLoading.count);
  const [state, setState] = useState<'show' | 'fade' | 'gone'>('show');

  useEffect(() => {
    if (state !== 'show' || count > 0) return undefined;
    let fadeTimer: number | undefined;
    const settled = window.setTimeout(() => {
      fadeTimer = window.setTimeout(() => setState('fade'), reducedMotion() ? 0 : msUntilFilled());
    }, SETTLED_MS);
    return () => { window.clearTimeout(settled); window.clearTimeout(fadeTimer); };
  }, [count, state]);

  useEffect(() => {
    if (state !== 'fade') return undefined;
    const t = window.setTimeout(() => setState('gone'), FADE_MS);
    return () => window.clearTimeout(t);
  }, [state]);

  if (state === 'gone') return null;
  return (
    <div className={`rf-startup${state === 'fade' ? ' is-fading' : ''}`} aria-hidden="true">
      <BrandSplash />
    </div>
  );
}
