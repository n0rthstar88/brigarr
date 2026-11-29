import type { AppUpdateRow, UpdateJob, UpdatesView } from '@brigarr/contracts';
import { useCallback, useEffect, useState } from 'react';
import { checkUpdates, getUpdateJob, getUpdates, rollbackApp, signOut, updateAll, updateApp } from '../api';
import { AppSidebar } from '../components/AppSidebar';
import { ReleaseNotes } from '../components/ReleaseNotes';

const MB = 1024 ** 2;
const size = (b: number | null) => (b === null ? 'unknown size' : b >= 1024 * MB ? `${(b / 1024 / MB).toFixed(1)} GB` : `${Math.max(1, Math.round(b / MB))} MB`);
const stateText = (r: AppUpdateRow): string => {
  switch (r.state) {
    case 'update': return 'Update available';
    case 'rebuild': return 'Newer build of the same version';
    case 'released-not-ready': return `Released ${r.newVersion}, image not ready yet`;
    case 'pinned': return 'Pinned in the compose file';
    case 'refused': return r.refused ?? 'Not updated here';
    case 'unknown': return "Couldn't check";
    default: return 'Up to date';
  }
};
const JOB_TEXT: Record<UpdateJob['state'], string> = {
  running: 'Running…', updated: 'Updated', 'up-to-date': 'Already up to date', 'rolled-back': 'Rolled back', 'needs-you': 'Needs you',
  refused: 'Not started', interrupted: 'Interrupted',
};

function JobPanel({ job }: { job: UpdateJob }) {
  const done = job.steps.filter((s) => s.state !== 'running').length;
  return (
    <section className="hm-panel" aria-label={`Job ${job.service}`}>
      <p><strong>{JOB_TEXT[job.state]}</strong>{job.dryRun ? ' (dry run — nothing changed)' : ''}{job.error ? ` — ${job.error}` : ''}</p>
      <div className="hm-progress" aria-hidden="true"><div style={{ width: `${job.state === 'running' ? Math.min(95, done * 12) : 100}%` }} /></div>
      <ol>{job.steps.map((s, i) => <li key={i}>{s.name} — {s.state}{s.note ? `: ${s.note}` : ''}</li>)}</ol>
    </section>
  );
}

export function UpdatesPage(props: { onNavigate?(id: string): void }) {
  const [v, setV] = useState<UpdatesView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<AppUpdateRow | null>(null);
  const [rollingBack, setRollingBack] = useState<AppUpdateRow | null>(null);
  const [restore, setRestore] = useState(false);
  const [notesOpen, setNotesOpen] = useState<string | null>(null);
  const [job, setJob] = useState<UpdateJob | null>(null);
  const load = useCallback(() => { getUpdates().then((x) => { setV(x); setError(null); }, () => setError('Could not load updates.')); }, []);
  useEffect(load, [load]);
  useEffect(() => {
    if (!job || job.state !== 'running') return;
    const t = setTimeout(() => { getUpdateJob(job.id).then((j) => { setJob(j); if (j.state !== 'running') void refreshAfterJob(); }, () => undefined); }, 1500);
    return () => clearTimeout(t);
  }, [job, load]);
  /** After a job Brigarr checks again on its own: fetch the list until that check lands (at most a minute), so the rows aren't stale. */
  const refreshAfterJob = async () => {
    const before = v?.checkedAt ?? null;
    for (let i = 0; i < 30; i++) {
      try {
        const x = await getUpdates();
        setV(x);
        if (x.checkedAt !== before) return;
      } catch { /* try again */ }
      await new Promise((r) => setTimeout(r, 2000));
    }
  };
  const act = async (fn: () => Promise<UpdateJob>) => {
    setError(null);
    try { setJob(await fn()); } catch (e) { setError(e instanceof Error ? e.message : 'Could not start that.'); }
  };
  const updatable = v?.rows.filter((r) => r.state === 'update') ?? [];
  return (
    <div className="hm-shell">
      <AppSidebar active="updates" onSelect={(id) => id !== 'updates' && props.onNavigate?.(id)} onSignOut={() => void signOut()} />
      <main className="hm-main">
        <h1>Updates</h1>
        {error ? <p className="hm-error" role="alert">{error}</p> : null}
        {v === null ? <p className="hm-muted">Loading…</p> : !v.configured ? (
          <p className="hm-muted">Updater not set up. Install brigarr-updater on the media server and set UPDATER_URL (see deploy/media-host/README.md).</p>
        ) : (
          <>
            {v.dryRun ? <p className="hm-banner">Dry run: the updater only reports what it would do. Nothing on the media server changes.</p> : null}
            {v.error ? <p className="hm-error" role="alert">{v.error}</p> : null}
            <p className="hm-muted">
              Last checked {v.checkedAt ? new Date(v.checkedAt).toLocaleString() : 'never'}{' '}
              <button type="button" className="hm-pill" onClick={() => { void checkUpdates().then(setV, () => setError('Check failed.')); }}>Check now</button>
              {v.freeBytes !== null ? ` · Free on media server: ${size(v.freeBytes)}` : ''}
            </p>
            {job ? <JobPanel job={job} /> : null}
            <table className="hm-table">
              <thead><tr><th>App</th><th>Version</th><th>Status</th><th /></tr></thead>
              <tbody>
                {v.rows.map((r) => (
                  <tr key={r.service} aria-label={r.label}>
                    <td>{r.label}</td>
                    <td>{r.state === 'update' ? `${r.running ?? '?'} → ${r.newVersion}` : r.running ?? '—'}</td>
                    <td>
                      <span>{stateText(r)}</span>
                      {r.releases.length ? <> · <button type="button" className="hm-link" onClick={() => setNotesOpen(notesOpen === r.service ? null : r.service)}>What's new ({r.releases.length} release{r.releases.length === 1 ? '' : 's'})</button></> : null}
                      {r.notesError ? <span className="hm-muted"> · {r.notesError}</span> : null}
                      {notesOpen === r.service ? <ReleaseNotes releases={r.releases} /> : null}
                    </td>
                    <td>
                      {r.state === 'update' || r.state === 'rebuild' ? <button type="button" className="hm-btn" disabled={!!v.running || job?.state === 'running'} onClick={() => setPreview(r)}>Update…</button> : null}{' '}
                      {r.lastJob && r.lastJob.kind === 'update' && r.lastJob.state === 'updated' ? <button type="button" className="hm-pill" onClick={() => { setRestore(false); setRollingBack(r); }}>Roll back…</button> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p><button type="button" className="hm-btn" disabled={!updatable.length || !!v.running || job?.state === 'running'} onClick={() => { void updateAll().then(() => load(), (e: unknown) => setError(e instanceof Error ? e.message : 'Could not start.')); }}>Update all ({updatable.length})</button></p>
            {v.brigarr ? <p className="hm-muted">Brigarr {v.brigarr.running}{v.brigarr.newest ? ` · newest release ${v.brigarr.newest.name}` : ''}</p> : null}
          </>
        )}
        {preview ? (
          <div className="hm-panel" role="dialog" aria-label={`Update ${preview.label}`}>
            <h2>Update {preview.label}{preview.newVersion && preview.state === 'update' ? ` to ${preview.newVersion}` : ''}</h2>
            <p>Brigarr downloads the new image while {preview.label} keeps running, then stops it, makes a backup of about {size(preview.configBytes)}, starts the new version and checks it's healthy. If it isn't, the old version and settings go back by themselves.</p>
            <p>{preview.label} will be down for a minute or two{preview.service === 'jellyfin' ? ' (Jellyfin can take a few minutes)' : ''}.</p>
            {preview.releases.length ? <ReleaseNotes releases={preview.releases} /> : null}
            <p>
              <button type="button" className="hm-btn" onClick={() => { const r = preview; setPreview(null); void act(() => updateApp(r.service)); }}>Update</button>{' '}
              <button type="button" className="hm-pill" onClick={() => setPreview(null)}>Cancel</button>
            </p>
          </div>
        ) : null}
        {rollingBack && rollingBack.lastJob ? (
          <div className="hm-panel" role="dialog" aria-label={`Roll back ${rollingBack.label}`}>
            <h2>Roll back {rollingBack.label} to {rollingBack.lastJob.oldVersion ?? 'the earlier version'}</h2>
            <p>The old image goes back. Settings and data stay as they are now.</p>
            <label><input type="checkbox" checked={restore} onChange={(e) => setRestore(e.target.checked)} /> Also restore settings from the backup of {new Date(rollingBack.lastJob.startedAt).toLocaleString()}</label>
            {restore ? <p className="hm-error">This also brings back the old settings: everything {rollingBack.label} changed since {new Date(rollingBack.lastJob.startedAt).toLocaleString()} is lost.</p> : null}
            <p>
              <button type="button" className="hm-btn" onClick={() => { const r = rollingBack; setRollingBack(null); void act(() => rollbackApp(r.service, restore)); }}>Roll back</button>{' '}
              <button type="button" className="hm-pill" onClick={() => setRollingBack(null)}>Cancel</button>
            </p>
          </div>
        ) : null}
      </main>
    </div>
  );
}
