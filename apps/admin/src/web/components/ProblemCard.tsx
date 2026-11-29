import type { DeletePreview, FixId, FixPreview, Problem } from '@brigarr/contracts';
import { useEffect, useRef, useState } from 'react';
import { ConflictError, applyFix, deleteProblemFiles, dismissProblem, getDeletePreview, previewFix, undismissProblem } from '../api';
import { CHANGED_TEXT, evidenceLines, sizeLine } from '../simple/problems';

interface Props {
  problem: Problem;
  simple: boolean;
  /** Reload the list (after any change or a "changed" answer). */
  onChanged(): void;
  onNavigate?(id: string): void;
}

/** The same rule as the server: spaces and capitals don't matter ("5b" = "5 B"). */
const sameSize = (a: string, b: string): boolean => a.replace(/\s+/g, '').toLowerCase() === b.replace(/\s+/g, '').toLowerCase();

const errText = (e: unknown): string =>
  e instanceof ConflictError && e.message === 'changed' ? CHANGED_TEXT : e instanceof Error ? e.message : 'Could not do that.';

/** One problem: what's wrong, the evidence, the fixes (preview first), "This is fine" and, when allowed, "Delete these files…". */
export function ProblemCard({ problem: p, simple, onChanged, onNavigate }: Props) {
  const [preview, setPreview] = useState<(FixPreview & { targetIndex: number }) | null>(null);
  const [choice, setChoice] = useState<number | null>(null);
  const [del, setDel] = useState<DeletePreview | null>(null);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Which button is waiting for its preview (the re-check can take a few seconds). */
  const [loading, setLoading] = useState<string | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => { if (preview || del) panel.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' }); }, [preview, del]);

  async function act(f: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await f();
      setPreview(null);
      setDel(null);
      onChanged();
    } catch (e) {
      setError(errText(e));
      if (e instanceof ConflictError && e.message === 'changed') { setPreview(null); setDel(null); onChanged(); }
    } finally {
      setBusy(false);
    }
  }

  async function startFix(fix: FixId, targetIndex: number) {
    setError(null);
    setChoice(null);
    setDel(null);
    setLoading(`${fix}-${targetIndex}`);
    try {
      setPreview({ ...(await previewFix(p.id, fix, targetIndex)), targetIndex });
    } catch (e) {
      setError(errText(e));
      if (e instanceof ConflictError && e.message === 'changed') onChanged();
    } finally {
      setLoading(null);
    }
  }

  async function startDelete() {
    setError(null);
    setTyped('');
    setPreview(null);
    setLoading('delete');
    try {
      setDel(await getDeletePreview(p.id));
    } catch (e) {
      setError(errText(e));
      if (e instanceof ConflictError && e.message === 'changed') onChanged();
    } finally {
      setLoading(null);
    }
  }

  const sameIdIndex = (i: number) => p.fixes.slice(0, i).filter((f) => f.id === p.fixes[i]!.id).length;
  const lines = evidenceLines(p, simple);
  const needsChoice = preview?.choices !== undefined;

  return (
    <section className="hm-panel" aria-label={p.title}>
      <h3>{p.summary}</h3>
      <p><strong>{p.title}</strong>{p.reopened ? <span className="hm-pill"> Reopened: something changed</span> : null}</p>
      <p>{p.why}</p>
      {lines.length ? <ul className="hm-muted">{lines.map((l) => <li key={l}>{l}</li>)}</ul> : null}
      {p.manualSteps.length ? <ol>{p.manualSteps.map((s) => <li key={s}>{s}</li>)}</ol> : null}
      {p.link && p.state === 'open' ? <p><a className="hm-btn" href={p.link.href}>{p.link.label}</a></p> : null}
      {p.note ? <p className="hm-banner" role="status">{p.note}</p> : null}
      {p.state === 'dismissed' ? <p className="hm-muted">Marked fine by {p.dismissedBy ?? 'someone'}{p.dismissNote ? `: ${p.dismissNote}` : ''}</p> : null}
      {error ? <p className="hm-error" role="alert">{error}</p> : null}

      {p.state === 'open' ? (
        <div>
          {p.fixes.map((f, i) => (
            <button key={`${f.id}-${i}`} type="button" className="hm-btn" disabled={busy || loading !== null} onClick={() => void startFix(f.id, sameIdIndex(i))}>
              {loading === `${f.id}-${sameIdIndex(i)}` ? 'Checking…' : f.label}
            </button>
          ))}
          {p.subject === 'backfill' && onNavigate ? <button type="button" className="hm-btn" onClick={() => onNavigate('moves')}>Open Moves</button> : null}
          {p.deletable.length ? <button type="button" className="hm-pill" disabled={busy || loading !== null} onClick={() => void startDelete()}>{loading === 'delete' ? 'Checking…' : 'Delete these files…'}</button> : null}
          <button type="button" className="hm-pill" disabled={busy} onClick={() => void act(() => dismissProblem(p.id))}>This is fine</button>
        </div>
      ) : null}
      {p.state === 'dismissed' ? <button type="button" className="hm-pill" disabled={busy} onClick={() => void act(() => undismissProblem(p.id))}>Show again</button> : null}

      {preview ? (
        <div className="hm-banner" ref={panel}>
          <p>{simple ? 'This is what Brigarr will do:' : `Preview (${preview.touches.join(', ')}):`}</p>
          <ul>{preview.steps.map((s) => <li key={s}>{s}</li>)}</ul>
          {needsChoice ? (
            <fieldset>
              <legend>Which title is it?</legend>
              {preview.choices!.map((c, i) => (
                <label key={c}><input type="radio" name={`choice-${p.id}`} checked={choice === i} onChange={() => setChoice(i)} /> {c}</label>
              ))}
            </fieldset>
          ) : null}
          <button type="button" className="hm-btn" disabled={busy || (needsChoice && choice === null)}
            onClick={() => void act(() => applyFix(p.id, { fix: preview.fix, fingerprint: preview.fingerprint, targetIndex: preview.targetIndex, ...(choice !== null ? { choice } : {}) }))}>
            Apply
          </button>{' '}
          <button type="button" className="hm-pill" onClick={() => setPreview(null)}>Cancel</button>
        </div>
      ) : null}

      {del ? (
        <div className="hm-panel" role="dialog" aria-label="Delete these files" ref={panel}>
          <p className="hm-error">{del.warning}</p>
          <ul>{del.files.map((f) => <li key={f.path}><span>{f.path}</span> <span className="hm-muted">{sizeLine(f.bytes)}</span></li>)}</ul>
          <p>Total: {del.totalText}</p>
          <label>
            Type {del.totalText} to confirm
            <input type="text" value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus
              onKeyDown={(e) => { if (e.key === 'Enter' && sameSize(typed, del.totalText) && !busy) void act(() => deleteProblemFiles(p.id, { fingerprint: del.fingerprint, confirm: typed.trim() })); }} />
          </label>
          {typed.trim() && !sameSize(typed, del.totalText) ? <p className="hm-muted">That doesn't match {del.totalText} yet.</p> : null}
          <button type="button" className="hm-btn" disabled={busy || !sameSize(typed, del.totalText)}
            onClick={() => void act(() => deleteProblemFiles(p.id, { fingerprint: del.fingerprint, confirm: typed.trim() }))}>
            {busy ? 'Deleting…' : `Delete ${del.files.length} file${del.files.length === 1 ? '' : 's'}`}
          </button>{' '}
          <button type="button" className="hm-pill" onClick={() => setDel(null)}>Cancel</button>
        </div>
      ) : null}
    </section>
  );
}
