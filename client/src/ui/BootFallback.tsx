import type { Side } from '../lib/signedInHint';
import { BrandSplash } from './BrandSplash';

/**
 * What is on screen while the app starts (code chunk + session check): Bid-Bison's boot splash (the animated product name), the same on both sides.
 * A hidden "Loading…" status is always there for screen readers.
 */
export function BootFallback(_props: { side: Side }) {
  return (
    <>
      <span className="visually-hidden" role="status">Loading…</span>
      <BrandSplash />
    </>
  );
}
