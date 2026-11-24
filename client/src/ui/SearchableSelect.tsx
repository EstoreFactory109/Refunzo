import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';

export interface SelectOption { value: string; label: string }

export interface SearchableSelectProps {
  options: SelectOption[];
  value: string;
  onChange: (value: string) => void;
  /** accessible name of the control (also the visible placeholder base) */
  ariaLabel: string;
  placeholder?: string;
  searchPlaceholder?: string;
  disabled?: boolean;
  /** show the search box only when there are more than this many options (default 0: always) */
  searchThreshold?: number;
  className?: string;
  /** validation state: a red / green border like the form inputs */
  status?: 'valid' | 'invalid';
}

/**
 * A dropdown with a search box: click (or Enter / Space / Arrow Down) opens it, typing narrows the list ("contains", case-insensitive),
 * Arrow Up/Down + Home/End move, Enter picks, Escape closes, a click outside closes. Opens upwards when there is no room below.
 * ARIA: the button is a `combobox`, the list a `listbox` with `option`s.
 */
export function SearchableSelect({ options, value, onChange, ariaLabel, placeholder = 'Select…', searchPlaceholder = 'Search…', disabled = false, searchThreshold = 0, className = '', status }: SearchableSelectProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [up, setUp] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const listId = useId();

  const selected = options.find((o) => o.value === value);
  const showSearch = options.length > searchThreshold;
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q === '' ? options : options.filter((o) => o.label.toLowerCase().includes(q));
  }, [options, query]);

  const close = (refocus = false) => { setOpen(false); setQuery(''); if (refocus) button.current?.focus(); };
  const openIt = () => {
    if (disabled) return;
    const r = button.current?.getBoundingClientRect();
    setUp(!!r && window.innerHeight - r.bottom < 330 && r.top > 330);
    setActive(Math.max(0, options.findIndex((o) => o.value === value)));
    setOpen(true);
  };
  const pick = (o: SelectOption) => { onChange(o.value); close(true); };

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (root.current && !root.current.contains(e.target as Node)) close(); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]);
  useEffect(() => { if (open) (showSearch ? search.current : list.current)?.focus(); }, [open, showSearch]);
  useEffect(() => { setActive(0); }, [query]);
  useEffect(() => {
    if (!open) return;
    (list.current?.children[active] as HTMLElement | undefined)?.scrollIntoView?.({ block: 'nearest' });
  }, [active, open]);

  const onKeys = (e: KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(shown.length - 1, a + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
    else if (e.key === 'Home') { e.preventDefault(); setActive(0); }
    else if (e.key === 'End') { e.preventDefault(); setActive(Math.max(0, shown.length - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); const o = shown[active]; if (o) pick(o); }
    else if (e.key === 'Tab') close();
  };

  return (
    <div ref={root} className={`ui-select${open ? ' is-open' : ''}${status ? ` is-${status}` : ''} ${className}`.trim()}>
      <button
        ref={button} type="button" role="combobox" data-value={value} aria-label={ariaLabel} aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? listId : undefined} aria-invalid={status === 'invalid' ? true : undefined} disabled={disabled}
        className="btn ui-select-btn" onClick={() => (open ? close() : openIt())}
        onKeyDown={(e) => { if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); openIt(); } }}
      >
        <span className={`ui-select-value${selected ? '' : ' is-placeholder'}`}>{selected ? selected.label : placeholder}</span>
        <i className="fa fa-chevron-down ui-select-caret" aria-hidden="true" />
      </button>
      {open && (
        <div className={`ui-select-pop${up ? ' is-up' : ''}`} onKeyDown={onKeys}>
          {showSearch && (
            <div className="ui-select-search">
              <i className="fa fa-search" aria-hidden="true" />
              <input ref={search} type="text" className="form-control" role="searchbox" aria-label={`Search ${ariaLabel}`} placeholder={searchPlaceholder} value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" />
            </div>
          )}
          <ul ref={list} id={listId} role="listbox" aria-label={ariaLabel} tabIndex={-1} className="ui-select-list">
            {shown.map((o, i) => (
              <li
                key={o.value} role="option" data-value={o.value} aria-selected={o.value === value}
                className={`ui-select-opt${i === active ? ' is-active' : ''}${o.value === value ? ' is-selected' : ''}`}
                onMouseEnter={() => setActive(i)} onClick={() => pick(o)}
              >
                <span>{o.label}</span>
                {o.value === value && <i className="fa fa-check" aria-hidden="true" />}
              </li>
            ))}
            {shown.length === 0 && <li className="ui-select-none" role="presentation">No matches</li>}
          </ul>
        </div>
      )}
    </div>
  );
}
