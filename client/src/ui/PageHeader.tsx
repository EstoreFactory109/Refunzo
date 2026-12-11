import type { ReactNode } from 'react';
import { useShellCrumb } from './AppShell';

/** Page title (+ optional one-line description) on the left, actions (buttons, filters) on the right. */
export function PageHeader({ title, subtitle, actions }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  // Bid Bison puts the page name in the top bar: a heading that repeats it is kept for screen readers only (on wide screens)
  const crumb = useShellCrumb();
  const repeated = typeof title === 'string' && crumb !== undefined && title.trim() === crumb.trim();
  return (
    <div className="ui-page-header">
      <div>
        <h2 className={`ui-page-title${repeated ? ' is-repeat' : ''}`}>{title}</h2>
        {subtitle && <p className="ui-page-sub">{subtitle}</p>}
      </div>
      {actions && <div className="ui-actions">{actions}</div>}
    </div>
  );
}
