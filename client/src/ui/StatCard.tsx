import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Skeleton } from './Skeleton';

/** Animate by default, except for users who ask for reduced motion and in the unit tests (they assert exact numbers right away). */
export function countUpDefault(): boolean {
  if (import.meta.env.MODE === 'test') return false;
  try { return !window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
}

/** The number counts from its previous value to `target` (ease-out, ~700 ms). Without animation it is `target` at once. */
export function useCountUp(target: number, opts: { duration?: number; animate?: boolean } = {}): number {
  const { duration = 700, animate = countUpDefault() } = opts;
  const [value, setValue] = useState(animate ? 0 : target);
  const from = useRef(animate ? 0 : target);
  useEffect(() => {
    if (!animate) { from.current = target; setValue(target); return; }
    const start = performance.now(), begin = from.current;
    let raf = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      const v = begin + (target - begin) * eased;
      from.current = v;
      setValue(v);
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, duration, animate]);
  return animate ? Math.round(value) : target;
}

/** A KPI tile: label + a plain red icon on top (no box, one colour), a big (counting) number, an optional currency prefix and footnote. `extra` sits next to the icon (e.g. an info popover). */
export function StatCard({ label, value, icon, prefix, foot, extra, format, loading = false }: {
  label: string; value: number; icon: string; prefix?: string; foot?: ReactNode; extra?: ReactNode; format?: (n: number) => string; /** the figure is not known yet: a placeholder replaces the number (the label and icon stay) */ loading?: boolean;
}) {
  const shown = useCountUp(value);
  return (
    <div className="ui-stat">
      <div className="ui-stat-head">
        <span className="ui-stat-label">{label}</span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          {extra}
          <span className="ui-stat-icon"><i className={`fa ${icon}`} aria-hidden="true" /></span>
        </span>
      </div>
      {loading
        ? <div className="ui-stat-value" aria-busy="true"><Skeleton width="90px" large /></div>
        : <div className="ui-stat-value">{prefix && <span className="ui-stat-cur">{prefix}</span>}{format ? format(shown) : shown.toLocaleString('en-US')}</div>}
      {foot && <div className="ui-stat-foot">{foot}</div>}
    </div>
  );
}
