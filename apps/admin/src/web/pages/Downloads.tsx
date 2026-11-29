import { useEffect, useState } from 'react';
import { getDownloads, signOut, type DownloadsView } from '../api';
import { AppSidebar } from '../components/AppSidebar';

const left = (s: number | null) => {
  if (s === null) return '';
  const m = Math.max(1, Math.round(s / 60));
  return m < 60 ? ` · ${m} min left` : ` · ${Math.floor(m / 60)} h ${m % 60} min left`;
};

export function DownloadsPage(props: { onNavigate?(id: string): void }) {
  const [v, setV] = useState<DownloadsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const load = () => getDownloads().then((x) => { setV(x); setError(null); }, () => setError('Could not load downloads.'));
    load();
    const t = setInterval(load, 10_000);
    return () => clearInterval(t);
  }, []);
  const queue = (name: string, items: DownloadsView['sonarr']) => (
    <div className="hm-panel">
      <h3>{name}</h3>
      {items === null ? <p className="hm-muted">Not available.</p> : items.length === 0 ? <p className="hm-muted">Nothing waiting.</p> : (
        <ul>{items.map((q) => <li key={q.id}>{q.title} <span className="hm-muted">· {q.state || q.status}{q.messages.length ? ` · ${q.messages[0]}` : ''}</span></li>)}</ul>
      )}
    </div>
  );
  return (
    <div className="hm-shell">
      <AppSidebar active="downloads" onSelect={(id) => id !== 'downloads' && props.onNavigate?.(id)} onSignOut={() => void signOut()} />
      <main className="hm-main">
        <h1>Downloads</h1>
        {error ? <p className="hm-error" role="alert">{error}</p> : null}
        {v?.errors.map((e) => <p key={e} className="hm-banner">{e}</p>)}
        {v ? (
          <>
            <p className="hm-muted">
              {v.held} held cop{v.held === 1 ? 'y' : 'ies'} waiting · {v.stuck} stuck import{v.stuck === 1 ? '' : 's'}{' '}
              <button type="button" className="hm-pill" onClick={() => props.onNavigate?.('held-copies')}>Held copies</button>{' '}
              <button type="button" className="hm-pill" onClick={() => props.onNavigate?.('import')}>Import</button>
            </p>
            <div className="hm-panel">
              <h3>SABnzbd</h3>
              {v.sab === null ? <p className="hm-muted">Not available.</p> : v.sab.length === 0 ? <p className="hm-muted">Nothing downloading.</p> : (
                <ul>{v.sab.map((s) => (
                  <li key={s.nzoId}><span>{s.name}</span> <span className="hm-muted">· {s.percent}%{left(s.etaSec)} · {(s.sizeMb / 1000).toFixed(1)} GB · {s.status}</span>
                    <div className="g-bar" style={{ height: 4, background: 'var(--s3)', borderRadius: 2 }}><div style={{ width: `${s.percent}%`, height: 4, background: 'var(--ac)', borderRadius: 2 }} /></div>
                  </li>
                ))}</ul>
              )}
            </div>
            {queue('Sonarr', v.sonarr)}
            {queue('Radarr', v.radarr)}
          </>
        ) : error ? null : <p className="hm-muted">Loading…</p>}
      </main>
    </div>
  );
}
