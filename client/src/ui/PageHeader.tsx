import type { ReactNode } from 'react';

/**
 * Page intro in Bid-Bison's way: the page title is shown once, in the fixed top header (AppShell), so the heading here is for screen readers only;
 * the one-line description stays visible as a muted line, actions (buttons, filters) sit on the right.
 */
export function PageHeader({ title, subtitle, actions }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="ui-page-header d-flex flex-wrap align-items-end justify-content-between gap-3 mb-5">
      <div>
        <h2 className="ui-page-title visually-hidden">{title}</h2>
        {subtitle && <p className="ui-page-sub text-muted fs-6 mb-0">{subtitle}</p>}
      </div>
      {actions && <div className="ui-actions">{actions}</div>}
    </div>
  );
}
