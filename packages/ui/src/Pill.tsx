export function Pill(props: { label: string; on: boolean; onClick(): void }) {
  return (
    <button type="button" className={`hm-pill${props.on ? ' on' : ''}`} aria-pressed={props.on} onClick={props.onClick}>
      {props.label}
    </button>
  );
}
