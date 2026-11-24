import type { ButtonHTMLAttributes, ReactNode } from 'react';

/**
 * A button that shows work in progress: while `busy` it is disabled, marked `aria-busy`, and a small ring sits in front of the label (the label stays, so the
 * button does not change width and its accessible name stays the same). `busyText` replaces the label while busy when a different wording is wanted.
 */
export function BusyButton({ busy = false, busyText, children, className = 'btn btn-primary', disabled, type = 'button', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { busy?: boolean; busyText?: ReactNode }) {
  return (
    <button {...rest} type={type} className={className} disabled={disabled || busy} aria-busy={busy || undefined}>
      {busy && <span className="ui-btn-spin" aria-hidden="true" />}
      {busy && busyText !== undefined ? busyText : children}
    </button>
  );
}
