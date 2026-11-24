import { useUiVariant } from '../ui/variant';

/** A visible error line for a failed handler (instead of a console message and a spinner that never stops). */
export function ErrorBanner({ message, onClose }: { message: string; onClose?: () => void }) {
  const modern = useUiVariant() === 'modern';
  if (message.trim() === '') return null;
  if (modern) {
    return (
      <div className="ui-alert" role="alert">
        <i className="fa fa-exclamation-circle" aria-hidden="true" />
        <span className="ui-alert-text">{message}</span>
        {onClose && <button type="button" className="ui-alert-x" aria-label="Dismiss error" onClick={onClose}><span aria-hidden="true">&times;</span></button>}
      </div>
    );
  }
  return (
    <div className="alert alert-danger" role="alert">
      {message}
      {onClose && (
        <button type="button" className="close" aria-label="Dismiss error" onClick={onClose}>
          <span aria-hidden="true">&times;</span>
        </button>
      )}
    </div>
  );
}
