import { useRef, type KeyboardEvent, type ReactNode } from 'react';

export interface TabDef { key: string; label: ReactNode; /** shown in a small badge */ count?: number }

const tabId = (prefix: string, key: string) => `${prefix}-tab-${key}`;
const panelId = (prefix: string, key: string) => `${prefix}-panel-${key}`;

/**
 * Tabs as a segmented control: a `tablist` of `tab` buttons (only the open one is in the Tab order, Left / Right / Home / End move between them) that controls a `TabPanel`.
 * `idPrefix` ties each tab to its panel (aria-controls / aria-labelledby) and must be unique on the page.
 */
export function SegmentedTabs({ tabs, value, onChange, ariaLabel, idPrefix, fill = false }: { tabs: TabDef[]; value: string; onChange: (key: string) => void; ariaLabel: string; idPrefix: string; /** stretch over the full width, tabs sharing it equally */ fill?: boolean }) {
  const list = useRef<HTMLDivElement>(null);
  const onKey = (e: KeyboardEvent) => {
    const i = tabs.findIndex((t) => t.key === value);
    const to = e.key === 'ArrowRight' ? (i + 1) % tabs.length : e.key === 'ArrowLeft' ? (i - 1 + tabs.length) % tabs.length : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    onChange(tabs[to]!.key);
    requestAnimationFrame(() => list.current?.querySelectorAll<HTMLElement>('[role="tab"]')[to]?.focus());
  };
  return (
    <div className={`ui-tabs${fill ? ' is-fill' : ''}`} role="tablist" aria-label={ariaLabel} ref={list} onKeyDown={onKey}>
      {tabs.map((t) => (
        <button key={t.key} type="button" role="tab" id={tabId(idPrefix, t.key)} aria-selected={value === t.key} aria-controls={panelId(idPrefix, t.key)} tabIndex={value === t.key ? 0 : -1}
          className={`ui-tab${value === t.key ? ' is-on' : ''}`} onClick={() => onChange(t.key)}>
          {t.label}{t.count !== undefined && <span className="ui-tab-count">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

/**
 * The content of one tab. Nothing is rendered unless it is the open one - unless `keepMounted`: then it stays in the page (hidden) so that things living in it (a payment form
 * that a third-party script mounted into) are not thrown away when the user looks at another tab.
 */
export function TabPanel({ idPrefix, tab, value, children, keepMounted = false }: { idPrefix: string; tab: string; value: string; children: ReactNode; keepMounted?: boolean }) {
  const open = tab === value;
  if (!open && !keepMounted) return null;
  return <div role="tabpanel" id={panelId(idPrefix, tab)} aria-labelledby={tabId(idPrefix, tab)} className="ui-tabpanel" hidden={!open}>{children}</div>;
}
