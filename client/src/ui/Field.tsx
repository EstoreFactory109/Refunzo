import type { ReactNode } from 'react';

/** A form row: small caps label, the control, an optional hint and an error line (shown under the control). */
export function Field({ label, htmlFor, hint, error, children }: { label: string; htmlFor?: string; hint?: ReactNode; error?: ReactNode; children: ReactNode }) {
  return (
    <div className="ui-fieldrow">
      <label className="ui-label" htmlFor={htmlFor}>{label}</label>
      {children}
      {hint && !error && <div className="ui-hint">{hint}</div>}
      {error && <div className="ui-error" role="alert">{error}</div>}
    </div>
  );
}
