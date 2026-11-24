import { useEffect, useRef, useState } from 'react';

/** A small icon button that copies `text` to the clipboard and says so for a moment (a tick). Without clipboard access it does nothing visible. */
export function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setDone(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setDone(false), 1400);
    } catch { /* no clipboard permission: nothing to show */ }
  };
  return (
    <button type="button" className="ui-copy" aria-label={done ? 'Copied' : label} title={done ? 'Copied' : label} onClick={() => void copy()}>
      <i className={`fa ${done ? 'fa-check' : 'fa-copy'}`} aria-hidden="true" />
    </button>
  );
}
