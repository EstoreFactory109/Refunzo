import { useEffect, useState, useSyncExternalStore } from 'react';
import { BrandSplash } from './BrandSplash';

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

const FADE_MS = 200; // keep in step with .rf-startup's transition in refunzo.css
const SETTLED_MS = 150; // the app counts as loaded once no loading screen has been shown for this long

const reducedMotion = () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * SellerQI's start-up loader: when the page is opened, the splash covers the app until the app has finished loading, then fades into the page at once.
 * (It used to wait for the logo drawing to reach its coloured hold too: at least 2.2 s and up to ~5 s on every page load, even with the data already there.)
 * Shown once per page load (main.tsx); the app renders underneath meanwhile, so nothing waits on it but the eye.
 */
export function StartupSplash() {
  const count = useSyncExternalStore(bootLoading.subscribe, bootLoading.count, bootLoading.count);
  const [state, setState] = useState<'show' | 'fade' | 'gone'>('show');

  useEffect(() => {
    if (state !== 'show' || count > 0) return undefined;
    const settled = window.setTimeout(() => setState('fade'), SETTLED_MS);
    return () => window.clearTimeout(settled);
  }, [count, state]);

  useEffect(() => {
    if (state !== 'fade') return undefined;
    const t = window.setTimeout(() => setState('gone'), reducedMotion() ? 0 : FADE_MS);
    return () => window.clearTimeout(t);
  }, [state]);

  if (state === 'gone') return null;
  return (
    <div className={`rf-startup${state === 'fade' ? ' is-fading' : ''}`} aria-hidden="true">
      <BrandSplash />
    </div>
  );
}
