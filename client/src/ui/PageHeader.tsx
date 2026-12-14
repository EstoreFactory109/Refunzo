import type { ReactNode } from 'react';

/**
 * Page intro in Bid-Bison's way: the page title is shown once, in the fixed top header (AppShell), and Bid-Bison shows no description line above the
 * first card, so the heading and the one-line description are for screen readers only. Actions (buttons), when a page has them, sit on the right.
 */
export function PageHeader({ title, subtitle, actions }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  const intro = (
    <div className="visually-hidden">
      <h2 className="ui-page-title">{title}</h2>
      {subtitle && <p className="ui-page-sub">{subtitle}</p>}
    </div>
  );
  if (!actions) return intro;
  return (
    <div className="ui-page-header d-flex flex-wrap align-items-end justify-content-end gap-3 mb-5">
      {intro}
      <div className="ui-actions">{actions}</div>
    </div>
  );
}
