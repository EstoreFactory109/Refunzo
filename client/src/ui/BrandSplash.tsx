import { useState, type CSSProperties } from 'react';
import { ESF_LOGO_PATHS, ESF_LOGO_VIEWBOX, REFUNZO_LOGO_PATHS, REFUNZO_LOGO_VIEWBOX } from './logoPaths';

declare global {
  interface Window { __splashT0?: number }
}

/** One full drawing of the logo: outline traced, filled, held, faded (the same 3 s as index.html and SellerQI). */
export const SPLASH_CYCLE_MS = 3000;

/**
 * How far into its drawing the splash is, counted from the first splash shown (index.html's #boot-loader stamps
 * window.__splashT0). Start-up swaps one splash for another, so a negative animation-delay of this many ms lets the
 * new one carry on from where the last one was instead of starting over.
 */
export function splashPhaseMs(now = performance.now()): number {
  if (typeof window === 'undefined') return 0;
  if (window.__splashT0 == null) window.__splashT0 = now;
  return Math.max(0, now - window.__splashT0) % SPLASH_CYCLE_MS;
}

/**
 * The loading splash, on SellerQI's model: the Refunzo wordmark is traced as a red outline and then fills in white,
 * over and over while loading goes on; under it "Powered by" and the eStore Factory logo in its own colours.
 * index.html carries a static copy (#boot-loader) for the moment before the app's code loads: keep the two in step.
 * Decorative: whoever shows it announces the loading (BootFallback has a hidden "Loading…" status).
 * `caption` adds one quiet line under it.
 */
export function BrandSplash({ caption, fullScreen = true }: { caption?: string; fullScreen?: boolean }) {
  const [phase] = useState(() => splashPhaseMs());
  return (
    <div className={`rf-splash${fullScreen ? '' : ' is-inline'}`} aria-hidden="true">
      <svg
        className="rf-splash-logo"
        viewBox={REFUNZO_LOGO_VIEWBOX}
        preserveAspectRatio="xMidYMid meet"
        style={{ '--rf-splash-delay': `${-Math.round(phase)}ms` } as CSSProperties}
      >
        {REFUNZO_LOGO_PATHS.map((d, i) => <path key={i} d={d} pathLength={1} fillRule="evenodd" />)}
      </svg>
      <div className="rf-splash-powered">
        <span>Powered by</span>
        <svg viewBox={ESF_LOGO_VIEWBOX} preserveAspectRatio="xMidYMid meet">
          {ESF_LOGO_PATHS.map((d, i) => <path key={i} d={d} fillRule="evenodd" />)}
        </svg>
      </div>
      {caption && <p className="rf-splash-caption">{caption}</p>}
    </div>
  );
}
