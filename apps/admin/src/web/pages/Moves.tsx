import { AppSidebar } from '../components/AppSidebar';
import type { BatchStep, MoveBatch } from '@brigarr/contracts';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ConflictError, ackBatch, applyPlan, getBackfill, getBatch, getBatches, getTagsPlan, runBackfill, signOut,
  type BackfillView,
} from '../api';
import { ChangeList } from '../components/ChangeList';
import { MoveTable, NOTE_LABEL, lastNote, planSummary, rememberNote } from '../components/MoveDialog';
import type { ChangePlan } from '@brigarr/contracts';
import { OFFLINE_TEXT, POLL_FAILURES, POLL_MS } from '../poll';
import { SimpleChangeList, Tile } from '../components/SimpleChangeList';
import { NOTE_HINT, SIMPLE_NOTE_HINT, SIMPLE_NOTE_LABEL, simpleMoveSentence } from '../simple/moves';
import { useViewMode } from '../view-mode';
import { BatchProgress, HeldNotice } from '../components/Progress';
import { BackupNames } from '../components/BackupNames';
import { runningItem, useHeld, useNavigate, useRunning } from '../running';

const STEP_LABEL: Record<BatchStep['name'], string> = {
  backup: 'Back up Sonarr and Radarr',
  'save-watch': 'Save the watch history',
  move: 'Move the titles',
  rescan: 'Rescan Jellyfin',
  restore: 'Restore the watch history',
  verify: 'Check the watch history',
};
const STEP_ICON: Record<BatchStep['status'], string> = { pending: '·', running: '…', ok: '✓', failed: '✗' };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const needsCheck = (b: MoveBatch) => (b.status === 'failed' || b.status === 'stopped') && b.acknowledgedBy === null;
const problemStep = (b: MoveBatch) => b.steps.find((s) => s.status === 'failed');
const movedText = (b: MoveBatch) => (b.titles.length === 1 ? `Moved ${b.titles[0]}` : `Moved ${b.titles.length} titles`);
const STATUS_TONE: Record<MoveBatch['status'], 'ok' | 'wa' | 'bad'> = { done: 'ok', running: 'wa', failed: 'bad', stopped: 'bad' };

function BatchView(props: { batch: MoveBatch }) {
  const b = props.batch;
  const simple = useViewMode().mode === 'simple';
  if (simple) {
    return (
      <div className="hm-panel" data-testid="batch-view">
        <h3>{`Batch ${b.id}`}</h3>
        <BatchProgress batch={b} />
        <p className="hm-muted">{b.titles.join(', ')}</p>
      </div>
    );
  }
  return (
    <div className="hm-panel" data-testid="batch-view">
      <h3>{`Batch ${b.id}`}</h3>
      <BatchProgress batch={b} />
      <ol>
        {b.steps.map((s) => (
          <li key={s.name}>
            <span aria-label={`${STEP_LABEL[s.name]}: ${s.status}`}>{STEP_ICON[s.status]}</span> {STEP_LABEL[s.name]}
            {s.message ? <div className="hm-muted">{s.message}</div> : null}
          </li>
        ))}
      </ol>
      {b.backups.length > 0 ? <p>Backups: <BackupNames backups={b.backups} /></p> : null}
      <p>{`Backup note: ${b.snapshotNote}`}</p>
      {b.watch ? (
        <p>{`Saved ${plural(b.watch.saved, 'entry', 'entries')} for ${plural(b.watch.users, 'user', 'users')} → restored ${b.watch.restored}`}</p>
      ) : null}
      <p>{b.titles.join(', ')}</p>
    </div>
  );
}

export function MovesPage(props: { onNavigate?(id: string): void; initialBatchId?: number }) {
  const [batches, setBatches] = useState<MoveBatch[]>([]);
  const [backfill, setBackfill] = useState<BackfillView | null>(null);
  const [tags, setTags] = useState<ChangePlan | null>(null);
  const [selected, setSelected] = useState<number | null>(props.initialBatchId ?? null);
  const { held, setHeld } = useHeld();
  const { refresh } = useRunning();
  const navigate = useNavigate();
  const [note, setNote] = useState(lastNote);
  const [loading, setLoading] = useState(true);
  const [starting, setStarting] = useState(false);
  const [problem, setProblem] = useState<{ message: string; conflict: boolean } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const [tagsLoading, setTagsLoading] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const simple = useViewMode().mode === 'simple';
  const failures = useRef(0);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [list, back] = await Promise.all([getBatches(20), getBackfill()]);
      if (!mounted.current) return;
      setBatches(list);
      setBackfill(back);
      setLoadError(null);
    } catch {
      if (mounted.current) setLoadError('Could not load the moves.');
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, []);
  const loadTags = useCallback(async () => {
    setTagsLoading(true);
    try { const p = await getTagsPlan(); if (mounted.current) setTags(p); } catch { /* the panel just stays empty */ } finally {
      if (mounted.current) setTagsLoading(false);
    }
  }, []);
  useEffect(() => { void load(); void loadTags(); }, [load, loadTags]);

  const running = batches.find((b) => b.status === 'running') ?? null;
  const runningId = running?.id ?? null;

  useEffect(() => {
    if (runningId === null) return;
    let live = true;
    failures.current = 0;
    const timer = setInterval(() => {
      getBatch(runningId).then((next) => {
        if (!live) return;
        failures.current = 0;
        setOffline(false);
        setBatches((prev) => prev.map((b) => (b.id === next.id ? next : b)));
        if (next.status !== 'running') void load();
      }, () => {
        if (!live) return;
        failures.current++;
        if (failures.current >= POLL_FAILURES) setOffline(true);
      });
    }, POLL_MS);
    return () => { live = false; clearInterval(timer); setOffline(false); };
  }, [runningId, load]);

  const blocker = batches.find(needsCheck) ?? null;
  const shown = batches.find((b) => b.id === selected) ?? batches[0] ?? null;
  const next = backfill?.next ?? null;
  const canRun = next !== null && next.movable > 0 && note.trim() !== '' && running === null && blocker === null && held === null && !loading && !starting;

  async function acknowledge(b: MoveBatch) {
    try {
      await ackBatch(b.id);
      setProblem(null);
      await load();
    } catch (e) {
      setProblem({ message: e instanceof Error ? e.message : 'Could not save that.', conflict: false });
    }
  }

  async function run() {
    if (!next) return;
    setStarting(true);
    setProblem(null);
    setHeld(null);
    try {
      const started = await runBackfill({ fingerprint: next.fingerprint, snapshotNote: note.trim() });
      rememberNote(note.trim());
      setSelected(started.id);
      setBatches((prev) => [started, ...prev.filter((b) => b.id !== started.id)]);
      refresh();
    } catch (e) {
      if (e instanceof ConflictError && e.running) {
        setHeld(e.running);
        return;
      }
      setProblem({ message: e instanceof Error ? e.message : 'Could not start the batch.', conflict: e instanceof ConflictError && /Preview again/.test(e.message) });
    } finally {
      setStarting(false);
    }
  }

  function previewAgain() {
    setProblem(null);
    void load();
  }

  const failedStep = blocker ? problemStep(blocker) : null;
  function showHeld() {
    if (!held) return;
    if (held.kind === 'move' && held.id !== null) {
      setSelected(held.id);
      if (!batches.some((b) => b.id === held.id)) void load();
    } else {
      navigate(runningItem(held) ?? 'moves');
    }
  }
  const heldNotice = held ? <HeldNotice held={held} onShow={showHeld} /> : null;
  return (
    <div className={`hm-shell${menuOpen ? ' open' : ''}`}>
      <AppSidebar active="moves" onSelect={(id) => { setMenuOpen(false); if (id !== 'moves') props.onNavigate?.(id); }} onSignOut={() => void signOut()} />
      <main className="hm-main">
        <button type="button" className="hm-pill hm-menu" onClick={() => setMenuOpen((o) => !o)}>☰ Menu</button>
        <h2>Moves</h2>
        {loadError ? <div className="hm-banner" role="status">{loadError}</div> : null}
        {offline ? <div className="hm-banner" role="status">{OFFLINE_TEXT}</div> : null}
        {blocker ? (
          <div className="hm-banner hm-banner-bad" role="alert">
            <p>{simple
              ? `Batch ${blocker.id} didn't finish. Check it, then tell Brigarr you've looked. `
              : blocker.status === 'failed' ? `Batch ${blocker.id} failed. ` : `Batch ${blocker.id} stopped. `}{failedStep?.message ?? ''}</p>
            {blocker.backups.length > 0 ? <p>Backup to restore from: <BackupNames backups={blocker.backups} /></p> : null}
            <button type="button" className="hm-pill" onClick={() => setSelected(blocker.id)}>Show batch {blocker.id}</button>{' '}
            <button type="button" className="hm-btn" onClick={() => void acknowledge(blocker)}>I've checked it</button>
          </div>
        ) : null}

        {backfill && simple ? (
          <div className="hm-panel">
            <h3>Wrong folders</h3>
            {next && next.movable > 0 ? (
              <>
                <p>{`${backfill.titlesLeft.toLocaleString('en-US')} titles are in the wrong folder. Fix the next ${next.movable} now (same drive, watch history saved and put back).`}</p>
                <p className="hm-muted">{simpleMoveSentence(next)}</p>
                <MoveTable rows={next.rows} simple />
                <p>
                  <label>{SIMPLE_NOTE_LABEL}{' '}
                    <input value={note} onChange={(e) => setNote(e.target.value)} />
                  </label>
                </p>
                <button type="button" className="hm-btn" disabled={!canRun} onClick={() => void run()}>{`Fix ${next.movable} now`}</button>
                {note.trim() === '' ? <p className="hm-muted">{SIMPLE_NOTE_HINT}</p> : null}
              </>
            ) : <p className="hm-ok">Nothing needs moving ✓</p>}
            {heldNotice}
            {problem ? (
              <div>
                <p className="hm-error">{problem.message}</p>
                {problem.conflict ? <button type="button" className="hm-btn" disabled={loading} onClick={previewAgain}>Preview again</button> : null}
              </div>
            ) : null}
          </div>
        ) : null}

        {backfill && !simple ? (
          <div className="hm-panel">
            <h3>Backfill</h3>
            <p>{`${backfill.titlesLeft.toLocaleString()} titles are in the wrong folder (${backfill.batchesLeft} ${backfill.batchesLeft === 1 ? 'batch' : 'batches'} of 25, same drive only). ${backfill.waitingForFolders} wait for Folders & drives. ${backfill.needsReview} need review first.`}</p>
            {next ? (
              <>
                <p>{planSummary(next)}</p>
                <MoveTable rows={next.rows} />
                <p>
                  <label>{NOTE_LABEL}{' '}
                    <input value={note} onChange={(e) => setNote(e.target.value)} />
                  </label>
                </p>
                <button type="button" className="hm-btn" disabled={!canRun} onClick={() => void run()}>Run this batch</button>
                {next.movable > 0 && note.trim() === '' ? <p className="hm-muted">{NOTE_HINT}</p> : null}
              </>
            ) : <p className="hm-muted">Nothing is ready to move.</p>}
            {heldNotice}
            {problem ? (
              <div>
                <p className="hm-error">{problem.message}</p>
                {problem.conflict ? <button type="button" className="hm-btn" disabled={loading} onClick={previewAgain}>Preview again</button> : null}
              </div>
            ) : null}
          </div>
        ) : null}

        {shown ? <BatchView batch={shown} /> : null}

        <div className="hm-panel">
          <h3>History</h3>
          {batches.length === 0 ? <p className="hm-muted">No batches yet.</p> : (
            <table className="hm-table">
              <thead><tr><th>When</th><th>Who</th>{simple ? <th>What</th> : <><th>Mode</th><th>Titles</th></>}<th>Status</th><th /></tr></thead>
              <tbody>
                {batches.map((b) => (
                  <tr key={b.id}>
                    <td>{new Date(b.createdAt).toLocaleString()}</td>
                    <td>{b.who}</td>
                    {simple ? <td>{movedText(b)}</td> : <><td>{b.mode}</td><td>{b.titles.length}</td></>}
                    <td>{simple ? <Tile tone={STATUS_TONE[b.status]} label={b.status} /> : b.status}</td>
                    <td><button type="button" className="hm-pill" aria-label={`Show batch ${b.id} in history`} onClick={() => setSelected(b.id)}>View</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <h3>{simple ? 'Labels' : 'Write tags to Sonarr, Radarr and Jellyfin'}</h3>
        {tags && simple ? (
          <SimpleChangeList
            plan={tags}
            loading={tagsLoading}
            onApply={(fingerprint) => applyPlan('tags', { fingerprint })}
            onReload={() => void loadTags()}
          />
        ) : null}
        {tags && !simple ? (
          <ChangeList
            plan={tags}
            loading={tagsLoading}
            onApply={(fingerprint) => applyPlan('tags', { fingerprint })}
            onReload={() => void loadTags()}
          />
        ) : null}
      </main>
    </div>
  );
}
