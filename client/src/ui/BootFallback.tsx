import { hasSignedInHint, type Side } from '../lib/signedInHint';
import { ShellSkeleton } from './skeletons';

/**
 * What is on screen while the app starts (code chunk + session check): the frame of the signed-in app when this browser was signed in last time, otherwise just the
 * dark page (a login card flashing in after a fake shell would be worse). A hidden "Loading…" status is always there for screen readers.
 */
export function BootFallback({ side }: { side: Side }) {
  return (
    <>
      <span className="ui-sr-only" role="status">Loading…</span>
      {hasSignedInHint(side) && <ShellSkeleton />}
    </>
  );
}
