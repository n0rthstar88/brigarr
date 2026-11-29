import type { ApplyRun, Change, ChangePlan } from '@brigarr/contracts';
import { useEffect, useRef, useState } from 'react';
import { ConflictError, getRun, getRuns } from '../api';
import { OFFLINE_TEXT, POLL_FAILURES, POLL_MS } from '../poll';
import { runningItem, useHeld, useNavigate, useRunning } from '../running';
import { HeldNotice, RunProgress } from './Progress';
import { BackupNames } from './BackupNames';

const TARGETS = [
  { id: 'sonarr', label: 'Sonarr' },
  { id: 'radarr', label: 'Radarr' },
  { id: 'jellyfin', label: 'Jellyfin' },
  { id: 'seerr', label: 'Seerr' },
  { id: 'prowlarr', label: 'Prowlarr' },
  { id: 'sabnzbd', label: 'SABnzbd' },
] as const;

function stepState(id: string, run: ApplyRun | null): 'Done' | 'Failed' | 'Skipped' | null {
  if (!run) return null;
  if (run.done.includes(id)) return 'Done';
  if (run.failed?.id === id) return 'Failed';
  if (run.skipped.includes(id)) return 'Skipped';
  return null;
}

export interface ChangeListProps {
  plan: ChangePlan;
  onApply(fingerprint: string): Promise<ApplyRun>;
  /** Fetch the plan again (after a 409, or when a run ends). */
  onReload?(): void;
  pollMs?: number;
  /** True while the plan is being fetched again: Apply waits for the new preview. */
  loading?: boolean;
  /** What gets backed up first, as one phrase ("Sonarr and Radarr" by default). */
  backupWhat?: string;
  /** Audit F11 (setup Review): another list is applying, so this one waits; the reason is shown under Apply. */
  waitingFor?: string | null;
  /** Told when this list's run starts and ends. */
  onRunning?(running: boolean): void;
}

/** Confirm, apply and poll: shared by the Advanced and Simple change lists so both behave the same. */
export function useApplyFlow(props: ChangeListProps) {
  const { plan } = props;
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [run, setRun] = useState<ApplyRun | null>(null);
  const [problem, setProblem] = useState<{ message: string; conflict: boolean } | null>(null);
  const [offline, setOffline] = useState(false);
  const reload = useRef(props.onReload);
  reload.current = props.onReload;
  const { held, setHeld } = useHeld();
  const { refresh } = useRunning();
  const navigate = useNavigate();

  // A run of this kind may already be going (started before this page was opened): follow it.
  useEffect(() => {
    let live = true;
    getRuns(5).then((answer) => {
      const runs = Array.isArray(answer?.runs) ? answer.runs : [];
      const going = runs.find((r) => r.kind === plan.kind && r.status === 'running');
      if (live && going) setRun((current) => current ?? going);
    }, () => { /* nothing to follow */ });
    return () => { live = false; };
    // Only on open: a run started here is set by apply().
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const runnable = plan.changes.filter((c) => !c.blockedBy);
  const n = runnable.length;
  const runId = run?.status === 'running' ? run.id : null;
  // Clean run: the plan a run finished is done; Apply waits for a fresh preview (a second press only got "already has").
  const [appliedFp, setAppliedFp] = useState<string | null>(null);
  useEffect(() => { if (run && run.status !== 'running' && run.failed === null) setAppliedFp(plan.fingerprint); }, [run?.status]);
  const applied = appliedFp !== null && appliedFp === plan.fingerprint;
  const onRunning = useRef(props.onRunning);
  onRunning.current = props.onRunning;
  useEffect(() => { onRunning.current?.(runId !== null); }, [runId]);

  useEffect(() => {
    if (runId === null) return;
    let live = true;
    let failures = 0;
    const timer = setInterval(() => {
      getRun(runId).then((next) => {
        if (!live) return;
        failures = 0;
        setOffline(false);
        setRun(next);
        if (next.status !== 'running') reload.current?.();
      }, () => {
        // Same as the Moves page: after a few misses, say so instead of "Working…" forever.
        if (!live) return;
        failures++;
        if (failures >= POLL_FAILURES) setOffline(true);
      });
    }, props.pollMs ?? POLL_MS);
    return () => { live = false; clearInterval(timer); setOffline(false); };
  }, [runId, props.pollMs]);

  async function apply() {
    setBusy(true);
    setProblem(null);
    setHeld(null);
    try {
      setRun(await props.onApply(plan.fingerprint));
      setConfirming(false);
      refresh();
    } catch (e) {
      if (e instanceof ConflictError && e.running) setHeld(e.running);
      else setProblem({ message: e instanceof Error ? e.message : 'Could not apply the changes.', conflict: e instanceof ConflictError });
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  }

  function previewAgain() {
    setProblem(null);
    setRun(null);
    props.onReload?.();
  }

  const showHeld = () => {
    if (!held) return;
    navigate(runningItem(held) ?? 'moves', held.kind === 'move' && held.id !== null ? { batchId: held.id } : undefined);
  };
  const progress = (current: string | null) => (run && run.status === 'running'
    ? <RunProgress done={run.done.length} total={run.total} current={current} />
    : null);
  const heldNotice = held ? <HeldNotice held={held} onShow={showHeld} /> : null;

  return { confirming, setConfirming, busy, run, problem, offline, n, runId, apply, previewAgain, held, progress, heldNotice, applied };
}

/** The first change of a run that isn't done yet (what the run is working on). */
export function nextChange(plan: ChangePlan, run: ApplyRun | null): Change | null {
  if (!run) return null;
  return plan.changes.find((c) => !c.blockedBy && !run.done.includes(c.id)) ?? null;
}

export function ChangeList(props: ChangeListProps) {
  const { plan } = props;
  const { confirming, setConfirming, busy, run, problem, offline, n, runId, apply, previewAgain, held, progress, heldNotice, applied } = useApplyFlow(props);
  const row = (c: Change) => {
    const state = stepState(c.id, run);
    return (
      <li key={c.id} className={c.blockedBy ? 'hm-muted' : undefined} data-change={c.id}>
        {c.summary}
        {state ? <> <span className={`hm-pill${state === 'Done' ? ' on' : ''}`}>{state}</span></> : null}
        {c.blockedBy ? <div className="hm-reason">{c.blockedBy}</div> : null}
      </li>
    );
  };

  return (
    <div className="hm-panel">
      <h3>Changes</h3>
      {plan.changes.length === 0 ? <p className="hm-muted">Nothing to change.</p> : null}
      {TARGETS.map((t) => {
        const mine = plan.changes.filter((c) => c.target === t.id);
        return mine.length === 0 ? null : (
          <div key={t.id}>
            <h4>{t.label}</h4>
            <ul>{mine.map(row)}</ul>
          </div>
        );
      })}
      {plan.manualSteps.length > 0 ? (
        <div>
          <h4>Steps to do by hand</h4>
          <ol>{plan.manualSteps.map((s) => <li key={s}>{s}</li>)}</ol>
        </div>
      ) : null}
      {plan.notes.map((s) => <p key={s} className="hm-muted">{s}</p>)}

      {run ? (
        <div>
          {run.backups.length > 0 ? (
            <p>Backups: <BackupNames backups={run.backups} /></p>
          ) : null}
          {run.status === 'running' ? (offline ? <div className="hm-banner" role="status">{OFFLINE_TEXT}</div> : progress(nextChange(plan, run)?.summary ?? null)) : null}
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
          <p>{`Brigarr will back up ${props.backupWhat ?? 'Sonarr and Radarr'} first, then make ${n === 1 ? 'this 1 change' : `these ${n} changes`} in order. It stops at the first problem.`}</p>
          <button type="button" className="hm-btn" disabled={busy || props.loading === true} onClick={() => void apply()}>Yes, apply</button>{' '}
          <button type="button" className="hm-pill" disabled={busy} onClick={() => setConfirming(false)}>Cancel</button>
        </div>
      ) : (
        <>
          <button type="button" className="hm-btn" disabled={n === 0 || runId !== null || held !== null || props.loading === true || !!props.waitingFor || applied} onClick={() => setConfirming(true)}>
            {`Apply ${n} ${n === 1 ? 'change' : 'changes'}`}
          </button>
          {props.waitingFor && runId === null && n > 0 ? <p className="hm-muted">{props.waitingFor}</p> : null}
        </>
      )}
    </div>
  );
}
