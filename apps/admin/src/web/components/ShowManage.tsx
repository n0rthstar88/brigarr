// Show page step 2: the rest of Sonarr's series header as dialogs — Preview Rename, Manage Episodes (delete files),
// History, Edit (path through Moves), Delete show. The server backs Sonarr up first and logs every change.
import type { Drive, EpisodeFileView, EpisodeView, RenameItem, SeriesHistoryEvent, ShowDetails, ShowEdit, ShowEditView } from '@brigarr/contracts';
import { sameSizeText, sizeText } from '@brigarr/contracts';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ConflictError, deleteShow, deleteShowFiles, getCommand, getLayout, getRenamePreview, getSeriesHistory, getShowEdit, renameShowFiles, saveShowEdit,
} from '../api';
import { POLL_MS } from '../poll';
import { eventName, fileLine } from '../simple/show';
import { MoveDialog } from './MoveDialog';

export type ManageDialog = 'rename' | 'manage' | 'history' | 'edit' | 'delete';

const errText = (e: unknown) => (e instanceof ConflictError || e instanceof Error ? e.message : 'Could not do that.');
const pad = (n: number) => String(n).padStart(2, '0');

/** "S01E13" or "S01E14–E16" for a file, from the episodes it holds. */
export function fileLabel(file: EpisodeFileView, episodes: EpisodeView[]): string {
  const eps = episodes.filter((e) => file.episodeIds.includes(e.id)).sort((a, b) => a.episode - b.episode);
  if (eps.length === 0) return file.relativePath;
  const s = `S${pad(eps[0]!.season)}E${pad(eps[0]!.episode)}`;
  return eps.length > 1 ? `${s}–E${pad(eps[eps.length - 1]!.episode)}` : s;
}

function Dialog(props: { label: string; children: ReactNode; onClose(): void }) {
  return (
    <div className="hm-panel hm-picker-dialog" role="dialog" aria-label={props.label}>
      <h3>{props.label}</h3>
      {props.children}
      <p><button type="button" className="hm-pill" onClick={props.onClose}>Close</button></p>
    </div>
  );
}

function useLive() {
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  return live;
}

export function RenameDialog(props: { showId: number; pollMs?: number; onClose(): void; onDone(): void }) {
  const live = useLive();
  const [items, setItems] = useState<RenameItem[] | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [state, setState] = useState<'idle' | 'running' | 'done' | 'failed'>('idle');
  const [problem, setProblem] = useState<string | null>(null);
  const [commandId, setCommandId] = useState<number | null>(null);

  useEffect(() => {
    getRenamePreview(props.showId).then((x) => { if (live.current) { setItems(x); setPicked(new Set(x.map((i) => i.fileId))); } },
      (e) => { if (live.current) setProblem(errText(e)); });
  }, [props.showId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (state !== 'running' || commandId === null) return;
    const t = setInterval(() => {
      getCommand(props.showId, commandId).then((c) => {
        if (!live.current || c.state === 'queued' || c.state === 'running') return;
        setState(c.state === 'done' ? 'done' : 'failed');
        props.onDone();
      }, () => {});
    }, props.pollMs ?? POLL_MS);
    return () => clearInterval(t);
  }, [state, commandId]); // eslint-disable-line react-hooks/exhaustive-deps

  async function go() {
    setState('running');
    setProblem(null);
    try {
      const ids = items!.filter((i) => picked.has(i.fileId)).map((i) => i.fileId);
      const id = await renameShowFiles(props.showId, ids);
      if (live.current) setCommandId(id);
    } catch (e) {
      if (live.current) { setState('failed'); setProblem(errText(e)); }
    }
  }

  const n = picked.size;
  return (
    <Dialog label="Preview Rename" onClose={props.onClose}>
      {items === null ? (problem ? null : <p className="hm-muted">Asking Sonarr…</p>)
        : items.length === 0 ? <p className="hm-ok">Every file already has the right name.</p> : (
          <>
            <table className="hm-table">
              <thead><tr><th /><th>Now</th><th>Will be</th></tr></thead>
              <tbody>
                {items.map((i) => (
                  <tr key={i.fileId}>
                    <td><input type="checkbox" aria-label={`Rename ${i.existing}`} checked={picked.has(i.fileId)} disabled={state === 'running'}
                      onChange={() => setPicked((p) => { const x = new Set(p); if (x.has(i.fileId)) x.delete(i.fileId); else x.add(i.fileId); return x; })} /></td>
                    <td>{i.existing}</td>
                    <td>{i.renamed}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="hm-muted">Sonarr is backed up first.</p>
            <p>
              <button type="button" className="hm-btn" disabled={n === 0 || state === 'running' || state === 'done'} onClick={() => void go()}>
                {`Rename ${n} file${n === 1 ? '' : 's'}`}
              </button>{' '}
              {state === 'running' ? <span className="hm-muted">Renaming…</span> : state === 'done' ? <span className="hm-ok">Rename finished</span> : null}
            </p>
          </>
        )}
      {problem ? <p className="hm-error" role="alert">{problem}</p> : state === 'failed' ? <p className="hm-error" role="alert">The rename did not work. Try again.</p> : null}
    </Dialog>
  );
}

export function ManageEpisodesDialog(props: { show: ShowDetails; advanced: boolean; onClose(): void; onDone(): void }) {
  const live = useLive();
  const episodes = props.show.seasons.flatMap((s) => s.episodes);
  const files = [...props.show.files].sort((a, b) => fileLabel(a, episodes).localeCompare(fileLabel(b, episodes)));
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const total = sizeText(files.filter((f) => picked.has(f.id)).reduce((n, f) => n + f.sizeBytes, 0));
  const n = picked.size;

  async function go() {
    setBusy(true);
    setProblem(null);
    try {
      await deleteShowFiles(props.show.id, props.show.files.filter((f) => picked.has(f.id)).map((f) => f.id), typed);
      if (live.current) { setDone(true); setPicked(new Set()); setTyped(''); props.onDone(); }
    } catch (e) {
      if (live.current) setProblem(errText(e));
    } finally {
      if (live.current) setBusy(false);
    }
  }

  return (
    <Dialog label="Manage Episodes" onClose={props.onClose}>
      {files.length === 0 ? <p className="hm-muted">This show has no files.</p> : (
        <ul className="hm-filelist">
          {files.map((f) => (
            <li key={f.id}>
              <label>
                <input type="checkbox" checked={picked.has(f.id)} disabled={busy}
                  onChange={() => { setDone(false); setPicked((p) => { const x = new Set(p); if (x.has(f.id)) x.delete(f.id); else x.add(f.id); return x; }); }} />{' '}
                {`${fileLabel(f, episodes)} · ${fileLine(f, props.advanced)}`}
              </label>
              {props.advanced ? <div className="hm-muted">{f.relativePath}</div> : null}
            </li>
          ))}
        </ul>
      )}
      {n > 0 ? (
        <>
          <p className="hm-error">{`This deletes ${n} file${n === 1 ? '' : 's'} (${total}) from disk. Sonarr is backed up first; the files can't be brought back.`}</p>
          <label>{`Type ${total} to confirm `}<input type="text" value={typed} disabled={busy} onChange={(e) => setTyped(e.target.value)} /></label>{' '}
          <button type="button" className="hm-btn" disabled={busy || !sameSizeText(typed, total)} onClick={() => void go()}>{`Delete ${n} file${n === 1 ? '' : 's'}`}</button>
        </>
      ) : null}
      {done ? <p className="hm-ok">Deleted.</p> : null}
      {problem ? <p className="hm-error" role="alert">{problem}</p> : null}
    </Dialog>
  );
}

export function SeriesHistoryDialog(props: { showId: number; advanced: boolean; onClose(): void }) {
  const live = useLive();
  const [events, setEvents] = useState<SeriesHistoryEvent[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    getSeriesHistory(props.showId).then((x) => { if (live.current) setEvents(x); }, (e) => { if (live.current) setProblem(errText(e)); });
  }, [props.showId]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Dialog label="History" onClose={props.onClose}>
      {problem ? <p className="hm-error" role="alert">{problem}</p>
        : events === null ? <p className="hm-muted">Loading…</p>
          : events.length === 0 ? <p className="hm-muted">Nothing has happened to this show yet.</p> : (
            <table className="hm-table">
              <thead><tr><th>When</th><th>Episode</th><th>What</th>{props.advanced ? <th>Release</th> : null}<th>Quality</th><th>Note</th></tr></thead>
              <tbody>
                {events.map((ev, i) => (
                  <tr key={i}>
                    <td>{new Date(ev.at).toLocaleString()}</td>
                    <td>{ev.episode ?? '—'}</td>
                    <td>{eventName(ev.kind)}</td>
                    {props.advanced ? <td>{ev.sourceTitle ?? '—'}</td> : null}
                    <td>{ev.quality ?? '—'}</td>
                    <td>{ev.message ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
    </Dialog>
  );
}

export function EditShowDialog(props: { show: ShowDetails; onClose(): void; onDone(): void; onMoveStarted(): void }) {
  const live = useLive();
  const [view, setView] = useState<ShowEditView | null>(null);
  const [edit, setEdit] = useState<ShowEdit | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [drives, setDrives] = useState<Drive[] | null>(null);
  const [moving, setMoving] = useState(false);

  useEffect(() => {
    getShowEdit(props.show.id).then((v) => { if (live.current) { setView(v); setEdit(v.edit); } }, (e) => { if (live.current) setProblem(errText(e)); });
  }, [props.show.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const set = <K extends keyof ShowEdit>(k: K, v: ShowEdit[K]) => { setSaved(false); setEdit((e) => (e ? { ...e, [k]: v } : e)); };

  async function save() {
    if (!edit) return;
    setBusy(true);
    setProblem(null);
    try {
      await saveShowEdit(props.show.id, edit);
      if (live.current) { setSaved(true); props.onDone(); }
    } catch (e) {
      if (live.current) setProblem(errText(e));
    } finally {
      if (live.current) setBusy(false);
    }
  }

  async function move() {
    try {
      const l = await getLayout();
      if (live.current) { setDrives(l.drives); setMoving(true); }
    } catch (e) {
      if (live.current) setProblem(errText(e));
    }
  }

  const label = `Edit ${props.show.title}`;
  return (
    <Dialog label={label} onClose={props.onClose}>
      {!view || !edit ? (problem ? null : <p className="hm-muted">Asking Sonarr…</p>) : (
        <div className="hm-form">
          <p><label><input type="checkbox" checked={edit.monitored} onChange={(e) => set('monitored', e.target.checked)} /> Monitored</label></p>
          <p><label>Monitor new seasons{' '}
            <select value={edit.monitorNewItems} onChange={(e) => set('monitorNewItems', e.target.value as ShowEdit['monitorNewItems'])}>
              <option value="all">All new seasons</option><option value="none">None</option>
            </select></label></p>
          <p><label>Quality profile{' '}
            <select value={edit.qualityProfileId} onChange={(e) => set('qualityProfileId', Number(e.target.value))}>
              {view.qualityProfiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select></label></p>
          <p><label>Series type{' '}
            <select value={edit.seriesType} onChange={(e) => set('seriesType', e.target.value as ShowEdit['seriesType'])}>
              <option value="standard">Standard</option><option value="daily">Daily</option><option value="anime">Anime</option>
            </select></label></p>
          <p><label><input type="checkbox" checked={edit.seasonFolder} onChange={(e) => set('seasonFolder', e.target.checked)} /> Season folders</label></p>
          {view.tags.length > 0 ? (
            <fieldset><legend>Tags</legend>
              {view.tags.map((t) => (
                <label key={t.id}>
                  <input type="checkbox" checked={edit.tags.includes(t.id)}
                    onChange={() => set('tags', edit.tags.includes(t.id) ? edit.tags.filter((x) => x !== t.id) : [...edit.tags, t.id])} />{' '}{t.label}{' '}
                </label>
              ))}
            </fieldset>
          ) : null}
          <p className="hm-muted">{`Folder: ${props.show.path}. To move it, use Move… (Brigarr's Moves).`}</p>
          <p>
            <button type="button" className="hm-btn" disabled={busy} onClick={() => void save()}>Save</button>{' '}
            <button type="button" className="hm-pill" onClick={() => void move()}>Move…</button>{' '}
            {saved ? <span className="hm-ok">Saved</span> : null}
          </p>
          <p className="hm-muted">Sonarr is backed up before the change.</p>
        </div>
      )}
      {moving && drives ? (
        <MoveDialog keys={[`sonarr:${props.show.id}`]} drives={drives} onClose={() => setMoving(false)} onStarted={props.onMoveStarted} />
      ) : null}
      {problem ? <p className="hm-error" role="alert">{problem}</p> : null}
    </Dialog>
  );
}

export function DeleteShowDialog(props: { show: ShowDetails; onClose(): void; onDeleted(): void }) {
  const live = useLive();
  const [deleteFiles, setDeleteFiles] = useState(false);
  const [addExclusion, setAddExclusion] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const norm = (t: string) => t.trim().replace(/\s+/g, ' ').toLowerCase();
  const matches = norm(typed) === norm(props.show.title);

  async function go() {
    setBusy(true);
    setProblem(null);
    try {
      await deleteShow(props.show.id, { deleteFiles, addExclusion, confirm: typed });
      if (live.current) props.onDeleted();
    } catch (e) {
      if (live.current) { setProblem(errText(e)); setBusy(false); }
    }
  }

  return (
    <Dialog label={`Delete ${props.show.title}`} onClose={props.onClose}>
      <p><label><input type="checkbox" checked={deleteFiles} disabled={busy} onChange={(e) => setDeleteFiles(e.target.checked)} />{' '}
        {`Delete the files too (${sizeText(props.show.files.reduce((n, f) => n + f.sizeBytes, 0))})`}</label></p>
      <p><label><input type="checkbox" checked={addExclusion} disabled={busy} onChange={(e) => setAddExclusion(e.target.checked)} />{' '}
        Don't let import lists add it again</label></p>
      <p className="hm-error">{deleteFiles
        ? "Sonarr forgets the show and its files are deleted from disk. Sonarr is backed up first; the files can't be brought back."
        : 'Sonarr forgets the show; the files stay on disk. Sonarr is backed up first.'}</p>
      <label>{"Type the show's title to confirm "}<input type="text" value={typed} disabled={busy} onChange={(e) => setTyped(e.target.value)} /></label>{' '}
      <button type="button" className="hm-btn" disabled={busy || !matches} onClick={() => void go()}>Delete the show</button>
      {problem ? <p className="hm-error" role="alert">{problem}</p> : null}
    </Dialog>
  );
}
