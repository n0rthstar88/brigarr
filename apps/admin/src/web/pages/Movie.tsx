// The movie page: Radarr's movie page inside Brigarr. Header, the file (or Missing), what Brigarr knows about a
// download, and the everyday actions (monitor, Refresh & Scan, Search, Interactive Search) as Radarr writes.
import type { MovieDetails, ShowHistoryEvent, TargetSection } from '@brigarr/contracts';
import { TARGET_NAMES, WRITES_OFF } from '@brigarr/contracts';
import { SectionPicker } from '@brigarr/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppSidebar } from '../components/AppSidebar';
import { ReleasePicker } from '../components/ReleasePicker';
import { ConflictError, GoneError, getMovie, getMovieCommand, getMovieHistory, movieCommand, pinTitle, setMovieMonitored, signOut } from '../api';
import { SECTIONS_FOR, TARGET_LABELS } from '../labels';
import { POLL_MS, SHOW_BUSY_POLL_MS, SHOW_IDLE_POLL_MS } from '../poll';
import { releaseSize } from '../simple/releases';
import { commandText, eventName, fileLine, statusText } from '../simple/show';
import { useViewMode } from '../view-mode';

const CANT_REACH = "Can't reach Radarr. Try again.";
const errText = (e: unknown) => (e instanceof ConflictError || e instanceof Error ? e.message : CANT_REACH);

type Which = 'search' | 'refresh';
interface Cmd { id: number | null; state: 'running' | 'done' | 'failed'; problem?: string }

const RADARR_STATUS: Record<string, string> = { announced: 'Announced', inCinemas: 'In cinemas', released: 'Released', deleted: 'Deleted' };

export function MoviePage(props: { movieId: number; onNavigate(id: string, opts?: { movieId?: number }): void; commandPollMs?: number }) {
  const advanced = useViewMode().mode === 'advanced';
  const [movie, setMovie] = useState<MovieDetails | null>(null);
  const [gone, setGone] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [cmds, setCmds] = useState<Partial<Record<Which, Cmd>>>({});
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [tab, setTab] = useState<'details' | 'history'>('details');
  const [events, setEvents] = useState<ShowHistoryEvent[] | null>(null);
  const [historyFailed, setHistoryFailed] = useState(false);
  const [picking, setPicking] = useState(false);
  const [sectionOpen, setSectionOpen] = useState(false);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  const load = useCallback(async () => {
    try {
      const m = await getMovie(props.movieId);
      if (!live.current) return;
      setMovie(m);
      setFailed(null);
    } catch (e) {
      if (!live.current) return;
      if (e instanceof GoneError) setGone(e.message);
      else setFailed(errText(e));
    }
  }, [props.movieId]);
  useEffect(() => { void load(); }, [load]);

  const running = Object.values(cmds).some((c) => c?.state === 'running');
  const active = running || movie?.download != null;
  useEffect(() => {
    if (!movie) return;
    const t = setInterval(() => void load(), active ? SHOW_BUSY_POLL_MS : SHOW_IDLE_POLL_MS);
    return () => clearInterval(t);
  }, [movie !== null, active, load]); // eslint-disable-line react-hooks/exhaustive-deps

  // A running Search or Refresh asks Radarr how it's going until it's done.
  const pollMs = props.commandPollMs ?? POLL_MS;
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => {
      for (const [which, c] of Object.entries(cmds) as [Which, Cmd][]) {
        if (c.state !== 'running' || c.id === null) continue;
        getMovieCommand(props.movieId, c.id).then((st) => {
          if (!live.current || st.state === 'queued' || st.state === 'running') return;
          setCmds((m) => ({ ...m, [which]: { ...c, state: st.state === 'done' ? 'done' : 'failed' } }));
          void load();
        }, () => { /* keep asking */ });
      }
    }, pollMs);
    return () => clearInterval(t);
  }, [running, cmds, pollMs, props.movieId, load]);

  useEffect(() => {
    if (tab !== 'history' || events !== null) return;
    let on = true;
    getMovieHistory(props.movieId).then((x) => { if (on) setEvents(x); }, () => { if (on) setHistoryFailed(true); });
    return () => { on = false; };
  }, [tab, events, props.movieId]);

  async function start(which: Which) {
    setCmds((m) => ({ ...m, [which]: { id: null, state: 'running' } }));
    try {
      const id = await movieCommand(props.movieId, which);
      if (live.current) setCmds((m) => ({ ...m, [which]: { id, state: 'running' } }));
    } catch (e) {
      if (live.current) setCmds((m) => ({ ...m, [which]: { id: null, state: 'failed', problem: errText(e) } }));
    }
  }

  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    setProblem(null);
    try {
      await fn();
      await load();
    } catch (e) {
      if (live.current) setProblem(errText(e));
    } finally {
      if (live.current) setBusy(false);
    }
  }

  const cmdLine = (which: Which) => {
    const c = cmds[which];
    if (!c) return null;
    return <span className={c.state === 'failed' ? 'hm-error' : c.state === 'done' ? 'hm-ok' : 'hm-muted'}>{c.problem ?? commandText(which, c.state)}</span>;
  };
  const back = <button type="button" className="hm-pill" onClick={() => props.onNavigate('library')}>← Library</button>;

  let body;
  if (gone) {
    body = <div className="hm-panel"><p>{gone}</p>{back}</div>;
  } else if (!movie) {
    body = failed ? (
      <div className="hm-panel">
        <p className="hm-error" role="alert">{failed}</p>
        <button type="button" className="hm-btn" onClick={() => { setFailed(null); void load(); }}>Try again</button>{' '}{back}
      </div>
    ) : <p className="hm-muted">Loading…</p>;
  } else {
    const m = movie;
    const off = !m.writes;
    const status = statusText(m.download);
    const sectionId = m.section ? (Object.entries(TARGET_NAMES).find(([, n]) => n === m.section)?.[0] ?? null) : null;
    body = (
      <>
        <p>{back}</p>
        <div className="hm-panel hm-show-head" data-testid="movie-head">
          {m.posterUrl ? <img className="hm-show-poster" src={m.posterUrl} alt="" /> : null}
          <div>
            <h2>{`${m.title}${m.year ? ` (${m.year})` : ''}`}</h2>
            <p className="hm-muted">{[m.studio, RADARR_STATUS[m.status] ?? m.status, m.runtimeMin ? `${m.runtimeMin} min` : null, m.certification].filter(Boolean).join(' · ')}</p>
            <p>
              <span className="hm-pill on">{m.section ?? 'Not sorted yet'}</span>{' '}
              <span className="hm-muted">{`Quality: ${m.qualityProfile ?? 'unknown'}`}</span>{' '}
              <span className="hm-muted">{`· ${releaseSize(m.sizeBytes)} on disk`}</span>
            </p>
            {advanced ? <p className="hm-muted">{m.path}</p> : null}
            {m.overview ? <p>{m.overview}</p> : null}
            <p>
              <label><input type="checkbox" aria-label="Monitor the movie" checked={m.monitored} disabled={off || busy}
                onChange={() => void act(() => setMovieMonitored(m.id, !m.monitored))} /> Monitored</label>{' '}
              <button type="button" className="hm-btn" disabled={off || cmds.refresh?.state === 'running'} onClick={() => void start('refresh')}>Refresh &amp; Scan</button>{' '}
              <button type="button" className="hm-btn" disabled={off || cmds.search?.state === 'running'} onClick={() => void start('search')}>Search</button>{' '}
              <button type="button" className="hm-pill" disabled={off} onClick={() => setPicking(true)}>Interactive Search</button>{' '}
              <button type="button" className="hm-pill" onClick={() => setSectionOpen((o) => !o)}>Change section</button>{' '}
              {cmdLine('refresh')} {cmdLine('search')}
            </p>
            {sectionOpen ? (
              <SectionPicker options={SECTIONS_FOR.movie.map((s) => ({ id: s, label: TARGET_LABELS[s] }))} value={sectionId} suggested={null}
                onPick={(s) => void act(async () => { await pinTitle(`radarr:${m.id}`, s as TargetSection); setSectionOpen(false); })} />
            ) : null}
            {off ? <p className="hm-muted">{`${WRITES_OFF} The buttons work again once Radarr writes are on.`}</p> : null}
            {problem ? <p className="hm-error" role="alert">{problem}</p> : null}
          </div>
        </div>
        {picking ? <ReleasePicker target={{ app: 'radarr', titleId: m.id, title: m.title }} onClose={() => setPicking(false)} /> : null}
        <div className="hm-panel">
          <p role="tablist">
            {(['details', 'history'] as const).map((t) => (
              <button key={t} type="button" role="tab" aria-selected={tab === t} className={`hm-pill${tab === t ? ' on' : ''}`} onClick={() => setTab(t)}>
                {t === 'details' ? 'Details' : 'History'}
              </button>
            ))}
          </p>
          {tab === 'details' ? (
            <dl className="hm-facts">
              <dt>File</dt>
              <dd>{m.file ? fileLine(m.file, advanced) : <span className={m.monitored && m.status === 'released' ? 'hm-error' : 'hm-muted'}>Missing</span>}</dd>
              {m.file && advanced ? <><dt>Path</dt><dd>{m.file.path}</dd></> : null}
              {m.file ? <><dt>Audio</dt><dd>{m.file.audio.join(', ') || '—'}</dd><dt>Subtitles</dt><dd>{m.file.subtitles.join(', ') || 'None'}</dd></> : null}
              {m.file && advanced ? <><dt>Video</dt><dd>{m.file.videoCodec ?? '—'}</dd></> : null}
              {status ? (
                <>
                  <dt>Now</dt>
                  <dd>{m.download?.kind === 'held'
                    ? <button type="button" className="hm-link" onClick={() => props.onNavigate('held-copies')}>{status}</button>
                    : <span className="hm-ok">{status}</span>}</dd>
                </>
              ) : null}
            </dl>
          ) : historyFailed ? <p className="hm-error" role="alert">{CANT_REACH}</p>
            : events === null ? <p className="hm-muted">Loading…</p>
              : events.length === 0 ? <p className="hm-muted">Nothing has happened to this movie yet.</p>
                : (
                  <table className="hm-table">
                    <thead><tr><th>When</th><th>What</th>{advanced ? <th>Release</th> : null}<th>Quality</th><th>Note</th></tr></thead>
                    <tbody>
                      {events.map((ev, i) => (
                        <tr key={i}>
                          <td>{new Date(ev.at).toLocaleString()}</td>
                          <td>{eventName(ev.kind)}</td>
                          {advanced ? <td>{ev.sourceTitle ?? '—'}</td> : null}
                          <td>{ev.quality ?? '—'}</td>
                          <td>{ev.message ?? ''}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
        </div>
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
