const LABELS = ['Default', 'Red', 'Yellow', 'Green'];

/**
 * The row highlight picker (HighlightColor 0..3) as four small dots instead of a tiny colour <select>: the same four values, one click each.
 * A radio group for assistive technology; `label` names the group.
 */
export function ColorDots({ value, onChange, label = 'Colour' }: { value: number; onChange: (value: number) => void; label?: string }) {
  return (
    <span className="ui-dots" role="radiogroup" aria-label={label}>
      {LABELS.map((name, v) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} aria-label={`${label}: ${name}`} title={name}
          className={`btn ui-dot dot-${v}${value === v ? ' is-on' : ''}`} onClick={() => { if (value !== v) onChange(v); }} />
      ))}
    </span>
  );
}
