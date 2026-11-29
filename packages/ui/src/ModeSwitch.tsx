import type { KeyboardEvent } from 'react';

type Mode = 'simple' | 'advanced';
const OPTIONS: Array<{ id: Mode; label: string }> = [
  { id: 'simple', label: 'Simple' },
  { id: 'advanced', label: 'Advanced' },
];

/** Two-option switch between plain wording and full detail. */
export function ModeSwitch(props: { mode: Mode; onChange(m: Mode): void }) {
  function key(e: KeyboardEvent<HTMLButtonElement>) {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    const next = props.mode === 'simple' ? 'advanced' : 'simple';
    props.onChange(next);
    const group = e.currentTarget.parentElement;
    (group?.querySelector<HTMLButtonElement>(`[data-mode="${next}"]`))?.focus();
  }
  return (
    <div className="hm-mode" role="radiogroup" aria-label="View">
      {OPTIONS.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          data-mode={o.id}
          aria-checked={props.mode === o.id}
          tabIndex={props.mode === o.id ? 0 : -1}
          className={props.mode === o.id ? 'on' : undefined}
          onClick={() => props.onChange(o.id)}
          onKeyDown={key}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
