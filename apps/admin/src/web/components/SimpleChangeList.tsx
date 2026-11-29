import { OFFLINE_TEXT } from '../poll';
import { simpleCurrentLine, simplePlanLines } from '../simple/plan';
import { useApplyFlow, type ChangeListProps } from './ChangeList';

/** A status tile: ✓ (ok), ! (needs you) or ✗ (failed), with a spoken label. */
export function Tile(props: { tone: 'ok' | 'wa' | 'bad'; label: string }) {
  const mark = props.tone === 'ok' ? '✓' : props.tone === 'wa' ? '!' : '✗';
  return <span className={`hm-tile ${props.tone}`} role="img" aria-label={props.label}>{mark}</span>;
}

/** The change list in plain words; same confirm / apply / poll behaviour as ChangeList. */
export function SimpleChangeList(props: ChangeListProps) {
  const { plan } = props;
  const { confirming, setConfirming, busy, run, problem, offline, n, runId, apply, previewAgain, held, progress, heldNotice, applied } = useApplyFlow(props);
  const lines = simplePlanLines(plan);

  return (
    <div className="hm-panel">
      <h3>What will change</h3>
      {lines.length === 0 ? <p className="hm-muted">Nothing to change.</p> : null}
      {lines.map((l) => (
        <div key={l.key} className="hm-simple-line" data-line={l.key}>
          <Tile tone={l.tone === 'ok' ? 'ok' : 'wa'} label={l.tone === 'ok' ? 'will change' : "can't be done yet"} />
          <span>{l.text}</span>
          {run && l.changeIds.every((id) => run.done.includes(id)) ? <span className="hm-pill on">Done</span> : null}
        </div>
      ))}
      {plan.manualSteps.length > 0 ? (
        <div data-testid="manual-steps">
          <h4>First make these folders on your media drives (owner 1000:1000):</h4>
          <ol>{plan.manualSteps.map((s) => <li key={s}>{s}</li>)}</ol>
        </div>
      ) : null}
      {plan.notes.map((s) => <p key={s} className="hm-muted">{s}</p>)}

      {run ? (
        <div>
          {run.backups.length > 0 ? <p>Backed up your apps first ✓</p> : null}
          {run.status === 'running' ? (offline ? <div className="hm-banner" role="status">{OFFLINE_TEXT}</div> : progress(simpleCurrentLine(plan, run.done))) : null}
          {run.status === 'done' ? <p className="hm-ok">All done.</p> : null}
          {run.failed ? (
            <>
              <p className="hm-error">{run.failed.message}</p>
              <p>{`Nothing after this was changed.${run.backups.length > 0 ? ` The backup is ${run.backups.map((b) => b.name).join(', ')}.` : ''}`}</p>
            </>
          ) : null}
        </div>
      ) : null}

      {heldNotice}
      {problem ? (
        <div>
          <p className="hm-error">{problem.message}</p>
          {problem.conflict ? <button type="button" className="hm-btn" onClick={previewAgain}>Preview again</button> : null}
        </div>
      ) : null}

      {confirming ? (
        <div className="hm-panel">
          <p>Brigarr backs up first. If anything goes wrong it stops and nothing after it changes.</p>
          <button type="button" className="hm-btn" disabled={busy || props.loading === true} onClick={() => void apply()}>Yes, apply</button>{' '}
          <button type="button" className="hm-pill" disabled={busy} onClick={() => setConfirming(false)}>Cancel</button>
        </div>
      ) : (
        <button type="button" className="hm-btn" disabled={n === 0 || runId !== null || held !== null || props.loading === true || applied} onClick={() => setConfirming(true)}>
          {`Apply ${n} ${n === 1 ? 'change' : 'changes'}`}
        </button>
      )}
    </div>
  );
}
