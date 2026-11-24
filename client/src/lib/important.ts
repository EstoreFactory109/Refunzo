import type { CSSProperties, RefCallback } from 'react';

/**
 * Inline styles WITH `!important`, which React's `style` prop cannot express. The original markup has many `style="padding:12px 0 0 0 !important"`; against the
 * stylesheet's own `!important` rules (`a { color:#fff !important }`, `.btn { padding:… !important }`, `.nav-link { padding:… !important }`) an inline value without
 * `!important` loses, so those elements must use this:
 *
 *   <a ref={imp({ color: '#ff0000' })} href="…">     // style="color:#ff0000 !important"
 *
 * Keys are camelCase CSS properties (`backgroundColor`) or custom properties / kebab-case names. Numbers are written as given (no `px` is added).
 */
export function imp(style: CSSProperties | Record<string, string | number>): RefCallback<HTMLElement> {
  const entries = Object.entries(style as Record<string, string | number | undefined>).filter(([, v]) => v !== undefined && v !== null);
  return (el) => {
    if (!el) return;
    for (const [k, v] of entries) {
      const name = k.startsWith('--') || k.includes('-') ? k : k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
      el.style.setProperty(name, String(v), 'important');
    }
  };
}
