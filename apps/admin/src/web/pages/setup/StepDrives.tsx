import { useState } from 'react';
import { STEP_LEDE, STEP_TITLE } from './copy';
import { StepShell } from './Setup';

export interface PathResult { app: string; drive: string; ok: boolean; fix: string | null }
export interface DrivesApi {
  checkDrives(drives: string[]): Promise<{ results: PathResult[] }>;
  step(id: 'drives', values: { drives: string[]; defaultDrive: string }): Promise<{ ok: true; warning?: string }>;
}

const nextName = (have: string[]) => { for (let i = 2; i < 99; i++) if (!have.includes(`data${i}`)) return `data${i}`; return 'data99'; };

/** Step 5: which drives hold media; every app must see each at /<drive>/Media-Server (James: matching paths). */
export function StepDrives(props: { api: DrivesApi; initial?: string[]; onDone(): void }) {
  const [drives, setDrives] = useState<string[]>(props.initial?.length ? props.initial : ['data']);
  const [def, setDef] = useState(drives[drives.length - 1]!);
  const [results, setResults] = useState<PathResult[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fixes = (results ?? []).filter((r) => !r.ok);
  const ready = results !== null && fixes.length === 0;
  const reason = results === null ? 'Check the folders first.' : 'Turns on when every app sees every drive.';

  async function check() {
    setBusy(true); setError(null);
    try { setResults((await props.api.checkDrives(drives)).results); } catch (e) { setError(e instanceof Error ? e.message : 'Could not check.'); } finally { setBusy(false); }
  }
  async function save() {
    setBusy(true); setError(null);
    try { await props.api.step('drives', { drives, defaultDrive: drives.includes(def) ? def : drives[0]! }); props.onDone(); } catch (e) { setError(e instanceof Error ? e.message : 'Could not save.'); } finally { setBusy(false); }
  }

  return (
    <StepShell title={STEP_TITLE.drives} lede={STEP_LEDE.drives} canContinue={ready} reason={reason} continueLabel="Save drives" busy={busy} onContinue={() => void save()}>
      <p className="hm-muted">Each drive is mounted in every app at <code>/data</code>, <code>/data2</code>… with its media under <code>Media-Server</code>.</p>
      <ul className="hm-list">
        {drives.map((d) => (
          <li key={d} className="hm-check">
            <code>{`/${d}/Media-Server`}</code>
            <label><input type="radio" name="default-drive" checked={def === d} onChange={() => setDef(d)} /> new titles go here</label>
            {drives.length > 1 ? <button type="button" className="hm-pill" onClick={() => { setDrives(drives.filter((x) => x !== d)); setResults(null); }}>Remove</button> : null}
          </li>
        ))}
      </ul>
      <p>
        <button type="button" className="hm-pill" onClick={() => { setDrives([...drives, nextName(drives)]); setResults(null); }}>+ Add a drive</button>{' '}
        <button type="button" className="hm-pill" disabled={busy} onClick={() => void check()}>Check the folders</button>
      </p>
      {results && fixes.length === 0 ? <p className="hm-ok">Every app sees every drive ✓</p> : null}
      {fixes.map((f) => <pre key={`${f.app}-${f.drive}`} className="hm-fix">{f.fix}</pre>)}
      {error ? <p className="hm-error" role="alert">{error}</p> : null}
    </StepShell>
  );
}
