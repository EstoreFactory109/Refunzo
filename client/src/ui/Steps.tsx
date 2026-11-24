/** A step indicator for a short wizard: finished steps show a tick, the current one is marked `aria-current="step"`. `current` is 0-based. */
export function Steps({ steps, current }: { steps: string[]; current: number }) {
  return (
    <ol className="ui-steps" aria-label="Progress">
      {steps.map((s, i) => (
        <li key={s} className={`ui-step${i < current ? ' is-done' : ''}${i === current ? ' is-current' : ''}`} aria-current={i === current ? 'step' : undefined}>
          <span className="ui-step-dot">{i < current ? <i className="fa fa-check" aria-hidden="true" /> : i + 1}</span>
          <span className="ui-step-label">{s}</span>
        </li>
      ))}
    </ol>
  );
}
