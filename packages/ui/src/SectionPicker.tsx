export interface SectionOption {
  id: string;
  label: string;
}

/** One button per section. The current one is pressed; the suggested one is marked. */
export function SectionPicker(props: {
  options: SectionOption[];
  value: string | null;
  suggested: string | null;
  disabled?: boolean;
  onPick(id: string): void;
}) {
  return (
    <div className="hm-picker" role="group" aria-label="Section">
      {props.options.map((o) => (
        <button
          key={o.id}
          type="button"
          data-section={o.id}
          className={`hm-pill${props.value === o.id ? ' on' : ''}${props.suggested === o.id ? ' sug' : ''}`}
          aria-pressed={props.value === o.id}
          disabled={props.disabled}
          onClick={() => props.onPick(o.id)}
        >
          {o.label}
          {props.suggested === o.id ? <small> Suggested</small> : null}
        </button>
      ))}
    </div>
  );
}
