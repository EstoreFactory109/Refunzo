import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export interface ModalProps {
  open: boolean;
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  /** custom footer; the default is a single "Close" button */
  footer?: ReactNode;
  size?: 'sm' | 'lg' | 'xl';
}

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

/**
 * Dialog (admin look): dimmed backdrop, scale + fade in, focus moves in and is trapped (Tab / Shift+Tab cycle), Escape or a click on the backdrop closes,
 * the page behind does not scroll, focus returns to what opened it. Rendered into <body> so no scrolling parent can clip it.
 */
export function Modal({ open, title, onClose, children, footer, size }: ModalProps) {
  const dialog = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const before = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const el = dialog.current;
    // first focusable inside the body/footer, else the dialog itself
    const target = el?.querySelector<HTMLElement>('.ui-modal-foot button, .ui-modal-body input, .ui-modal-body select, .ui-modal-body textarea') ?? el;
    target?.focus();
    const onKey = (e: KeyboardEvent) => {
      // Escape inside an open dropdown list closes that list only (it handles the key itself)
      if (e.key === 'Escape' && (e.target as HTMLElement | null)?.closest?.('.ui-select-pop')) return;
      if (e.key === 'Escape') { e.stopPropagation(); onCloseRef.current(); return; }
      if (e.key !== 'Tab' || !el) return;
      const items = Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (items.length === 0) { e.preventDefault(); return; }
      const first = items[0]!, last = items[items.length - 1]!;
      if (e.shiftKey && (document.activeElement === first || document.activeElement === el)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.body.style.overflow = prevOverflow;
      before?.focus?.();
    };
  }, [open]);

  if (!open) return null;
  return createPortal(
    <>
      <div className="ui-modal-backdrop" aria-hidden="true" />
      <div className="ui-modal-wrap" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
        <div ref={dialog} className={`ui-modal${size === 'lg' ? ' is-lg' : size === 'xl' ? ' is-xl' : ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
          <div className="ui-modal-head">
            <h3 className="ui-modal-title" id={titleId}>{title}</h3>
            <button type="button" className="btn ui-modal-x" aria-label="Close" onClick={onClose}><i className="fa fa-times" aria-hidden="true" /></button>
          </div>
          <div className="ui-modal-body">{children}</div>
          <div className="ui-modal-foot">
            {footer ?? <button type="button" className="btn btn-secondary" onClick={onClose}>Close</button>}
          </div>
        </div>
      </div>
    </>,
    document.body,
  );
}
