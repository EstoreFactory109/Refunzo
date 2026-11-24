import { useState, type ChangeEventHandler } from 'react';

/** A password field with a lock icon and a show / hide button (labelled "Show password" / "Hide password"). Pass the validation classes through `className`. */
export function PasswordInput({ id, value, onChange, placeholder, autoComplete, className = '', disabled = false }: {
  id?: string; value: string; onChange: ChangeEventHandler<HTMLInputElement>; placeholder?: string; autoComplete?: string; className?: string; disabled?: boolean;
}) {
  const [shown, setShown] = useState(false);
  return (
    <div className="ui-input-icon">
      <i className="fa fa-lock ui-lead" aria-hidden="true" />
      <input id={id} type={shown ? 'text' : 'password'} className={`form-control${className}`} placeholder={placeholder} autoComplete={autoComplete} value={value} onChange={onChange} disabled={disabled} />
      <button type="button" className="btn peek" aria-label={shown ? 'Hide password' : 'Show password'} onClick={() => setShown((s) => !s)} disabled={disabled}>
        <i className={`fa ${shown ? 'fa-eye-slash' : 'fa-eye'}`} aria-hidden="true" />
      </button>
    </div>
  );
}
