import type { BatchStep, LockState, MoveBatch } from '@brigarr/contracts';
import { useViewMode } from '../view-mode';

const STEP_SHORT: Record<BatchStep['name'], string> = {
  backup: 'Back up', 'save-watch': 'Save history', move: 'Move', rescan: 'Rescan', restore: 'Put history back', verify: 'Check',
};
/** The current step as it reads inside a sentence. */
const STEP_DOING: Record<BatchStep['name'], string> = {
  backup: 'backing up', 'save-watch': 'saving watch history', move: 'moving files', rescan: 'Jellyfin rescanning',
  restore: 'putting watch history back', verify: 'checking watch history',
};
const STEP_LINE: Record<BatchStep['name'], string> = {
  backup: 'Backing up your apps.',
  'save-watch': 'Saving watch history.',
  move: 'Moving the files.',
  rescan: 'Jellyfin is rescanning. This can take a few minutes.',
  restore: 'Putting watch history back.',
  verify: 'Checking watch history.',
};
const STEP_ORDER: BatchStep['name'][] = ['backup', 'save-watch', 'move', 'rescan', 'restore', 'verify'];

const stepClass = (s: BatchStep['status']) => (s === 'ok' ? 'd' : s === 'running' ? 'n' : s === 'failed' ? 'f' : '');

export function BatchProgress(props: { batch: MoveBatch }) {
  const b = props.batch;
  const simple = useViewMode().mode === 'simple';
  const done = b.steps.filter((s) => s.status === 'ok').length;
  const current = b.steps.find((s) => s.status === 'running');
  const moved = b.titles.length === 1 ? `Moved ${b.titles[0]}` : `Moved ${b.titles.length} titles`;
  return (
    <div className="hm-batch-progress">
      <progress className="hm-progress" max={b.steps.length} value={done} aria-label={`Batch ${b.id}: ${done} of ${b.steps.length} steps done`} />
      <div className="hm-steps">
        {b.steps.map((s) => (
          <span key={s.name} className={stepClass(s.status)} aria-label={`${STEP_SHORT[s.name]}: ${s.status}`}>{STEP_SHORT[s.name]}</span>
        ))}
      </div>
      {current ? <p className="hm-muted">{STEP_LINE[current.name]}</p> : null}
      {simple && b.status !== 'running' && b.watch ? (
        <>
          <p className={b.watch.missing.length === 0 ? 'hm-ok' : undefined}>
            {`${moved}. Watch history: ${b.watch.restored} of ${b.watch.saved} put back${b.watch.missing.length === 0 ? ' ✓' : ''}`}
          </p>
          {b.watch.missing.length > 0 ? <p className="hm-wa">{`! ${b.watch.missing.length} ${b.watch.missing.length === 1 ? 'entry' : 'entries'} could not be put back`}</p> : null}
        </>
      ) : null}
      {simple && b.status === 'done' && !b.watch ? <p className="hm-ok">{`${moved} ✓`}</p> : null}
    </div>
  );
}

/** Progress of an apply run; runs from before 0.4.0 have no total, so they get no bar. */
export function RunProgress(props: { done: number; total: number | undefined; current: string | null }) {
  const total = props.total ?? 0;
  const done = Math.min(Math.max(props.done, 0), total);
  return (
    <div className="hm-run-progress">
      {total > 0 ? (
        <>
          <progress className="hm-progress" max={total} value={done} aria-label={`${done} of ${total} changes done`} />
          <p className="hm-muted">{`${done} of ${total}`}</p>
        </>
      ) : null}
      <p className="hm-muted">Working…</p>
      {props.current ? <p className="hm-muted">{`Working on: ${props.current}`}</p> : null}
    </div>
  );
}

/** "Batch 4 is still running (…)" / "Applying tags is still running." */
export function runningText(r: NonNullable<LockState['running']>): string {
  if (r.kind === 'move') {
    const step = r.step && (STEP_ORDER as string[]).includes(r.step) ? (r.step as BatchStep['name']) : null;
    const where = step ? `, step ${STEP_ORDER.indexOf(step) + 1} of 6: ${STEP_DOING[step]}` : '';
    return `Batch ${r.id ?? '?'} is still running (${r.label}${where}). Try again when it finishes.`;
  }
  return `${r.label} is still running. Try again when it finishes.`;
}

/** "Batch 4 is still running (…)" with a Show it button. */
export function HeldNotice(props: { held: NonNullable<LockState['running']>; onShow(): void }) {
  return (
    <div className="hm-banner" role="status">
      <p>{runningText(props.held)}</p>
      <button type="button" className="hm-pill" onClick={props.onShow}>Show it</button>
    </div>
  );
}
