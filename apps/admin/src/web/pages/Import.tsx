import { ReleasePicker } from '../components/ReleasePicker';
import type { ImportAllResult, SearchHit, StuckItem, TargetSection } from '@brigarr/contracts';
import { SectionPicker } from '@brigarr/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ConflictError, addTitle, getEpisodes, getGuesses, getImport, importAll, importFiles, removeDownload, sendToHeld, signOut,
  type EpisodeOption,
} from '../api';
import { AddDownloadDialog } from '../components/AddDownloadDialog';
import { AppSidebar } from '../components/AppSidebar';
import { HeldNotice } from '../components/Progress';
import { TitleSearch } from '../components/TitleSearch';
import { SECTIONS_FOR, TARGET_LABELS } from '../labels';
import { IMPORT_PAGE_POLL_MS, OFFLINE_TEXT, POLL_FAILURES } from '../poll';
import { runningItem, useHeld, useImportCount, useNavigate } from '../running';
import { isSideFile, isVideoFile, simpleFileLine, simpleLanguageLine } from '../simple/downloads';
import { useViewMode } from '../view-mode';

type App = 'sonarr' | 'radarr';
const APP_NAME: Record<App, string> = { sonarr: 'Sonarr', radarr: 'Radarr' };
const SEND_TO_HELD_HINT = 'Send it to Held copies instead';
const NO_TRACKING = 'No app is tracking this download, so it can only be deleted.';

interface Row { season: number | null; episodeId: number | null }
const emptyRow: Row = { season: null, episodeId: null };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const asKind = (app: App) => (app === 'radarr' ? 'a movie' : 'a show');

function guessLine(item: StuckItem): string | null {
  const g = item.guess;
  if (!g) return null;
  const who = item.app ? APP_NAME[item.app] : 'Brigarr';
  const eps = g.episodes?.length ? ` episode ${g.episodes.join(', ')}` : '';
  const season = g.season !== undefined ? `, season ${g.season}${eps}` : '';
  return `${who} guessed: ${g.title}${season}.`;
}

function WorkPanel(props: { item: StuckItem; onDone(message: string): void; onChanged(): void }) {
  const { item } = props;
  const simple = useViewMode().mode === 'simple';
  const { held, setHeld } = useHeld();
  const navigate = useNavigate();
  const [picked, setPicked] = useState<SearchHit | null>(null);
  const [target, setTarget] = useState<{ app: App; id: number } | null>(null);
  const [needSection, setNeedSection] = useState(false);
  const [episodes, setEpisodes] = useState<EpisodeOption[] | null>(null);
  const [rows, setRows] = useState<Record<string, Row[]>>({});
  const [confirm, setConfirm] = useState<'search' | 'delete' | null>(null);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const mounted = useRef(true);
  const token = useRef(0);
  const pickToken = useRef(0);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const sendable = item.files.filter((f) => !isSideFile(f.name));
  const videos = item.files.filter((f) => isVideoFile(f.name));
  const failing = sendable.filter((f) => f.verdict !== 'pass');
  // A held copy whose files need James's yes goes back to Held copies with the title he picks (final review I1).
  const heldNeedsYes = item.key.startsWith('held:') && failing.length > 0;
  const needsHeld = !heldNeedsYes && (failing.length > 0 || (problem?.includes(SEND_TO_HELD_HINT) ?? false));
  const appName = item.app ? APP_NAME[item.app] : 'the app';

  /** The title is settled: for a show, fetch its episodes and pre-fill every file's pickers from the guesses. */
  async function useTitle(t: { app: App; id: number }) {
    const mine = ++token.current;
    setTarget(t);
    setEpisodes(null);
    setRows({});
    setProblem(null);
    if (t.app !== 'sonarr') return;
    try {
      const [eps, guesses] = await Promise.all([getEpisodes(t.id), getGuesses(item.key, t.id)]);
      if (!mounted.current || token.current !== mine) return;
      const byId = new Map(eps.map((e) => [e.id, e]));
      const next: Record<string, Row[]> = {};
      for (const f of videos) {
        const ids = guesses.find((g) => g.path === f.path)?.episodeIds ?? [];
        const guessed = ids.filter((id) => byId.has(id)).map((id) => ({ season: byId.get(id)!.season, episodeId: id }));
        next[f.path] = guessed.length ? guessed : [emptyRow];
      }
      setEpisodes(eps);
      setRows(next);
    } catch (e) {
      if (mounted.current && token.current === mine) setProblem(e instanceof Error ? e.message : 'Could not read the episodes.');
    }
  }

  function pick(h: SearchHit) {
    pickToken.current++;
    setPicked(h);
    setNeedSection(false);
    setProblem(null);
    if (h.inLibrary && h.id !== null) void useTitle({ app: h.app, id: h.id });
    else { token.current++; setTarget(null); setEpisodes(null); setRows({}); }
  }

  async function guarded(fn: () => Promise<void>, fallback: string) {
    setBusy(true);
    setProblem(null);
    setConfirm(null);
    setHeld(null);
    try {
      await fn();
    } catch (e) {
      if (e instanceof ConflictError && e.running) setHeld(e.running);
      else if (mounted.current) setProblem(e instanceof Error ? e.message : fallback);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  const add = (section: TargetSection | null) => guarded(async () => {
    if (!picked) return;
    const mine = pickToken.current;
    try {
      const t = await addTitle({ app: picked.app, tmdbId: picked.tmdbId, tvdbId: picked.tvdbId }, section);
      // James picked something else meanwhile: the title was added, but it is not what the highlight shows.
      if (!mounted.current || pickToken.current !== mine) return;
      setNeedSection(false);
      await useTitle(t);
    } catch (e) {
      if (!mounted.current || pickToken.current !== mine) return;
      if (e instanceof Error && !(e instanceof ConflictError) && e.message === 'Pick a section') setNeedSection(true);
      else throw e;
    }
  }, 'Could not add it.');

  // ---- what stops Import ----
  const missingEpisode = target?.app === 'sonarr'
    ? videos.find((f) => !(rows[f.path] ?? []).some((r) => r.episodeId !== null))
    : undefined;
  const byEp = new Map((episodes ?? []).map((e) => [e.id, e]));
  const owner = new Map<number, string>();
  let duplicate: string | null = null;
  for (const f of videos) {
    for (const id of new Set((rows[f.path] ?? []).flatMap((r) => (r.episodeId === null ? [] : [r.episodeId])))) {
      const other = owner.get(id);
      if (other !== undefined && duplicate === null) {
        const e = byEp.get(id);
        duplicate = `${other} and ${f.name} are both set to season ${e?.season ?? '?'} episode ${e?.episode ?? '?'}. Each episode can only be in one file.`;
      }
      owner.set(id, f.name);
    }
  }
  const importBlock: string | null =
    !target ? 'Pick what this is first.'
    : sendable.length === 0 ? 'There are no files to import yet.'
    : failing.length && !heldNeedsYes ? `${failing.map((f) => f.name).join(', ')} did not pass the check, so Import is off. ${SEND_TO_HELD_HINT}.`
    : target.app === 'sonarr' && episodes === null ? 'Loading the episodes…'
    : missingEpisode ? `Pick an episode for ${missingEpisode.name}.`
    : duplicate ? duplicate
    : null;

  /** Only the panel James is still looking at reports back. */
  const done = (m: string) => { if (mounted.current) props.onDone(m); };

  const doImport = () => guarded(async () => {
    if (!target) return;
    const res = await importFiles(item.key, {
      app: target.app,
      id: target.id,
      files: sendable.map((f) => {
        const ids = target.app === 'sonarr' && isVideoFile(f.name)
          ? [...new Set((rows[f.path] ?? []).flatMap((r) => (r.episodeId === null ? [] : [r.episodeId])))]
          : [];
        return { path: f.path, ...(ids.length ? { episodeIds: ids } : {}) };
      }),
    });
    if (res.held) {
      done(`It's on Held copies now with the title you picked; approve or reject it there.`);
      return;
    }
    done(`Sent ${plural(sendable.length, 'file', 'files')} to ${APP_NAME[target.app]}. It will show in your library once ${APP_NAME[target.app]} has imported them.`);
  }, 'Could not import.');

  const toHeld = () => guarded(async () => {
    await sendToHeld(item.key);
    done('Sent to Held copies. Decide there.');
  }, 'Could not send it to Held copies.');

  const del = (search: boolean) => guarded(async () => {
    await removeDownload(item.key, search);
    done(search ? 'Deleted. The app will search for another copy.' : 'Deleted.');
  }, 'Could not delete it.');

  function setRow(path: string, i: number, patch: Partial<Row>) {
    setRows((r) => ({ ...r, [path]: (r[path] ?? [emptyRow]).map((x, j) => (j === i ? { ...x, ...patch } : x)) }));
  }
  const seasons = [...new Set((episodes ?? []).map((e) => e.season))].sort((a, b) => a - b);
  const sections = picked ? SECTIONS_FOR[picked.kind] : [];

  const retarget = target && (item.app === null || item.app !== target.app);
  const allPass = sendable.length > 0 && sendable.every((f) => f.verdict === 'pass');

  return (
    <div className="hm-panel" aria-label="Work panel">
      <h3>{item.name}</h3>
      <p className="hm-muted">{item.why}</p>
      {guessLine(item) ? <p>{guessLine(item)}</p> : null}
      {item.waitingOnItsOwn ? <p className="hm-wa">{`${appName} will import this on its own once the title is out`}</p> : null}
      {item.appMessages.length ? (
        <div>
          <h4>What the app said</h4>
          <ul>{item.appMessages.map((m, i) => <li key={`${i}-${m}`} className="hm-muted">{m}</li>)}</ul>
        </div>
      ) : null}
      {!simple ? <p className="hm-muted">{`Key ${item.key} · app ${item.app ?? 'none'}`}</p> : null}

      <h4>Checks</h4>
      {allPass ? <p className="hm-ok">Every file passed the check ✓</p> : null}
      <ul>
        {item.files.filter((f) => !isSideFile(f.name)).map((f) => (
          <li key={f.path}>
            <span>{f.name}</span>
            <div className={f.verdict === 'pass' ? 'hm-ok' : 'hm-muted'}>{simpleFileLine(f)}</div>
            {f.verdict === 'pass' && simpleLanguageLine(f) ? <div className="hm-muted">{simpleLanguageLine(f)}</div> : null}
            {f.notes.filter((n) => n.trim() !== '' && !simpleFileLine(f).endsWith(n)).map((n) => <div key={n} className="hm-muted">{n}</div>)}
            {!simple ? (
              <div className="hm-muted">
                <div>{f.path}</div>
                <div>{`${f.verdict}${f.reasons.length ? ` (${f.reasons.join(', ')})` : ''} · audio ${f.audio.join(', ') || 'none'} · subtitles ${f.subtitles.join(', ') || 'none'} · ${f.resolution ?? 'no picture size'} · ${f.runtimeMin ?? '?'} of ${f.expectedMin ?? '?'} min`}</div>
              </div>
            ) : null}
          </li>
        ))}
        {sendable.length === 0 ? <li className="hm-muted">No files yet.</li> : null}
      </ul>

      <h4>What is it?</h4>
      <TitleSearch initial={item.guess?.title ?? ''} picked={picked} onPick={pick} disabled={busy} />
      {picked && !picked.inLibrary ? (
        <div className="hm-banner">
          <p>{`${picked.title} is not in your library yet. Add it to ${APP_NAME[picked.app]} first (nothing is searched for).`}</p>
          {needSection ? (
            <div>
              <p>Brigarr isn't sure where this belongs. Pick a section.</p>
              <SectionPicker
                options={sections.map((s) => ({ id: s, label: TARGET_LABELS[s] }))}
                value={null}
                suggested={null}
                onPick={(id) => void add(id as TargetSection)}
              />
            </div>
          ) : (
            <button type="button" className="hm-btn" disabled={busy} onClick={() => void add(null)}>{`Add to ${APP_NAME[picked.app]}`}</button>
          )}
        </div>
      ) : null}
      {retarget ? <p className="hm-wa">{`This will go to ${APP_NAME[target.app]} as ${asKind(target.app)}`}</p> : null}

      {target?.app === 'sonarr' && episodes ? (
        <table className="hm-table">
          <tbody>
            {videos.map((f) => (
              <tr key={f.path}>
                <td>{f.name}</td>
                <td>
                  {(rows[f.path] ?? [emptyRow]).map((r, i) => {
                    const sfx = i === 0 ? '' : ` (${i + 1})`;
                    const inSeason = episodes.filter((e) => e.season === r.season);
                    return (
                      <div key={i}>
                        <label>Season{' '}
                          <select
                            className="hm-select" aria-label={`Season for ${f.name}${sfx}`} value={r.season ?? ''}
                            onChange={(e) => setRow(f.path, i, { season: e.target.value === '' ? null : Number(e.target.value), episodeId: null })}
                          >
                            <option value="">Pick…</option>
                            {seasons.map((s) => <option key={s} value={s}>{s}</option>)}
                          </select>
                        </label>{' '}
                        <label>Episode{' '}
                          <select
                            className="hm-select" aria-label={`Episode for ${f.name}${sfx}`} value={r.episodeId ?? ''} disabled={r.season === null}
                            onChange={(e) => setRow(f.path, i, { episodeId: e.target.value === '' ? null : Number(e.target.value) })}
                          >
                            <option value="">Pick…</option>
                            {inSeason.map((e) => <option key={e.id} value={e.id}>{`${e.episode}${e.title ? ` · ${e.title}` : ''}`}</option>)}
                          </select>
                        </label>
                      </div>
                    );
                  })}
                  <button type="button" className="hm-pill" onClick={() => setRows((all) => ({ ...all, [f.path]: [...(all[f.path] ?? []), emptyRow] }))}>Another episode in this file</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}

      <p>
        <button type="button" className="hm-btn" disabled={busy || importBlock !== null} onClick={() => void doImport()}>
          {heldNeedsYes ? 'Send to Held copies with this title' : `Import ${plural(sendable.length, 'file', 'files')}`}
        </button>{' '}
        {needsHeld ? <button type="button" className="hm-pill" disabled={busy} onClick={() => void toHeld()}>Send to Held copies</button> : null}
      </p>
      {duplicate ? <p className="hm-wa" role="alert">{duplicate}</p> : null}
      {importBlock && importBlock !== duplicate ? <p className="hm-muted">{importBlock}</p> : null}

      <p>
        <button type="button" className="hm-pill" disabled={busy || item.app === null} onClick={() => setConfirm('search')}>Delete and search again</button>{' '}
        <button type="button" className="hm-pill" disabled={busy} onClick={() => setConfirm('delete')}>Just delete</button>{' '}
        <button type="button" className="hm-pill" disabled={busy} onClick={() => setPicking(true)}>Pick another release</button>
      </p>
      {picking ? (
        <ReleasePicker
          key={target ? `${target.app}:${target.id}` : 'search'}
          {...(target && picked ? { target: { app: target.app, titleId: target.id, title: picked.title, season: item.guess?.season ?? null } } : { initialTerm: item.guess?.title ?? '' })}
          onClose={() => setPicking(false)}
        />
      ) : null}
      {item.app === null ? <p className="hm-muted">{NO_TRACKING}</p> : null}
      {confirm ? (
        <div className="hm-banner" data-testid="import-confirm">
          {confirm === 'search' ? (
            <p>{`This removes the download from ${appName}'s queue and deletes its files, blocks this release so it isn't picked again, and ${appName} searches for another.`}</p>
          ) : (
            <p>{`This removes the download${item.app ? ` from ${appName}'s queue` : ''} and deletes its files. Nothing is blocked and nothing is searched for.`}</p>
          )}
          <button type="button" className="hm-btn" disabled={busy} onClick={() => void del(confirm === 'search')}>{confirm === 'search' ? 'Yes, delete and search again' : 'Yes, just delete'}</button>{' '}
          <button type="button" className="hm-pill" onClick={() => setConfirm(null)}>Cancel</button>
        </div>
      ) : null}

      {held ? <HeldNotice held={held} onShow={() => navigate(runningItem(held) ?? 'moves')} /> : null}
      {problem ? <p className="hm-error" role="alert">{problem}</p> : null}
    </div>
  );
}

export function ImportPage(props: { onNavigate?(id: string): void }) {
  const [items, setItems] = useState<StuckItem[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [offline, setOffline] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const { setCount } = useImportCount();
  const mounted = useRef(true);
  const failures = useRef(0);
  const loaded = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const load = useCallback(async () => {
    try {
      const list = await getImport();
      if (!mounted.current) return;
      failures.current = 0;
      loaded.current = true;
      setItems(list);
      setCount(list.length);
      setLoadError(false);
      setOffline(false);
    } catch {
      if (!mounted.current) return;
      failures.current++;
      if (!loaded.current) setLoadError(true);
      else if (failures.current >= POLL_FAILURES) setOffline(true);
    }
  }, [setCount]);

  useEffect(() => {
    void load();
    const t = setInterval(() => { if (!document.hidden) void load(); }, IMPORT_PAGE_POLL_MS);
    const seen = () => { if (!document.hidden) void load(); };
    document.addEventListener('visibilitychange', seen);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', seen); };
  }, [load]);

  const current = items?.find((i) => i.key === selected) ?? null;

  return (
    <div className={`hm-shell${menuOpen ? ' open' : ''}`}>
      <AppSidebar active="import" onSelect={(id) => { setMenuOpen(false); if (id !== 'import') props.onNavigate?.(id); }} onSignOut={() => void signOut()} />
      <main className="hm-main">
        <button type="button" className="hm-pill hm-menu" onClick={() => setMenuOpen((o) => !o)}>☰ Menu</button>
        <h2>Import</h2>
        <p><button type="button" className="hm-btn" onClick={() => { setAdding(true); setNotice(null); }}>Add a download</button></p>
        {loadError ? <div className="hm-banner" role="status">Could not load the downloads.</div> : null}
        {offline ? <div className="hm-banner" role="status">{OFFLINE_TEXT}</div> : null}
        {notice ? <div className="hm-banner" role="status">{notice}</div> : null}
        {adding ? <AddDownloadDialog onClose={() => setAdding(false)} onAdded={(m) => { setAdding(false); setNotice(m); void load(); }} /> : null}

        {items === null ? (loadError ? null : <p className="hm-muted">Loading…</p>) : items.length === 0 ? (
          <p className="hm-ok">Nothing is stuck ✓</p>
        ) : (
          <>
            <p className="hm-muted">{`${plural(items.length, 'download', 'downloads')} couldn't go into your library on their own.`}</p>
            <ImportAll count={items.length} onDone={(m) => { setNotice(m); setSelected(null); void load(); }} />
            <div className="hm-import">
              <div className="hm-import-list">
                {items.map((i) => (
                  <button
                    key={i.key} type="button" data-testid="import-item" aria-pressed={i.key === selected}
                    className={`hm-import-item${i.key === selected ? ' cur' : ''}`}
                    onClick={() => { setSelected(i.key); setNotice(null); }}
                  >
                    <span className={`hm-tile ${i.waitingOnItsOwn ? 'wa' : 'bad'}`} aria-hidden="true">{i.waitingOnItsOwn ? '!' : '✗'}</span>
                    <span>
                      <span className="hm-import-name">{i.name}</span>
                      <span className="hm-muted hm-import-sub">{i.why}</span>
                    </span>
                  </button>
                ))}
              </div>
              <div className="hm-import-work">
                {current ? (
                  <WorkPanel
                    key={current.key} item={current}
                    onChanged={() => void load()}
                    onDone={(m) => { setNotice(m); setSelected(null); void load(); }}
                  />
                ) : <p className="hm-muted">Pick a download on the left to fix it.</p>}
              </div>
            </div>
          </>
        )}
      </main>
    </div>
  );
}

/** What Import all did, as one line for the notice banner. */
export function importAllSummary(r: ImportAllResult): string {
  const parts: string[] = [];
  if (r.imported.length) parts.push(`Imported ${plural(r.imported.length, 'download', 'downloads')}.`);
  const unmatched = r.imported.flatMap((i) => i.unmatched);
  if (unmatched.length) parts.push(`Left out (no episode in the name): ${unmatched.join(', ')}.`);
  if (r.skipped.length) parts.push(`Not imported: ${r.skipped.map((s) => `${s.name} (${s.why})`).join('; ')}`);
  return parts.length ? parts.join(' ') : 'Nothing to import.';
}

/** Import all: James 2026-12-04, every check overridden, after one yes. */
function ImportAll(props: { count: number; onDone: (message: string) => void }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true);
    try {
      props.onDone(importAllSummary(await importAll()));
    } catch (e) {
      props.onDone(e instanceof Error ? e.message : 'Import all failed.');
    } finally {
      setBusy(false);
      setAsking(false);
    }
  }
  if (!asking) {
    return <p><button type="button" className="hm-btn" disabled={busy} onClick={() => setAsking(true)}>Import all</button></p>;
  }
  return (
    <div className="hm-banner" role="alert">
      <p>{`Import ${plural(props.count, 'download', 'downloads')}, skipping every check (language, length, size and the apps' own rejections)? Each file goes to the episode its name says.`}</p>
      <button type="button" className="hm-btn" disabled={busy} onClick={() => void run()}>{busy ? 'Importing…' : 'Yes, import all'}</button>{' '}
      <button type="button" className="hm-pill" disabled={busy} onClick={() => setAsking(false)}>Cancel</button>
    </div>
  );
}
