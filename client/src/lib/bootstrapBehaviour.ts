import { useCallback, useEffect, useRef, useState, type MutableRefObject, type Ref, type RefCallback } from 'react';

/** Bootstrap 4's collapse transition (`.collapsing { transition: height .35s ease }`). */
export const COLLAPSE_MS = 350;

/** Several refs on one element (e.g. the `imp()` style ref plus a behaviour ref). */
export function mergeRefs<T>(...refs: (Ref<T> | undefined)[]): RefCallback<T> {
  return (el) => {
    for (const r of refs) {
      if (typeof r === 'function') r(el);
      else if (r) (r as MutableRefObject<T | null>).current = el;
    }
  };
}

/**
 * What `data-toggle="collapse" data-target="#x"` did, without jQuery: the target keeps its `collapse show` classes and animates its height through `.collapsing`
 * like Bootstrap 4.6 (a click during the transition is ignored); the trigger gets `.collapsed` and `aria-expanded`.
 * The target element must render with className "collapse show" (initially shown); this hook changes the classes itself, React must not re-render a different className.
 */
export function useCollapse<T extends HTMLElement = HTMLElement, B extends HTMLElement = HTMLElement>() {
  const target = useRef<T | null>(null);
  const trigger = useRef<B | null>(null);
  const busy = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (busy.current) clearTimeout(busy.current); }, []);
  const toggle = useCallback(() => {
    const el = target.current;
    if (!el || busy.current) return;
    const showing = !el.classList.contains('show');
    trigger.current?.classList.toggle('collapsed', !showing);
    trigger.current?.setAttribute('aria-expanded', String(showing));
    if (showing) {
      el.classList.remove('collapse');
      el.classList.add('collapsing');
      el.style.height = '0';
      void el.offsetHeight;
      el.style.height = `${el.scrollHeight}px`;
    } else {
      el.style.height = `${el.getBoundingClientRect().height}px`;
      void el.offsetHeight;
      el.classList.add('collapsing');
      el.classList.remove('collapse', 'show');
      el.style.height = '';
    }
    busy.current = setTimeout(() => {
      busy.current = null;
      el.classList.remove('collapsing');
      el.classList.add('collapse');
      if (showing) el.classList.add('show');
      el.style.height = '';
    }, COLLAPSE_MS);
  }, []);
  return { target, trigger, toggle };
}

/**
 * What `data-toggle="dropdown"` did: the `li.dropdown` and its `.dropdown-menu` get `.show`; a click anywhere outside, Escape, or a click on a menu item closes it.
 * `rootRef` goes on the `li.dropdown`.
 */
export function useDropdown<T extends HTMLElement = HTMLElement>() {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<T | null>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('click', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('click', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);
  return { open, rootRef, toggle: () => setOpen((o) => !o), close: () => setOpen(false) };
}
