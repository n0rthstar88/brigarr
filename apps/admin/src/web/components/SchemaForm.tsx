import type { FieldValue, IndexerField } from '@brigarr/contracts';
import { useId } from 'react';

/** Placeholder of a private field Prowlarr or SABnzbd already has a value for. The value itself never reaches the page. */
export const SET_PLACEHOLDER = 'Set ✓ — type a new one to replace it';

export type FieldEdits = Record<string, FieldValue | undefined>;

function isSet(v: FieldValue): boolean {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && v.set === true;
}

/** Whether a field shows in this mode: advanced fields and ones without a clean control only in Advanced. */
export function fieldShows(f: IndexerField, advanced: boolean): boolean {
  return advanced || (!f.advanced && f.type !== 'other');
}

/**
 * A form rendered from a Prowlarr definition's fields, so new definitions work without a Brigarr update.
 * `values` holds only what was typed: an untouched field is absent (keeps what Prowlarr has); `onChange` gets the whole set.
 */
export function SchemaForm(props: { fields: IndexerField[]; values: FieldEdits; onChange(values: FieldEdits): void; advanced: boolean }) {
  const base = useId();
  const set = (name: string, value: FieldValue | undefined) => {
    const next = { ...props.values };
    if (value === undefined) delete next[name];
    else next[name] = value;
    props.onChange(next);
  };

  return (
    <div className="hm-form">
      {props.fields.filter((f) => fieldShows(f, props.advanced)).map((f) => {
        const id = `${base}-${f.name}`;
        const typed = props.values[f.name];
        const current = typed !== undefined ? typed : f.value;
        let control;
        if (f.type === 'checkbox') {
          control = <input id={id} type="checkbox" checked={current === true} onChange={(e) => set(f.name, e.target.checked)} />;
        } else if (f.type === 'select') {
          const options = f.options ?? [];
          control = (
            <select id={id} value={current === null || typeof current === 'object' ? '' : String(current)}
              onChange={(e) => set(f.name, options.find((o) => String(o.value) === e.target.value)?.value ?? e.target.value)}>
              {options.map((o) => <option key={String(o.value)} value={String(o.value)}>{o.label}</option>)}
            </select>
          );
        } else if (f.type === 'password') {
          // Never pre-filled: a stored key shows only as the placeholder; clearing a typed one keeps the stored one.
          control = (
            <input id={id} type="password" autoComplete="new-password" value={typeof typed === 'string' ? typed : ''}
              placeholder={isSet(f.value) ? SET_PLACEHOLDER : ''} onChange={(e) => set(f.name, e.target.value === '' ? undefined : e.target.value)} />
          );
        } else if (f.type === 'number') {
          control = (
            <input id={id} type="number" value={typeof current === 'number' ? current : ''}
              onChange={(e) => set(f.name, e.target.value === '' ? null : Number(e.target.value))} />
          );
        } else {
          control = (
            <input id={id} type="text" value={current === null || typeof current === 'object' ? '' : String(current)}
              onChange={(e) => set(f.name, e.target.value)} />
          );
        }
        return (
          <div key={f.name} className="hm-field">
            <label htmlFor={id}>{f.label}</label> {control}
          </div>
        );
      })}
    </div>
  );
}
