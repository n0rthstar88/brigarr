import type { ChangePlan, Indexer, IndexerDefinition, IndexerField, IndexerHealth, IndexerInput, SettingsEdit, SettingsTestResult } from '@brigarr/contracts';
import { useEffect, useMemo, useState } from 'react';
import { getIndexerDefinitions, getIndexers, previewSettings, testSettings } from '../../api';
import { SchemaForm, type FieldEdits } from '../../components/SchemaForm';
import { useViewMode } from '../../view-mode';
import { SettingsChange, TestResult, useTestGate } from './shared';

/** Phase 8c: Prowlarr's indexers. Prowlarr pushes them on to Sonarr and Radarr, so every change backs up all three. */

const BACKUP_WHAT = 'Prowlarr, Sonarr and Radarr';

interface Editing { id?: number; definition: string; name: string; enabled: boolean; fields: IndexerField[] }

function time(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function status(ix: Indexer, h: IndexerHealth | undefined): { bad: boolean; text: string } {
  if (!ix.enabled) return { bad: false, text: 'Turned off' };
  if (h?.disabledTill) {
    const since = h.mostRecentFailure ?? h.disabledTill;
    return { bad: true, text: `Failing since ${time(since)} — Prowlarr paused it until ${time(h.disabledTill)}` };
  }
  return { bad: false, text: 'Working' };
}

function Editor(props: { editing: Editing; onCancel(): void; onSave(edit: SettingsEdit): void }) {
  const { mode } = useViewMode();
  const advanced = mode === 'advanced';
  const { editing } = props;
  const [name, setName] = useState(editing.name);
  const [values, setValues] = useState<FieldEdits>({});
  const input: IndexerInput = { ...(editing.id !== undefined ? { id: editing.id } : {}), definition: editing.definition, name, enabled: editing.enabled, values };
  const gate = useTestGate(input);
  const edit: SettingsEdit = editing.id !== undefined
    ? { kind: 'indexer', op: 'update', id: editing.id, input }
    : { kind: 'indexer', op: 'add', input };
  return (
    <div className="hm-panel" aria-label={editing.id !== undefined ? `Edit ${editing.name}` : 'Add indexer'}>
      <h4>{editing.id !== undefined ? `Fix ${editing.name}` : `Add ${editing.name}`}</h4>
      <div className="hm-field">
        <label htmlFor="ix-name">Name</label> <input id="ix-name" type="text" value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <SchemaForm fields={editing.fields} values={values} onChange={setValues} advanced={advanced} />
      <TestResult result={gate.result} okText="Test passed. Save is on." />
      <button type="button" className="hm-pill" disabled={gate.testing} onClick={() => void gate.run((i) => testSettings('indexer', i))}>
        {gate.testing ? 'Testing…' : 'Test'}
      </button>{' '}
      <button type="button" className="hm-btn" disabled={!gate.passed} onClick={() => props.onSave(edit)}>Save</button>{' '}
      {advanced ? <><button type="button" className="hm-pill" onClick={() => props.onSave({ ...edit, force: true } as SettingsEdit)}>Save anyway</button>{' '}</> : null}
      <button type="button" className="hm-pill" onClick={props.onCancel}>Cancel</button>
      {!gate.passed ? <p className="hm-muted">{advanced ? 'Save turns on after a passing Test with these values.' : 'Press Test first. Save turns on when the test passes.'}</p> : null}
    </div>
  );
}

function AddPicker(props: { onPick(d: IndexerDefinition): void; onCancel(): void }) {
  const { mode } = useViewMode();
  const advanced = mode === 'advanced';
  const [defs, setDefs] = useState<IndexerDefinition[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  useEffect(() => {
    getIndexerDefinitions().then((d) => setDefs(d.definitions), (e: unknown) => setError(e instanceof Error ? e.message : 'Could not load the indexer list.'));
  }, []);
  const shown = useMemo(() => {
    if (!defs) return [];
    const match = (d: IndexerDefinition) => d.name.toLowerCase().includes(q.trim().toLowerCase());
    const usenet = defs.filter((d) => d.protocol === 'usenet' && match(d));
    const torrent = advanced ? defs.filter((d) => d.protocol === 'torrent' && match(d)) : [];
    return [...usenet, ...torrent];
  }, [defs, q, advanced]);
  return (
    <div className="hm-panel">
      <h4>Add indexer</h4>
      {error ? <p className="hm-error" role="alert">{error}</p> : null}
      {defs === null && !error ? <p className="hm-muted">Loading…</p> : null}
      {defs ? (
        <>
          <div className="hm-field">
            <label htmlFor="ix-search">Search</label> <input id="ix-search" type="search" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <select aria-label="Indexer to add" size={8} value="" onChange={(e) => {
            const d = shown.find((x) => x.definition === e.target.value);
            if (d) props.onPick(d);
          }}>
            {shown.map((d) => <option key={d.definition} value={d.definition}>{d.protocol === 'torrent' ? `${d.name} (torrent)` : d.name}</option>)}
          </select>
          {shown.length === 0 ? <p className="hm-muted">No indexer matches.</p> : null}
        </>
      ) : null}
      <button type="button" className="hm-pill" onClick={props.onCancel}>Cancel</button>
    </div>
  );
}

export function IndexersTab() {
  const { mode } = useViewMode();
  const [list, setList] = useState<Indexer[] | null>(null);
  const [health, setHealth] = useState<IndexerHealth[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [adding, setAdding] = useState(false);
  const [change, setChange] = useState<{ edit: SettingsEdit; plan: ChangePlan } | null>(null);
  const [removing, setRemoving] = useState<Indexer | null>(null);
  const [tests, setTests] = useState<Record<number, SettingsTestResult | 'testing'>>({});

  function load() {
    getIndexers().then((r) => { setList(r.list); setHealth(r.health); setError(null); },
      (e: unknown) => setError(e instanceof Error ? e.message : 'Could not load the indexers.'));
  }
  useEffect(load, []);

  async function preview(edit: SettingsEdit) {
    setError(null);
    try {
      setChange({ edit, plan: await previewSettings(edit) });
      setEditing(null); setAdding(false); setRemoving(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not preview that change.');
    }
  }

  async function test(ix: Indexer) {
    setTests((t) => ({ ...t, [ix.id]: 'testing' }));
    let r: SettingsTestResult;
    try { r = await testSettings('indexer', { id: ix.id, definition: ix.definition, name: ix.name, enabled: ix.enabled, values: {} }); }
    catch (e) { r = { ok: false, message: e instanceof Error ? e.message : 'the test could not run' }; }
    setTests((t) => ({ ...t, [ix.id]: r }));
  }

  const open = (ix: Indexer) => { setChange(null); setAdding(false); setEditing({ id: ix.id, definition: ix.definition, name: ix.name, enabled: ix.enabled, fields: ix.fields }); };

  return (
    <div className="hm-panel">
      <h3>Indexers</h3>
      <p className="hm-muted">{mode === 'simple'
        ? 'Indexers are the sites Brigarr searches for downloads. Prowlarr hands them to Sonarr and Radarr for you.'
        : 'Prowlarr sends these to Sonarr and Radarr for you. Brigarr never tests on a schedule (indexers cap daily hits).'}</p>
      {error ? <p className="hm-error" role="alert">{error}</p> : null}
      {list === null && !error ? <p className="hm-muted">Loading…</p> : null}
      {list ? (
        <>
          <div>
            <button type="button" className="hm-pill" disabled={list.length === 0} onClick={() => list.filter((i) => i.enabled).forEach((i) => void test(i))}>Test all</button>{' '}
            <button type="button" className="hm-btn" onClick={() => { setEditing(null); setChange(null); setAdding(true); }}>+ Add indexer</button>
          </div>
          {list.length === 0 ? <p className="hm-muted">No indexers yet.</p> : null}
          <ul className="hm-list">
            {list.map((ix) => {
              const s = status(ix, health.find((h) => h.indexerId === ix.id));
              const t = tests[ix.id];
              return (
                <li key={ix.id} data-indexer={ix.id} className={s.bad ? 'hm-row-bad' : undefined}>
                  <strong>{ix.name}</strong>{' '}
                  <span className={s.bad ? 'hm-error' : 'hm-muted'}>{s.text}</span>
                  {t === 'testing' ? <span className="hm-muted"> · testing…</span> : null}
                  {t && t !== 'testing' ? <span className={t.ok ? 'hm-ok' : 'hm-error'}>{t.ok ? ' · test passed just now' : ` · test failed: ${t.message ?? 'no reason given'}`}</span> : null}
                  <div>
                    {s.bad
                      ? <button type="button" className="hm-btn" onClick={() => open(ix)}>Fix</button>
                      : <>
                          <button type="button" className="hm-pill" aria-label={`Test ${ix.name}`} disabled={t === 'testing' || !ix.enabled} onClick={() => void test(ix)}>Test</button>{' '}
                          <button type="button" className="hm-pill" onClick={() => open(ix)}>Edit</button>
                        </>}{' '}
                    <button type="button" className="hm-pill" onClick={() => void preview({ kind: 'indexer', op: ix.enabled ? 'disable' : 'enable', id: ix.id })}>
                      {ix.enabled ? 'Turn off' : 'Turn on'}
                    </button>{' '}
                    <button type="button" className="hm-pill" onClick={() => setRemoving(ix)}>Remove</button>
                  </div>
                  {removing?.id === ix.id ? (
                    <div className="hm-panel">
                      <p>{`Remove ${ix.name}? Prowlarr will also remove it from Sonarr and Radarr.`}</p>
                      <button type="button" className="hm-btn" onClick={() => void preview({ kind: 'indexer', op: 'remove', id: ix.id })}>{`Yes, remove ${ix.name}`}</button>{' '}
                      <button type="button" className="hm-pill" onClick={() => setRemoving(null)}>Cancel</button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </>
      ) : null}
      {adding ? <AddPicker onCancel={() => setAdding(false)} onPick={(d) => { setAdding(false); setEditing({ definition: d.definition, name: d.name, enabled: true, fields: d.fields }); }} /> : null}
      {editing ? <Editor key={`${editing.id ?? 'new'}:${editing.definition}`} editing={editing} onCancel={() => setEditing(null)} onSave={(e) => void preview(e)} /> : null}
      {change ? (
        <SettingsChange edit={change.edit} plan={change.plan} backupWhat={BACKUP_WHAT}
          onPlan={(plan) => setChange((c) => (c ? { ...c, plan } : c))} onDone={load} onClose={() => { setChange(null); load(); }} />
      ) : null}
    </div>
  );
}
