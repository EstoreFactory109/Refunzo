import type { ReactNode } from 'react';
import { Logo } from './Logo';

export type StatusTone = 'loading' | 'success' | 'error' | 'info';
const ICON: Record<Exclude<StatusTone, 'loading'>, string> = { success: 'fa-check-circle', error: 'fa-exclamation-circle', info: 'fa-info-circle' };

/**
 * A centred one-purpose page: logo, a big icon (a progress bar while `loading`), a title, the text and the actions. Used for "connecting to Amazon", the Amazon / Stripe
 * return pages, sign-out ... The hidden `role="status"` exists only while loading.
 */
export function StatusCard({ tone, title, children, actions }: { tone: StatusTone; title: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="ui-auth">
      <div className="ui-auth-card ui-status">
        <Logo width="150px" className="ui-auth-logo" />
        {tone === 'loading' ? <div className="ui-status-bar"><div className="ui-progress" aria-hidden="true"><span /></div><span className="ui-sr-only" role="status">Loading…</span></div> : <div className={`ui-status-icon tone-${tone}`}><i className={`fa ${ICON[tone]}`} aria-hidden="true" /></div>}
        <h1 className="ui-auth-title">{title}</h1>
        {children && <div className="ui-status-text">{children}</div>}
        {actions && <div className="ui-status-actions">{actions}</div>}
      </div>
    </div>
  );
}
