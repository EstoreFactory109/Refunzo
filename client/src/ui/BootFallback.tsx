import type { Side } from '../lib/signedInHint';
import { useLayoutEffect } from 'react';
import { BrandSplash } from './BrandSplash';
import { bootLoading } from './StartupSplash';

/**
 * What is on screen while the app starts (code chunk + session check): Bid-Bison's boot splash (the animated product name), the same on both sides.
 * A hidden "Loading…" status is always there for screen readers.
 */
export function BootFallback(_props: { side: Side }) {
  // tells the start-up splash (StartupSplash, SellerQI's loader) that the app is still loading
  useLayoutEffect(() => { bootLoading.start(); return () => bootLoading.end(); }, []);
  return (
    <>
      <span className="visually-hidden" role="status">Loading…</span>
      <BrandSplash />
    </>
  );
}
