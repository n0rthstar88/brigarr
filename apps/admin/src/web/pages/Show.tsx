// The show page: Sonarr's series page inside Brigarr. Header, then each season (newest first, specials last) with its
// episodes; the everyday actions (monitor, Refresh & Scan, searches) go through Brigarr's Sonarr writes.
import type { EpisodeView, SeasonView, ShowDetails, ShowSearchBody, TargetSection } from '@brigarr/contracts';
import { TARGET_NAMES, WRITES_OFF } from '@brigarr/contracts';
import { SectionPicker } from '@brigarr/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppSidebar } from '../components/AppSidebar';
import { EpisodeDetails } from '../components/EpisodeDetails';
import { EpisodeRow } from '../components/EpisodeRow';
import { ReleasePicker } from '../components/ReleasePicker';
import { DeleteShowDialog, EditShowDialog, ManageEpisodesDialog, RenameDialog, SeriesHistoryDialog, type ManageDialog } from '../components/ShowManage';
import { ConflictError, GoneError, getCommand, getShow, pinTitle, refreshShow, searchShow, setMonitored, signOut } from '../api';
import { SECTIONS_FOR, TARGET_LABELS } from '../labels';
import { POLL_MS, SHOW_BUSY_POLL_MS, SHOW_IDLE_POLL_MS } from '../poll';
import { releaseSize } from '../simple/releases';
import { commandText, seasonCount, seasonName } from '../simple/show';
import { useViewMode } from '../view-mode';

const CANT_REACH = "Can't reach Sonarr. Try again.";

/** A Search or Refresh Sonarr is running, keyed by the button that started it ("series", "refresh", "season:1"). */
interface Cmd { kind: 'search' | 'refresh'; id: number | null; state: 'running' | 'done' | 'failed'; problem?: string }

const errText = (e: unknown) => (e instanceof ConflictError || e instanceof Error ? e.message : CANT_REACH);

export function ShowPage(props: { showId: number; onNavigate(id: string, opts?: { showId?: number }): void; commandPollMs?: number }) {
  const advanced = useViewMode().mode === 'advanced';
  const [show, setShow] = useState<ShowDetails | null>(null);
  const [gone, setGone] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<number> | null>(null);
  const [cmds, setCmds] = useState<Record<string, Cmd>>({});
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [details, setDetails] = useState<EpisodeView | null>(null);
  const [picking, setPicking] = useState<number | null>(null);
  const [sectionOpen, setSectionOpen] = useState(false);
  const [dialog, setDialog] = useState<ManageDialog | null>(null);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  const load = useCallback(async () => {
    try {
      const s = await getShow(props.showId);
      if (!live.current) return;
      setShow(s);
      setFailed(null);
      // Newest season open, as Sonarr opens it; specials closed.
      setOpen((o) => o ?? new Set(s.seasons.filter((x) => x.season !== 0).slice(0, 1).map((x) => x.season)));
    } catch (e) {
      if (!live.current) return;
      if (e instanceof GoneError) setGone(e.message);
      else setFailed(errText(e));
    }
  }, [props.showId]);

  useEffect(() => { void load(); }, [load]);

  // Poll often while something of the show is downloading or a search runs, rarely otherwise.
  const running = Object.values(cmds).some((c) => c.state === 'running');
  const active = running || (show?.seasons.some((s) => s.episodes.some((e) => e.status !== null)) ?? false);
  useEffect(() => {
    if (!show) return;
    const t = setInterval(() => void load(), active ? SHOW_BUSY_POLL_MS : SHOW_IDLE_POLL_MS);
    return () => clearInterval(t);
  }, [show !== null, active, load]); // eslint-disable-line react-hooks/exhaustive-deps

  // Each running command asks Sonarr how it's going until it's done.
  const pollMs = props.commandPollMs ?? POLL_MS;
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => {
      for (const [key, c] of Object.entries(cmds)) {
        if (c.state !== 'running' || c.id === null) continue;
        getCommand(props.showId, c.id).then((st) => {
          if (!live.current || st.state === 'queued' || st.state === 'running') return;
          setCmds((m) => ({ ...m, [key]: { ...c, state: st.state === 'done' ? 'done' : 'failed' } }));
          void load();
        }, () => { /* keep asking */ });
      }
    }, pollMs);
    return () => clearInterval(t);
  }, [running, cmds, pollMs, props.showId, load]);

  async function command(key: string, kind: Cmd['kind'], start: () => Promise<number>) {
    setCmds((m) => ({ ...m, [key]: { kind, id: null, state: 'running' } }));
    try {
      const id = await start();
      if (live.current) setCmds((m) => ({ ...m, [key]: { kind, id, state: 'running' } }));
    } catch (e) {
      if (live.current) setCmds((m) => ({ ...m, [key]: { kind, id: null, state: 'failed', problem: errText(e) } }));
    }
  }
  const search = (key: string, body: ShowSearchBody) => void command(key, 'search', () => searchShow(props.showId, body));

  async function monitor(body: Parameters<typeof setMonitored>[1]) {
    setBusy(true);
    setProblem(null);
    try {
      await setMonitored(props.showId, body);
      await load();
    } catch (e) {
      if (live.current) setProblem(errText(e));
    } finally {
      if (live.current) setBusy(false);
    }
  }

  async function pickSection(s: TargetSection) {
    setProblem(null);
    try {
      await pinTitle(`sonarr:${props.showId}`, s);
      setSectionOpen(false);
      await load();
    } catch (e) {
      if (live.current) setProblem(errText(e));
    }
  }

  const cmdLine = (key: string) => {
    const c = cmds[key];
    if (!c) return null;
    const text = c.problem ?? commandText(c.kind, c.state);
    return <span className={c.state === 'failed' ? 'hm-error' : c.state === 'done' ? 'hm-ok' : 'hm-muted'}>{text}</span>;
  };
  const isRunning = (key: string) => cmds[key]?.state === 'running';
  const toggle = (n: number) => setOpen((o) => { const next = new Set(o); if (next.has(n)) next.delete(n); else next.add(n); return next; });
  const back = <button type="button" className="hm-pill" onClick={() => props.onNavigate('library')}>← Library</button>;
  const fileOf = (e: EpisodeView) => (e.fileId === null ? null : show?.files.find((f) => f.id === e.fileId) ?? null);
  const sectionId = show?.section ? (Object.entries(TARGET_NAMES).find(([, n]) => n === show.section)?.[0] ?? null) : null;

  let body;
  if (gone) {
    body = <div className="hm-panel"><p>{gone}</p>{back}</div>;
  } else if (!show) {
    body = failed ? (
      <div className="hm-panel">
        <p className="hm-error" role="alert">{failed}</p>
        <button type="button" className="hm-btn" onClick={() => { setFailed(null); void load(); }}>Try again</button>{' '}{back}
      </div>
    ) : <p className="hm-muted">Loading…</p>;
  } else {
    const off = !show.writes;
    body = (
      <>
        <p>{back}</p>
        <div className="hm-panel hm-show-head" data-testid="show-head">
          {show.posterUrl ? <img className="hm-show-poster" src={show.posterUrl} alt="" /> : null}
          <div>
            <h2>{`${show.title}${show.year ? ` (${show.year})` : ''}`}</h2>
            <p className="hm-muted">{[show.network, show.status === 'ended' ? 'Ended' : show.status === 'continuing' ? 'Continuing' : show.status,
              show.runtimeMin ? `${show.runtimeMin} min` : null, show.certification].filter(Boolean).join(' · ')}</p>
            <p>
              <span className="hm-pill on">{show.section ?? 'Not sorted yet'}</span>{' '}
              <span className="hm-muted">{`Quality: ${show.qualityProfile ?? 'unknown'}`}</span>{' '}
              <span className="hm-muted">{`· ${releaseSize(show.sizeBytes)} on disk`}</span>
            </p>
            {advanced ? <p className="hm-muted">{show.path}</p> : null}
            {show.overview ? <p>{show.overview}</p> : null}
            <p>
              <label><input type="checkbox" aria-label="Monitor the show" checked={show.monitored} disabled={off || busy}
                onChange={() => void monitor({ scope: 'series', monitored: !show.monitored })} /> Monitored</label>{' '}
              <button type="button" className="hm-btn" disabled={off || isRunning('refresh')} onClick={() => void command('refresh', 'refresh', () => refreshShow(props.showId))}>Refresh &amp; Scan</button>{' '}
              <button type="button" className="hm-btn" disabled={off || isRunning('series')} onClick={() => search('series', { scope: 'series' })}>Search Monitored</button>{' '}
              <button type="button" className="hm-pill" disabled={off} onClick={() => setDialog('rename')}>Preview Rename</button>{' '}
              <button type="button" className="hm-pill" disabled={off} onClick={() => setDialog('manage')}>Manage Episodes</button>{' '}
              <button type="button" className="hm-pill" onClick={() => setDialog('history')}>History</button>{' '}
              <button type="button" className="hm-pill" disabled={off} onClick={() => setDialog('edit')}>Edit</button>{' '}
              <button type="button" className="hm-pill" disabled={off} onClick={() => setDialog('delete')}>Delete</button>{' '}
              <button type="button" className="hm-pill" onClick={() => setSectionOpen((o) => !o)}>Change section</button>{' '}
              {cmdLine('refresh')} {cmdLine('series')}
            </p>
            {sectionOpen ? (
              <SectionPicker options={SECTIONS_FOR.show.map((s) => ({ id: s, label: TARGET_LABELS[s] }))} value={sectionId} suggested={null}
                onPick={(s) => void pickSection(s as TargetSection)} />
            ) : null}
            {off ? <p className="hm-muted">{`${WRITES_OFF} The buttons work again once Sonarr writes are on.`}</p> : null}
            {problem ? <p className="hm-error" role="alert">{problem}</p> : null}
          </div>
        </div>
        {dialog === 'rename' ? <RenameDialog showId={show.id} pollMs={props.commandPollMs} onClose={() => setDialog(null)} onDone={() => void load()} /> : null}
        {dialog === 'manage' ? <ManageEpisodesDialog show={show} advanced={advanced} onClose={() => setDialog(null)} onDone={() => void load()} /> : null}
        {dialog === 'history' ? <SeriesHistoryDialog showId={show.id} advanced={advanced} onClose={() => setDialog(null)} /> : null}
        {dialog === 'edit' ? <EditShowDialog show={show} onClose={() => setDialog(null)} onDone={() => void load()} onMoveStarted={() => props.onNavigate('moves')} /> : null}
        {dialog === 'delete' ? <DeleteShowDialog show={show} onClose={() => setDialog(null)} onDeleted={() => props.onNavigate('library')} /> : null}
        {details ? (
          <EpisodeDetails key={details.id} showId={show.id} showTitle={show.title} episode={details} file={fileOf(details)} advanced={advanced}
            writes={show.writes} onClose={() => setDetails(null)} />
        ) : null}
        {picking !== null ? (
          <ReleasePicker key={picking} target={{ app: 'sonarr', titleId: show.id, title: show.title, season: picking }} onClose={() => setPicking(null)} />
        ) : null}
        {show.seasons.map((s) => (
          <Season key={s.season} s={s} open={open?.has(s.season) ?? false} off={off} busy={busy} advanced={advanced}
            searching={isRunning(`season:${s.season}`)} cmd={cmdLine(`season:${s.season}`)}
            onToggle={() => toggle(s.season)}
            onMonitor={(m) => void monitor({ scope: 'season', season: s.season, monitored: m })}
            onSearch={() => search(`season:${s.season}`, { scope: 'season', season: s.season })}
            onInteractive={() => setPicking(s.season)}
            row={(e) => (
              <EpisodeRow key={e.id} episode={e} season={s.episodes} file={fileOf(e)} advanced={advanced} writes={show.writes} busy={busy}
                onMonitor={(m) => void monitor({ scope: 'episodes', episodeIds: [e.id], monitored: m })}
                onOpen={() => setDetails(e)} onHeld={() => props.onNavigate('held-copies')} />
            )} />
        ))}
      </>
    );
  }

  return (
    <div className="hm-shell">
      <AppSidebar active="library" onSelect={(id) => props.onNavigate(id)} onSignOut={() => void signOut()} />
      <main className="hm-main">{body}</main>
    </div>
  );
}

function Season(props: {
  s: SeasonView; open: boolean; off: boolean; busy: boolean; advanced: boolean; searching: boolean; cmd: React.ReactNode;
  onToggle(): void; onMonitor(m: boolean): void; onSearch(): void; onInteractive(): void; row(e: EpisodeView): React.ReactNode;
}) {
  const s = props.s;
  const count = seasonCount(s);
  const tone = s.aired === 0 ? 'hm-muted' : s.onDisk >= s.aired ? 'hm-ok' : 'hm-error';
  return (
    <section className="hm-panel" data-testid="season" data-season={String(s.season)}>
      <p className="hm-season-head">
        <input type="checkbox" aria-label={`Monitor ${seasonName(s.season)}`} checked={s.monitored} disabled={props.off || props.busy}
          onChange={() => props.onMonitor(!s.monitored)} />{' '}
        <button type="button" className="hm-pill" aria-expanded={props.open} onClick={props.onToggle}>{seasonName(s.season)}</button>{' '}
        <span className={tone}>{count}</span>{' '}
        <span className="hm-muted">{releaseSize(s.sizeBytes)}</span>{' '}
        <button type="button" className="hm-pill" disabled={props.off || props.searching} onClick={props.onSearch}>Search</button>{' '}
        <button type="button" className="hm-pill" disabled={props.off} onClick={props.onInteractive}>Interactive Search</button>{' '}
        {props.cmd}
      </p>
      {props.open ? (
        <table className="hm-table">
          <thead><tr><th /><th>#</th><th>Title</th><th>Air date</th><th>File</th><th>Status</th></tr></thead>
          <tbody>{[...s.episodes].sort((a, b) => b.episode - a.episode).map(props.row)}</tbody>
        </table>
      ) : null}
    </section>
  );
}
