import { TargetSection, type Drive, type MovePlan, type MovePlanRow } from '@brigarr/contracts';
import { SectionPicker } from '@brigarr/ui';
import { useRef, useState } from 'react';
import { ConflictError, previewMove, startMove } from '../api';
import { TARGET_LABELS, formatBytes } from '../labels';
import { NOTE_HINT, SIMPLE_NOTE_HINT, SIMPLE_NOTE_LABEL, simpleFromTo, simpleMoveSentence } from '../simple/moves';
import { useViewMode } from '../view-mode';
import { runningItem, useHeld, useNavigate, useRunning } from '../running';
import { HeldNotice } from './Progress';

const NOTE_KEY = 'brigarr.snapshotNote';
export const NOTE_LABEL = 'Backup note: which snapshot covers this?';

/** The last backup note used. Storage can be blocked, so every access is guarded. */
export function lastNote(): string {
  try { return localStorage.getItem(NOTE_KEY) ?? ''; } catch { return ''; }
}
export function rememberNote(note: string): void {
  try { localStorage.setItem(NOTE_KEY, note); } catch { /* the note just isn't remembered */ }
}

export function MoveTable(props: { rows: MovePlanRow[]; simple?: boolean }) {
  return (
    <table className="hm-table">
      <thead><tr><th>Title</th><th>{props.simple ? 'From → to' : 'From → to (expected; the app may rename the folder)'}</th><th>Note</th></tr></thead>
      <tbody>
        {props.rows.map((r) => (
          <tr key={r.key} className={r.blocked ? 'hm-muted' : undefined}>
            <td>{r.title}</td>
            <td>{props.simple ? simpleFromTo(r) : <>{r.fromPath} → {r.toPath ?? '—'}</>}</td>
            <td>
              {r.warning ? <div className="hm-wa">{r.warning}</div> : null}
              {r.blocked ? <div className="hm-reason">{r.blocked}</div> : null}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function planSummary(plan: MovePlan): string {
  const blocked = plan.blocked > 0 ? `, ${plan.blocked} can't (see why below)` : '';
  return `${plan.movable} will move${blocked}. ${formatBytes(plan.totalBytes)}.`;
}

export function MoveDialog(props: {
  keys: string[];
  drives: Drive[];
  onClose(): void;
  onStarted(): void;
}) {
  const [section, setSection] = useState<TargetSection | 'keep'>('keep');
  const [drive, setDrive] = useState<Drive | ''>('');
  const [cross, setCross] = useState(false);
  const [note, setNote] = useState(lastNote);
  const [plan, setPlan] = useState<MovePlan | null>(null);
  const [loading, setLoading] = useState(false);
  const [starting, setStarting] = useState(false);
  const [problem, setProblem] = useState<{ message: string; conflict: boolean } | null>(null);
  const token = useRef(0);
  const simple = useViewMode().mode === 'simple';
  const [more, setMore] = useState(false);
  const { held, setHeld } = useHeld();
  const { refresh } = useRunning();
  const navigate = useNavigate();

  const request = () => ({
    keys: props.keys,
    ...(section !== 'keep' ? { section } : {}),
    ...(drive !== '' ? { drive } : {}),
    allowCrossDrive: cross,
  });
  const chosen = section !== 'keep' || drive !== '';

  /** Any change of choice makes the shown preview (and its fingerprint) stale. */
  function edit(fn: () => void) {
    token.current++;
    setPlan(null);
    setProblem(null);
    setLoading(false);
    fn();
  }

  async function preview() {
    const mine = ++token.current;
    setLoading(true);
    setProblem(null);
    setPlan(null);
    try {
      const next = await previewMove(request());
      if (token.current === mine) setPlan(next);
    } catch (e) {
      if (token.current === mine) setProblem({ message: e instanceof Error ? e.message : 'Could not preview the move.', conflict: false });
    } finally {
      if (token.current === mine) setLoading(false);
    }
  }

  async function start() {
    if (!plan) return;
    setStarting(true);
    setProblem(null);
    try {
      await startMove({ ...request(), fingerprint: plan.fingerprint, snapshotNote: note.trim() });
      rememberNote(note.trim());
      refresh();
      props.onStarted();
    } catch (e) {
      if (e instanceof ConflictError && e.running) {
        setHeld(e.running);
        return;
      }
      setProblem({ message: e instanceof Error ? e.message : 'Could not start the move.', conflict: e instanceof ConflictError && /Preview again/.test(e.message) });
    } finally {
      setStarting(false);
    }
  }

  return (
    <div className="hm-panel" role="dialog" aria-label="Move titles">
      <h3>{`Move ${props.keys.length} ${props.keys.length === 1 ? 'title' : 'titles'}`}</h3>
      <SectionPicker
        options={[{ id: 'keep', label: 'Keep its section' }, ...TargetSection.options.map((s) => ({ id: s, label: TARGET_LABELS[s] }))]}
        value={section}
        suggested={null}
        onPick={(id) => edit(() => setSection(id as TargetSection | 'keep'))}
      />
      {simple ? <p><button type="button" className="hm-pill" aria-expanded={more} onClick={() => setMore((m) => !m)}>More options</button></p> : null}
      {!simple || more ? (
        <>
      <p>
        <label>Drive{' '}
          <select className="hm-select" value={drive} onChange={(e) => edit(() => setDrive(e.target.value as Drive | ''))}>
            <option value="">Keep its drive</option>
            {props.drives.map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
        </label>
      </p>
      <p>
        <label>
          <input type="checkbox" checked={cross} onChange={(e) => edit(() => setCross(e.target.checked))} /> Allow copies to another drive
        </label>
      </p>
        </>
      ) : null}
      <button type="button" className="hm-btn" disabled={!chosen || loading || starting} onClick={() => void preview()}>Preview</button>{' '}
      <button type="button" className="hm-pill" onClick={props.onClose}>Cancel</button>
      {loading ? <p className="hm-muted">Working out the move…</p> : null}

      {plan ? (
        <div>
          <p>{simple ? simpleMoveSentence(plan) : planSummary(plan)}</p>
          <MoveTable rows={plan.rows} simple={simple} />
          {plan.movable > 0 ? (
            <p>
              <label>{simple ? SIMPLE_NOTE_LABEL : NOTE_LABEL}{' '}
                <input value={note} onChange={(e) => setNote(e.target.value)} />
              </label>
            </p>
          ) : null}
          {plan.movable > 0 ? (
            <button type="button" className="hm-btn" disabled={starting || loading || held !== null || note.trim() === ''} onClick={() => void start()}>
              {`Move ${plan.movable} ${plan.movable === 1 ? 'title' : 'titles'}`}
            </button>
          ) : null}
          {plan.movable > 0 && note.trim() === '' ? <p className="hm-muted">{simple ? SIMPLE_NOTE_HINT : NOTE_HINT}</p> : null}
        </div>
      ) : null}

      {held ? (
        <HeldNotice
          held={held}
          onShow={() => navigate(runningItem(held) ?? 'moves', held.kind === 'move' && held.id !== null ? { batchId: held.id } : undefined)}
        />
      ) : null}
      {problem ? (
        <div>
          <p className="hm-error">{problem.message}</p>
          {problem.conflict ? <button type="button" className="hm-btn" disabled={loading} onClick={() => void preview()}>Preview again</button> : null}
        </div>
      ) : null}
    </div>
  );
}
