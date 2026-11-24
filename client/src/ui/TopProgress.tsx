/**
 * The page-load indicator: a thin indeterminate bar under the page header plus a visually hidden `role="status"` "Loading…" - the one place that announces loading.
 * The slot keeps its height when idle, so nothing below it jumps when loading starts or ends.
 */
export function TopProgress({ active, label = 'Loading…' }: { active: boolean; label?: string }) {
  return (
    <div className="ui-progress-slot">
      {active && (
        <>
          <div className="ui-progress" aria-hidden="true"><span /></div>
          <span className="ui-sr-only" role="status">{label}</span>
        </>
      )}
    </div>
  );
}
