import { ReleasePicker } from '../components/ReleasePicker';
import type { HeldDecisionBody, HeldFile, HeldJob } from '@brigarr/contracts';
import { OVERRIDABLE } from '@brigarr/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ConflictError, decideHeld, getAutoDelete, getHeld, setAutoDelete, signOut } from '../api';
import { AppSidebar } from '../components/AppSidebar';
import { HeldNotice } from '../components/Progress';
import { OFFLINE_TEXT, POLL_FAILURES, POLL_MS } from '../poll';
import { runningItem, useHeld, useHeldCount, useNavigate } from '../running';
import {
  WOULD_AUTO_DELETE_LINE, heldCount, isSideFile, simpleFileLine, simpleHeldReason, simpleLanguageLine, simpleReasonLines,
} from '../simple/downloads';
import { useViewMode } from '../view-mode';

const APP_NAME = { sonarr: 'Sonarr', radarr: 'Radarr' } as const;
const AUTO_DELETE_TEXT =
  "From now on Brigarr deletes downloads it marks bad, blocks that release and searches again. Downloads you've started deciding are never deleted.";
const IMPORT_FAILED = 'Import failed';
const IMPORT_PARTIAL = 'Import may be partial';

const isApproved = (f: HeldFile) => f.decision === 'approved' || f.decision === 'approved-anyway';
const importFailed = (f: HeldFile) => isApproved(f) && f.notes.some((n) => n.startsWith(IMPORT_FAILED));
/** Still open: no decision yet, or an approval that never reached the app. */
const isOpen = (f: HeldFile) => !isSideFile(f.name) && (f.decision === 'none' || importFailed(f));
/** Can be approved with the plain Approve button (a failed "approve anyway" is sent again the same way). */
const plainApprovable = (f: HeldFile) => f.verdict !== 'bad' || f.decision === 'approved-anyway';
const overridable = (f: HeldFile) => f.decision === 'none' && f.verdict === 'bad' && f.reasons.length > 0 && f.reasons.every((r) => OVERRIDABLE.has(r));
const canBlock = (j: HeldJob) => j.queueId !== null && j.app !== null;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function anywayLabel(f: HeldFile): string {
  const lang = simpleLanguageLine(f);
  if (lang === null) return 'Approve anyway';
  return f.language === 'subbed' ? 'Approve anyway (also subtitled)' : 'Approve anyway (English not confirmed)';
}

type Confirm =
  | { jobId: number; kind: 'reject'; paths: string[] }
  | { jobId: number; kind: 'anyway'; path: string };
interface Problem { jobId: number; message: string; body: HeldDecisionBody; retry: boolean }

export function HeldPage(props: { onNavigate?(id: string): void }) {
  const [jobs, setJobs] = useState<HeldJob[] | null>(null);
  const [auto, setAuto] = useState<boolean | null>(null);
  const [askAuto, setAskAuto] = useState(false);
  const [autoProblem, setAutoProblem] = useState<string | null>(null);
  const [keep, setKeep] = useState<Record<string, boolean>>({});
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [picking, setPicking] = useState<{ jobId: number; term: string } | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [offline, setOffline] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const { held, setHeld } = useHeld();
  const { setCount } = useHeldCount();
  const navigate = useNavigate();
  const simple = useViewMode().mode === 'simple';
  const mounted = useRef(true);
  const failures = useRef(0);
  const latest = useRef<HeldJob[] | null>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const load = useCallback(async () => {
    try {
      const list = await getHeld();
      if (!mounted.current) return;
      failures.current = 0;
      latest.current = list;
      setJobs(list);
      setCount(heldCount(list));
      setLoadError(false);
      setOffline(false);
    } catch {
      if (!mounted.current) return;
      failures.current++;
      if (latest.current === null) setLoadError(true);
      else if (failures.current >= POLL_FAILURES) setOffline(true);
    }
  }, [setCount]);

  useEffect(() => {
    void load();
    getAutoDelete().then((on) => { if (mounted.current) setAuto(on); }, () => { if (mounted.current) setAutoProblem('Could not read the automatic-delete setting.'); });
    const t = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  const kept = (f: HeldFile) => keep[f.path] ?? plainApprovable(f);

  async function send(jobId: number, body: HeldDecisionBody): Promise<boolean> {
    setBusy(true);
    setProblem(null);
    setConfirm(null);
    setHeld(null);
    try {
      await decideHeld(jobId, body);
      await load();
      return true;
    } catch (e) {
      if (e instanceof ConflictError && e.running) setHeld(e.running);
      else {
        const message = e instanceof Error ? e.message : 'Could not save that.';
        setProblem({ jobId, message, body, retry: e instanceof ConflictError || /^request failed/.test(message) });
      }
      await load();
      return false;
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  /** The same decision again: files that were decided in the meantime drop out; blockRelease stays. */
  function tryAgain(p: Problem) {
    const job = latest.current?.find((j) => j.id === p.jobId);
    const open = new Set((job?.files ?? []).filter(isOpen).map((f) => f.path));
    const only = (paths: string[]) => paths.filter((x) => open.has(x));
    void send(p.jobId, { ...p.body, approve: only(p.body.approve), approveAnyway: only(p.body.approveAnyway), reject: only(p.body.reject) });
  }

  async function toggleAuto(on: boolean) {
    setAutoProblem(null);
    setAskAuto(false);
    try { setAuto(await setAutoDelete(on)); } catch (e) { setAutoProblem(e instanceof Error ? e.message : 'Could not save that.'); }
  }

  function showHeld() {
    if (held) navigate(runningItem(held) ?? 'held-copies');
  }

  const waiting = (jobs ?? []).filter((j) => j.status === 'waiting');
  const finished = (jobs ?? []).filter((j) => j.status !== 'waiting');

  function renderJob(j: HeldJob) {
    const open = j.files.filter(isOpen);
    const approvable = open.filter((f) => plainApprovable(f) && kept(f));
    const rejects = open.filter((f) => !kept(f));
    const decidable = j.reason !== 'passed' && open.length > 0;
    const partial = [...new Set(j.files.flatMap((f) => f.notes.filter((n) => n.startsWith(IMPORT_PARTIAL))))];
    const mine = problem?.jobId === j.id ? problem : null;
    const asking = confirm?.jobId === j.id ? confirm : null;
    const reasonLine = j.reason === 'bad' ? 'Failed the check' : simpleHeldReason(j);
    const appName = j.app ? APP_NAME[j.app] : null;
    return (
      <div className="hm-panel" key={j.id} data-testid="held-job">
        {partial.map((n) => <div key={n} className="hm-banner hm-banner-bad" role="alert">{n}</div>)}
        <h3>{j.title ?? j.name}</h3>
        {!simple || j.title ? <p className="hm-muted">{j.name}</p> : null}
        <p>{reasonLine}</p>
        {j.wouldAutoDelete ? <p className="hm-muted">{auto ? 'Will be deleted automatically shortly.' : WOULD_AUTO_DELETE_LINE}</p> : null}
        {!simple ? <p className="hm-muted">{`App: ${appName ?? 'none'} · queue item ${j.queueId ?? 'none'} · status ${j.status} · reason ${j.reason} · held ${new Date(j.heldAt).toLocaleString()}`}</p> : null}
        <ul>
          {j.files.map((f) => {
            const side = isSideFile(f.name);
            const failed = importFailed(f);
            const notes = f.notes.filter((n) => !n.startsWith(IMPORT_FAILED) && !n.startsWith(IMPORT_PARTIAL));
            return (
              <li key={f.path}>
                {isOpen(f) ? (
                  <label>
                    <input
                      type="checkbox"
                      aria-label={`Keep ${f.name}`}
                      checked={kept(f)}
                      disabled={!plainApprovable(f) || busy}
                      onChange={(e) => setKeep((k) => ({ ...k, [f.path]: e.target.checked }))}
                    />{' '}
                    {f.name}
                  </label>
                ) : <span>{f.name}</span>}
                {side ? <span className="hm-muted"> (no decision needed)</span> : null}
                {isApproved(f) && !failed ? <span className="hm-ok"> Approved ✓</span> : null}
                {f.decision === 'rejected' ? <span className="hm-muted"> Rejected</span> : null}
                {failed ? <div className="hm-banner hm-banner-bad" role="alert">{f.notes.find((n) => n.startsWith(IMPORT_FAILED))}</div> : null}
                {!side ? <div className="hm-muted">{simpleFileLine(f)}</div> : null}
                {notes.map((n) => <div key={n} className="hm-muted">{n}</div>)}
                {!simple ? (
                  <div className="hm-muted">
                    <div>{f.path}</div>
                    <div>{`${f.verdict}${f.reasons.length ? ` (${f.reasons.join(', ')})` : ''} · audio ${f.audio.join(', ') || 'none'} · subtitles ${f.subtitles.join(', ') || 'none'} · ${f.resolution ?? 'no picture size'} · ${f.runtimeMin ?? '?'} of ${f.expectedMin ?? '?'} min`}</div>
                  </div>
                ) : null}
                {decidable && overridable(f) ? (
                  <button type="button" className="hm-pill" disabled={busy} onClick={() => setConfirm({ jobId: j.id, kind: 'anyway', path: f.path })}>{anywayLabel(f)}</button>
                ) : null}
              </li>
            );
          })}
        </ul>
        {decidable ? (
          <div>
            <button
              type="button" className="hm-btn" disabled={busy || approvable.length === 0}
              onClick={() => void send(j.id, {
                approve: approvable.filter((f) => f.decision !== 'approved-anyway').map((f) => f.path),
                approveAnyway: approvable.filter((f) => f.decision === 'approved-anyway').map((f) => f.path),
                reject: [], blockRelease: false,
              })}
            >{`Approve ${approvable.length}`}</button>{' '}
            <button type="button" className="hm-pill" disabled={busy || rejects.length === 0} onClick={() => setConfirm({ jobId: j.id, kind: 'reject', paths: rejects.map((f) => f.path) })}>{`Reject ${rejects.length}`}</button>{' '}
            {j.app !== null ? <button type="button" className="hm-pill" disabled={busy} onClick={() => setPicking({ jobId: j.id, term: j.title ?? j.name })}>Pick another release</button> : null}
            {approvable.length === 0 ? <p className="hm-muted">Tick at least one file to approve it.</p> : null}
            {rejects.length === 0 ? <p className="hm-muted">Untick the files you want to reject.</p> : null}
          </div>
        ) : null}
        {asking?.kind === 'reject' ? (
          <div className="hm-banner" data-testid="held-confirm">
            <p>{`This deletes ${plural(asking.paths.length, 'file', 'files')} from Brigarr's held folder: ${j.files.filter((f) => asking.paths.includes(f.path)).map((f) => f.name).join(', ')}.`}</p>
            {canBlock(j) && j.files.filter((f) => isOpen(f) && !asking.paths.includes(f.path)).length === 0 && !j.files.some(isApproved)
              ? <p>{`Only delete also removes the download from ${appName}'s queue and blocks this release, so ${appName} won't grab it again; it won't search for another.`}</p> : null}
            <p>Block this release and search again?</p>
            <button type="button" className="hm-btn" disabled={!canBlock(j)} onClick={() => void send(j.id, { approve: [], approveAnyway: [], reject: asking.paths, blockRelease: true })}>Block this release and search again</button>{' '}
            <button type="button" className="hm-btn" disabled={!canBlock(j)} onClick={() => void send(j.id, { approve: [], approveAnyway: [], reject: asking.paths, blockRelease: true, pickMyself: true }).then((ok) => { if (ok && mounted.current) setPicking({ jobId: j.id, term: j.title ?? j.name }); })}>Block this release and let me pick another</button>{' '}
            <button type="button" className="hm-btn" onClick={() => void send(j.id, { approve: [], approveAnyway: [], reject: asking.paths, blockRelease: false })}>Only delete these files</button>{' '}
            <button type="button" className="hm-pill" onClick={() => setConfirm(null)}>Cancel</button>
            {!canBlock(j) ? <p className="hm-muted">No app is tracking this download, so there is no release to block.</p> : null}
          </div>
        ) : null}
        {asking?.kind === 'anyway' ? (() => {
          const f = j.files.find((x) => x.path === asking.path)!;
          return (
            <div className="hm-banner" data-testid="held-confirm">
              <p>{`${f.name} failed the check (${simpleReasonLines(f).join('; ')}). This imports it into ${appName ?? 'the app'} anyway.`}</p>
              <button type="button" className="hm-btn" onClick={() => void send(j.id, { approve: [], approveAnyway: [f.path], reject: [], blockRelease: false })}>Yes, import it anyway</button>{' '}
              <button type="button" className="hm-pill" onClick={() => setConfirm(null)}>Cancel</button>
            </div>
          );
        })() : null}
        {mine ? (
          <div>
            <p className="hm-error" role="alert">{mine.message}</p>
            {mine.retry ? <button type="button" className="hm-btn" disabled={busy} onClick={() => tryAgain(mine)}>Try again</button> : null}
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className={`hm-shell${menuOpen ? ' open' : ''}`}>
      <AppSidebar active="held-copies" onSelect={(id) => { setMenuOpen(false); if (id !== 'held-copies') props.onNavigate?.(id); }} onSignOut={() => void signOut()} />
      <main className="hm-main">
        <button type="button" className="hm-pill hm-menu" onClick={() => setMenuOpen((o) => !o)}>☰ Menu</button>
        <h2>Held copies</h2>
        {loadError ? <div className="hm-banner" role="status">Could not load the held copies.</div> : null}
        {offline ? <div className="hm-banner" role="status">{OFFLINE_TEXT}</div> : null}
        {held ? <HeldNotice held={held} onShow={showHeld} /> : null}

        <div className="hm-panel">
          <h3>Automatic deletes</h3>
          <p>{auto ? 'On: Brigarr deletes downloads it marks bad.' : 'Off: Brigarr never deletes a download by itself.'}</p>
          {auto ? (
            <button type="button" className="hm-pill" onClick={() => void toggleAuto(false)}>Turn off automatic deletes</button>
          ) : (
            <button type="button" className="hm-pill" disabled={auto === null} onClick={() => setAskAuto(true)}>Turn on automatic deletes</button>
          )}
          {askAuto ? (
            <div className="hm-banner">
              <p>{AUTO_DELETE_TEXT}</p>
              <button type="button" className="hm-btn" onClick={() => void toggleAuto(true)}>Yes, turn it on</button>{' '}
              <button type="button" className="hm-pill" onClick={() => setAskAuto(false)}>Cancel</button>
            </div>
          ) : null}
          {autoProblem ? <p className="hm-error">{autoProblem}</p> : null}
        </div>

        {picking ? <ReleasePicker key={`${picking.jobId}:${picking.term}`} initialTerm={picking.term} onClose={() => setPicking(null)} /> : null}
        {jobs === null ? (loadError ? null : <p className="hm-muted">Loading…</p>) : waiting.length === 0 ? <p className="hm-ok">No held copies ✓</p> : waiting.map(renderJob)}

        {finished.length > 0 ? (
          <div className="hm-panel">
            <h3>Earlier</h3>
            <table className="hm-table">
              <tbody>
                {finished.slice(0, 15).map((j) => (
                  <tr key={j.id}>
                    <td>{j.title ?? j.name}</td>
                    <td>{j.status === 'done' ? 'Imported ✓' : j.status === 'deleted' ? 'Deleted' : 'Importing shortly'}</td>
                    {!simple ? <td>{new Date(j.heldAt).toLocaleString()}</td> : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </main>
    </div>
  );
}
