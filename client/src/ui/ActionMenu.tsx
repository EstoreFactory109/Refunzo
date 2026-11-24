import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { ColorDots } from './ColorDots';

export type ActionItem =
  | { kind?: 'item'; label: string; icon?: string; onSelect: () => void; danger?: boolean; disabled?: boolean; /** a choice among several (radio): shows a tick when true */ checked?: boolean }
  /** a real link (download, external page): `external` opens a new tab */
  | { kind: 'link'; label: string; icon?: string; href: string; external?: boolean }
  | { kind: 'colours'; value: number; onChange: (value: number) => void }
  | { kind: 'divider' };

const MENU_W = 220;

/**
 * The "three dots" of a table row: a button that opens a menu of the row's actions. The menu is rendered into <body> with fixed positioning (the grid scrolls
 * sideways and would clip a menu inside the table), aligned to the right edge of the button, flipping upwards near the bottom of the screen.
 * Keyboard: Enter / Space / Arrow Down open it, Arrow Up/Down + Home/End move, Escape closes and returns to the button. A click outside, a scroll or a resize closes it.
 * ARIA: the button has `aria-haspopup="menu"`, the list is a `menu` of `menuitem`s (`menuitemradio` for `checked` choices).
 */
export function ActionMenu({ items, label = 'Actions' }: { items: ActionItem[]; label?: string }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();

  const close = (refocus = false) => { setOpen(false); if (refocus) button.current?.focus(); };

  useLayoutEffect(() => {
    if (!open || !button.current || !menu.current) return;
    const b = button.current.getBoundingClientRect();
    const h = menu.current.offsetHeight;
    const left = Math.max(8, Math.min(window.innerWidth - MENU_W - 8, b.right - MENU_W));
    const below = b.bottom + 6;
    const top = below + h > window.innerHeight - 8 && b.top - 6 - h > 8 ? b.top - 6 - h : below;
    setPos({ top, left });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!menu.current?.contains(t) && !button.current?.contains(t)) close();
    };
    const dismiss = () => close();
    document.addEventListener('mousedown', away);
    window.addEventListener('scroll', dismiss, true);
    window.addEventListener('resize', dismiss);
    menu.current?.querySelector<HTMLElement>('[role^="menuitem"]:not([disabled])')?.focus();
    return () => { document.removeEventListener('mousedown', away); window.removeEventListener('scroll', dismiss, true); window.removeEventListener('resize', dismiss); };
  }, [open]);

  const onKeys = (e: KeyboardEvent) => {
    const enabled = Array.from(menu.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([disabled])') ?? []);
    const at = enabled.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); enabled[(at + 1) % enabled.length]?.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); enabled[(at - 1 + enabled.length) % enabled.length]?.focus(); }
    else if (e.key === 'Home') { e.preventDefault(); enabled[0]?.focus(); }
    else if (e.key === 'End') { e.preventDefault(); enabled[enabled.length - 1]?.focus(); }
    else if (e.key === 'Tab') close();
  };

  return (
    <>
      <button
        ref={button} type="button" className="btn ui-kebab" aria-label={label} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={() => setOpen((o) => !o)} onKeyDown={(e) => { if (!open && e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); } }}
      >
        <i className="fa fa-ellipsis-v" aria-hidden="true" />
      </button>
      {open && createPortal(
        <div ref={menu} id={id} className="ui-menu" role="menu" aria-label={label} style={{ top: pos.top, left: pos.left, width: MENU_W }} onKeyDown={onKeys}>
          {items.map((it, i) => {
            if (it.kind === 'divider') return <div key={i} className="ui-menu-divider" role="separator" />;
            if (it.kind === 'colours') {
              return (
                <div key={i} className="ui-menu-colours">
                  <span>Colour</span>
                  <ColorDots value={it.value} onChange={(v) => { close(); it.onChange(v); }} />
                </div>
              );
            }
            if (it.kind === 'link') {
              return (
                <a key={i} role="menuitem" className="ui-menu-item" href={it.href} {...(it.external ? { target: '_blank', rel: 'noopener noreferrer' } : {})} onClick={() => close()}>
                  {it.icon && <i className={`fa ${it.icon}`} aria-hidden="true" />}
                  <span>{it.label}</span>
                </a>
              );
            }
            const radio = it.checked !== undefined;
            return (
              <button
                key={i} type="button" role={radio ? 'menuitemradio' : 'menuitem'} aria-checked={radio ? it.checked : undefined} disabled={it.disabled}
                className={`ui-menu-item${it.danger ? ' is-danger' : ''}`} onClick={() => { close(); it.onSelect(); }}
              >
                {it.icon && <i className={`fa ${it.icon}`} aria-hidden="true" />}
                <span>{it.label}</span>
                {it.checked && <i className="fa fa-check ui-menu-tick" aria-hidden="true" />}
              </button>
            );
          })}
        </div>,
        document.body,
      )}
    </>
  );
}
