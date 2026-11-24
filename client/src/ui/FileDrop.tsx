import { useState, type DragEvent } from 'react';

/**
 * A file chooser: a click-or-drop area (the real <input type="file"> inside a <label>, named by `label`), or - once `chosen` holds a file name - that name as a chip with a Remove
 * button. `chosen` is "" for pickers that act at once on the selection (they reset the input by changing `inputKey`). `hint` is the accepted-types text.
 */
export function FileDrop({ label, accept, multiple = false, chosen = '', hint, onFiles, onRemove, inputKey, disabled = false }: {
  label: string; accept?: string; multiple?: boolean; chosen?: string; hint?: string; onFiles: (files: FileList | null) => void; onRemove?: () => void; inputKey?: string | number; disabled?: boolean;
}) {
  const [over, setOver] = useState(false);
  if (chosen !== '') {
    return (
      <div className="ui-file-chosen">
        <span className="ui-chip tone-plain"><i className="fa fa-paperclip" aria-hidden="true" /> {chosen}</span>
        {onRemove && <button type="button" className="btn btn-sm" onClick={onRemove}>Remove</button>}
      </div>
    );
  }
  const drop = (e: DragEvent) => { e.preventDefault(); setOver(false); if (!disabled) onFiles(e.dataTransfer.files); };
  return (
    <label className={`ui-dropzone${over ? ' is-over' : ''}${disabled ? ' is-disabled' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={drop}>
      <i className="fa fa-cloud-upload-alt" aria-hidden="true" />
      <span>Click to choose {multiple ? 'files' : 'a file'} or drop {multiple ? 'them' : 'it'} here{hint && <> <small style={{ color: 'var(--faint)' }}>({hint})</small></>}</span>
      <input key={inputKey} type="file" aria-label={label} accept={accept} multiple={multiple} disabled={disabled} onChange={(e) => onFiles(e.target.files)} />
    </label>
  );
}
