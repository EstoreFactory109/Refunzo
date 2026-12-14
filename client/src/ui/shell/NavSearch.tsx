import { forwardRef, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router-dom';

/**
 * The sidebar's page search, ported from SellerQI (Components/Navigation/NavSearch.jsx): type what you are looking for (a page, a tab,
 * or what you want to do) and open it. Every typed word must match the entry's label or one of its keywords, exactly or with a few typos;
 * the entry's own name ranks above keyword-only matches. Results show 300 ms after typing; Enter opens the best match (or the one picked
 * with the arrow keys), Escape or a click outside closes the list.
 */
export interface SearchEntry {
  /** what the result is called */
  label: string;
  /** small grey text beside it: where it lives ("Page", "Integration tab") */
  hint?: string;
  /** where it goes; a `?tab=` opens the page on that tab */
  path: string;
  /** other words someone might type */
  keywords: string[];
}

const MAX_RESULTS = 8;
const DEBOUNCE_MS = 300;

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp: number[] = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const temp = dp[j];
      dp[j] = a[i - 1] === b[j - 1] ? prev : 1 + Math.min(prev, dp[j], dp[j - 1]);
      prev = temp;
    }
  }
  return dp[n];
}

/** How many typos a typed word of this length may have. Short words (abbreviations) must match exactly: fuzzy matching on them is noise. */
const maxEditDistance = (len: number) => (len <= 3 ? 0 : len <= 5 ? 1 : len <= 8 ? 2 : 3);

/** 0 = found as typed, 1..n = found with that many typos, -1 = not found */
function wordScoreInText(word: string, text: string): number {
  if (text.includes(word)) return 0;
  const maxDist = maxEditDistance(word.length);
  let best = Infinity;
  for (let start = 0; start < text.length; start++) {
    for (let len = Math.max(1, word.length - maxDist); len <= word.length + maxDist; len++) {
      if (start + len > text.length) break;
      const dist = levenshtein(word, text.slice(start, start + len));
      if (dist < best) best = dist;
    }
  }
  return best <= maxDist ? best : -1;
}

function bestScore(word: string, texts: string[]): number {
  let best = -1;
  for (const text of texts) {
    const sc = wordScoreInText(word, text);
    if (sc !== -1 && (best === -1 || sc < best)) best = sc;
  }
  return best;
}

/** null: no match. Lower is better (a whole-phrase match can take it under 0). */
function entryScore(entry: SearchEntry, words: string[]): number | null {
  const label = entry.label.toLowerCase();
  const keywords = entry.keywords.map((k) => k.toLowerCase());
  let total = 0;
  for (const word of words) {
    const labelScore = wordScoreInText(word, label);
    const keywordScore = bestScore(word, keywords);
    if (labelScore === -1 && keywordScore === -1) return null;
    total += labelScore === -1 ? keywordScore + 0.5 : keywordScore === -1 ? labelScore : Math.min(labelScore, keywordScore + 0.5);
  }
  const phrase = words.join(' ');
  if (words.length > 1 && (label.includes(phrase) || keywords.some((k) => k.includes(phrase)))) total -= 1;
  return total;
}

/** The best entries for what was typed, best first (at most 8). */
export function getMatches(entries: readonly SearchEntry[], query: string): SearchEntry[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return entries
    .map((entry, index) => ({ entry, index, score: entryScore(entry, words) }))
    .filter((m): m is { entry: SearchEntry; index: number; score: number } => m.score !== null)
    .sort((x, y) => x.score - y.score || x.index - y.index)
    .slice(0, MAX_RESULTS)
    .map((m) => m.entry);
}

export const NavSearch = forwardRef<HTMLInputElement, { entries: readonly SearchEntry[] }>(function NavSearch({ entries }, inputRef) {
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(''); // the query the list is showing (typed text, 300 ms later)
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const navigate = useNavigate();
  const rootRef = useRef<HTMLDivElement>(null);
  const listId = useId();

  useEffect(() => {
    const t = window.setTimeout(() => {
      setShown(query);
      setActiveIndex(-1);
      if (query.trim()) setOpen(true);
    }, DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [query]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => { if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, []);

  const matches = getMatches(entries, shown);
  const listOpen = open && shown.trim() !== '';

  const go = (entry: SearchEntry | undefined) => {
    if (!entry) return;
    navigate(entry.path);
    setQuery('');
    setShown('');
    setOpen(false);
    setActiveIndex(-1);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      // what is typed right now, not the 300 ms-old copy, so typing and pressing Enter at once still works
      go(listOpen && activeIndex >= 0 ? matches[activeIndex] : getMatches(entries, query)[0]);
    } else if (e.key === 'Escape') {
      setOpen(false);
      setActiveIndex(-1);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!listOpen || matches.length === 0) return;
      e.preventDefault();
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setActiveIndex((i) => (i + step + matches.length) % matches.length);
    }
  };

  return (
    <div className="rf-navsearch" ref={rootRef}>
      <div className="rf-navsearch-box">
        <button type="button" className="rf-navsearch-icon" tabIndex={-1} aria-hidden="true" onClick={() => go(getMatches(entries, query)[0])}>
          <i className="ki-outline ki-magnifier" />
        </button>
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-label="Search pages"
          aria-autocomplete="list"
          aria-expanded={listOpen}
          aria-controls={listId}
          aria-activedescendant={listOpen && activeIndex >= 0 ? `${listId}-${activeIndex}` : undefined}
          autoComplete="off"
          value={query}
          placeholder="Search pages, tabs, settings..."
          onChange={(e) => setQuery(e.target.value)}
          onFocus={() => { if (query.trim()) setOpen(true); }}
          onKeyDown={onKeyDown}
        />
      </div>
      {listOpen && (
        <div className="rf-navsearch-pop">
          {matches.length === 0 ? (
            <div className="rf-navsearch-empty" role="status">Nothing matches that. Try another word.</div>
          ) : (
            <ul id={listId} role="listbox" aria-label="Search results">
              {matches.map((m, i) => (
                <li
                  key={`${m.label}|${m.path}`}
                  id={`${listId}-${i}`}
                  role="option"
                  aria-selected={i === activeIndex}
                  className={i === activeIndex ? 'is-active' : undefined}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => setActiveIndex(i)}
                  onClick={() => go(m)}
                >
                  <span className="rf-navsearch-label">{m.label}</span>
                  {m.hint && <span className="rf-navsearch-hint"> · {m.hint}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
});
