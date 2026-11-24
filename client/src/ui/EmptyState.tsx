import type { ReactNode } from 'react';

/** "Nothing here" block: an icon, a headline and an optional hint. */
export function EmptyState({ icon = 'fa-inbox', title, hint }: { icon?: string; title: ReactNode; hint?: ReactNode }) {
  return (
    <div className="ui-empty">
      <i className={`fa ${icon}`} aria-hidden="true" />
      <strong>{title}</strong>
      {hint && <span>{hint}</span>}
    </div>
  );
}
