import type { ReactNode } from 'react';

export type NoticeTone = 'error' | 'success' | 'info' | 'warning';
const ICON: Record<NoticeTone, string> = { error: 'fa-exclamation-circle', success: 'fa-check-circle', info: 'fa-info-circle', warning: 'fa-exclamation-triangle' };
const CLASS: Record<NoticeTone, string> = { error: '', success: ' tone-green', info: ' tone-blue', warning: ' tone-amber' };

/**
 * An inline message with an icon. Errors are announced as alerts (`role="alert"`), everything else politely (`role="status"`); a permanent note that is part of the page
 * (not a reaction to something the user did) is `static` (`role="note"`, not announced). `onClose` adds a dismiss button.
 */
export function Notice({ tone = 'info', children, onClose, className = '', static: isStatic = false }: { tone?: NoticeTone; children: ReactNode; onClose?: () => void; className?: string; static?: boolean }) {
  return (
    <div className={`ui-alert${CLASS[tone]} ${className}`.trim()} role={tone === 'error' ? 'alert' : isStatic ? 'note' : 'status'}>
      <i className={`fa ${ICON[tone]}`} aria-hidden="true" />
      <span className="ui-alert-text">{children}</span>
      {onClose && <button type="button" className="ui-alert-x" aria-label="Dismiss" onClick={onClose}><span aria-hidden="true">&times;</span></button>}
    </div>
  );
}
