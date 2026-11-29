import type { JellyfinUserAudit, WatchHistoryCount } from '@brigarr/contracts';
import { Banner } from '@brigarr/ui';
import { useEffect, useState } from 'react';
import { useViewMode } from '../view-mode';
import { countWatchHistory, getJellyfinUsers, getPeople, savePerson } from '../api';
import type { PersonSettings } from '@brigarr/contracts';

const yesNo = (b: boolean) => (b ? 'yes' : 'no');

const UNMATCHED_TEXT: Record<keyof WatchHistoryCount['unmatched'], string> = {
  'not-in-library': 'not in the library',
  'no-episode-number': 'no episode number',
  'no-provider-id': 'no TMDB/TVDB id',
};

function watchSummary(c: WatchHistoryCount): string {
  const notMatched = c.entries - c.matched;
  const reasons = Object.entries(c.unmatched)
    .filter(([, n]) => (n ?? 0) > 0)
    .map(([k, n]) => `${n} ${UNMATCHED_TEXT[k as keyof WatchHistoryCount['unmatched']]}`)
    .join(', ');
  return `${c.entries.toLocaleString()} entries across ${c.users} users: ${c.matched.toLocaleString()} matched, ${notMatched.toLocaleString()} not matched${reasons ? ` (${reasons})` : ''}`;
}

function WatchHistoryCheck() {
  const [text, setText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true);
    const r = await countWatchHistory().catch(() => ({ error: 'Could not reach Jellyfin.' }));
    setText('error' in r ? r.error : watchSummary(r));
    setBusy(false);
  }
  return (
    <div className="hm-panel">
      <h3>Watch history</h3>
      <p className="hm-muted">Counts every account's played items, resume points and favorites, and how many match library titles. Nothing is saved.</p>
      <button type="button" className="hm-btn" disabled={busy} onClick={() => void run()}>Check watch history (read-only)</button>
      {text ? <p>{text}</p> : null}
    </div>
  );
}


/** Per person: auto-approve and request limits (off by default; Seerr's settings replace them at cutover). */
export function RequestSettings() {
  const [people, setPeople] = useState<PersonSettings[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { getPeople().then((r) => setPeople(r.people), () => setError('Could not load the people list.')); }, []);
  async function save(next: PersonSettings) {
    setPeople((list) => (list ?? []).map((p) => (p.jellyfinId === next.jellyfinId ? next : p)));
    try { await savePerson(next); setError(null); } catch { setError(`Could not save ${next.name}.`); }
  }
  const limit = (p: PersonSettings, key: 'movieLimit' | 'seasonLimit', noun: string) => (
    <label className="hm-muted">
      <input type="checkbox" checked={p[key] !== null} aria-label={`${noun} limit for ${p.name}`} onChange={(e) => void save({ ...p, [key]: e.target.checked ? { count: 5, days: 7 } : null })} />{' '}
      {p[key] ? <>
        <input type="number" min={1} max={1000} value={p[key]!.count} aria-label={`${noun}s allowed for ${p.name}`} onChange={(e) => void save({ ...p, [key]: { ...p[key]!, count: Math.max(1, Number(e.target.value) || 1) } })} style={{ width: 56 }} /> {noun}s every{' '}
        <input type="number" min={1} max={365} value={p[key]!.days} aria-label={`days for ${p.name}'s ${noun} limit`} onChange={(e) => void save({ ...p, [key]: { ...p[key]!, days: Math.max(1, Number(e.target.value) || 1) } })} style={{ width: 56 }} /> days
      </> : `No ${noun} limit`}
    </label>
  );
  return (
    <div className="hm-panel">
      <h3>Requests per person</h3>
      <p className="hm-muted">Requests wait for you unless the person is auto-approved. Limits are off unless set.</p>
      {error ? <p className="hm-error" role="alert">{error}</p> : null}
      {people === null ? <p className="hm-muted">Loading…</p> : (
        <table className="hm-table">
          <thead><tr><th>Name</th><th>Auto-approve</th><th>Movies</th><th>Seasons</th></tr></thead>
          <tbody>{people.map((p) => (
            <tr key={p.jellyfinId}>
              <td>{p.name}</td>
              <td><input type="checkbox" aria-label={`Auto-approve ${p.name}`} checked={p.autoApprove} onChange={(e) => void save({ ...p, autoApprove: e.target.checked })} /></td>
              <td>{limit(p, 'movieLimit', 'movie')}</td>
              <td>{limit(p, 'seasonLimit', 'season')}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
    </div>
  );
}

export function AccountsPage() {
  const simple = useViewMode().mode === 'simple';
  const [users, setUsers] = useState<JellyfinUserAudit[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    getJellyfinUsers()
      .then((r) => {
        setUsers(r.users);
        setError(r.error ? 'Jellyfin refused the key — make an admin API key in Dashboard → API Keys' : null);
      })
      .catch(() => setError('Could not load Jellyfin accounts.'))
      .finally(() => setLoaded(true));
  }, []);

  return (
    <section>
      <h2>Jellyfin accounts</h2>
      <p className="hm-muted">{simple ? 'Read-only list from Jellyfin.' : 'Read-only report. Kid / Member / Admin marks come with the guest side (phase 6).'}</p>
      {error ? <Banner>{error}</Banner> : null}
      {simple ? (
        <table className="hm-table">
          <thead><tr><th>Name</th><th>Role</th><th>Access</th><th>Last active</th></tr></thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id}>
                <td>{u.name}</td>
                <td>{u.isAdmin ? <span className="hm-pill on">Admin</span> : null}</td>
                <td>{u.allLibraries ? 'Sees everything' : u.libraries.length > 0 ? `Only sees: ${u.libraries.join(', ')}` : 'Sees nothing'}</td>
                <td>{u.lastActivity ? new Date(u.lastActivity).toLocaleString() : 'never'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <table className="hm-table">
          <thead>
            <tr>
              <th>Name</th><th>Admin</th><th>All libraries</th><th>Libraries</th>
              <th>Parental rating</th><th>Disabled</th><th>Hidden</th><th>Last active</th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id}>
                <td>{u.name}</td>
                <td>{yesNo(u.isAdmin)}</td>
                <td>{yesNo(u.allLibraries)}</td>
                <td>{u.allLibraries ? 'all' : u.libraries.join(', ') || 'none'}</td>
                <td>{u.maxParentalRating ?? 'none'}</td>
                <td>{yesNo(u.isDisabled)}</td>
                <td>{yesNo(u.isHidden)}</td>
                <td>{u.lastActivity ? new Date(u.lastActivity).toLocaleString() : 'never'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {loaded && !error && users.length === 0 ? <p className="hm-muted">No accounts found.</p> : null}
      <WatchHistoryCheck />
    </section>
  );
}
