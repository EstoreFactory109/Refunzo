import { useEffect, useId, useRef, type ReactNode } from 'react';
import { Modal as AntModal } from 'antd';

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
const WIDTH = { sm: 480, lg: 800, xl: 1140 } as const;

/**
 * Dialog in Bid-Bison's way: antd Modal (radius 12, surface background, dimmed mask, Escape / mask click / the X close it, focus kept inside, page does not scroll),
 * footer buttons Metronic `btn-light` / `btn-primary` (the pages pass them). The content mounts only while open, like before.
 */
export function Modal({ open, title, onClose, children, footer, size }: ModalProps) {
  const wrapId = useId().replace(/:/g, '');
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  // focus goes into the dialog at once (antd waits for its opening animation): the first footer button or field, like the old dialog
  useEffect(() => {
    if (!open) return undefined;
    const t = setTimeout(() => {
      const root = document.querySelector<HTMLElement>(`.rf-modal-${wrapId} .ant-modal-content`);
      const target = root?.querySelector<HTMLElement>('.ui-modal-foot button, .ui-modal-body input, .ui-modal-body select, .ui-modal-body textarea') ?? root;
      if (target && !root?.contains(document.activeElement)) { if (target === root) root.tabIndex = -1; target.focus(); }
    }, 0);
    // Tab / Shift+Tab cycle inside the dialog (it never reaches the page behind)
    const onKey = (e: KeyboardEvent) => {
      const root = document.querySelector<HTMLElement>(`.rf-modal-${wrapId} .ant-modal-content`);
      if (!root) return;
      // Escape closes; inside an open dropdown list it closes that list only (the list handles the key itself)
      if (e.key === 'Escape') {
        if ((e.target as HTMLElement | null)?.closest?.('.ui-select-pop')) return;
        e.stopPropagation(); onCloseRef.current(); return;
      }
      if (e.key !== 'Tab') return;
      const items = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (items.length === 0) { e.preventDefault(); return; }
      const first = items[0]!, last = items[items.length - 1]!;
      const inside = root.contains(document.activeElement);
      if (e.shiftKey && (!inside || document.activeElement === first || document.activeElement === root)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (!inside || document.activeElement === last)) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey, true);
    return () => { clearTimeout(t); document.removeEventListener('keydown', onKey, true); };
  }, [open, wrapId]);
  return (
    <AntModal
      open={open} onCancel={onClose} keyboard={false} centered destroyOnClose wrapClassName={`rf-modal-${wrapId}`} width={WIDTH[size ?? 'sm']} zIndex={1050}
      title={<span className="ui-modal-title">{title}</span>}
      closeIcon={<i className="ki-outline ki-cross fs-1" aria-hidden="true" />}
      classNames={{ body: 'ui-modal-body', footer: 'ui-modal-foot' }}
      footer={footer ?? <button type="button" className="btn btn-light" onClick={onClose}>Close</button>}
    >
      {children}
    </AntModal>
  );
}
