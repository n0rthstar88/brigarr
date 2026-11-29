import { SECTION_APP, STATE_WORDS, TARGET_NAMES, TargetSection, type AdminRequest } from '@brigarr/contracts';
import { useCallback, useEffect, useState } from 'react';
import { ConflictError, decideRequest, getRequests, signOut } from '../api';
import { AppSidebar } from '../components/AppSidebar';

type Tab = 'waiting' | 'approved' | 'declined';
const TABS: { id: Tab; label: string }[] = [{ id: 'waiting', label: 'Waiting' }, { id: 'approved', label: 'Approved' }, { id: 'declined', label: 'Declined' }];

const seasonsText = (r: AdminRequest) => (r.kind === 'movie' ? 'Movie' : r.seasons === 'all' ? 'Show · all seasons' : `Show · season${r.seasons && r.seasons.length > 1 ? 's' : ''} ${(r.seasons ?? []).join(', ')}`);
const ago = (iso: string) => { const h = Math.round((Date.now() - Date.parse(iso)) / 3_600_000); return h < 1 ? 'just now' : h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`; };

function RequestCard(props: { r: AdminRequest; onChanged(): void }) {
  const { r } = props;
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState('');
  const app = r.kind === 'movie' ? 'radarr' : 'sonarr';
  const sections = TargetSection.options.filter((s) => SECTION_APP[s] === app);
  const [section, setSection] = useState<TargetSection>(sections[0]!);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function go(body: Parameters<typeof decideRequest>[1]) {
    setBusy(true);
    setError(null);
    try {
      await decideRequest(r.id, body);
      props.onChanged();
    } catch (e) {
      setError(e instanceof ConflictError || e instanceof Error ? e.message : 'Could not save that.');
    } finally {
      setBusy(false);
    }
  }
  const waiting = r.state === 'requested' || r.state === 'review';
  return (
    <section className="hm-panel" aria-label={r.title}>
      <h3>{r.title}{r.year ? ` (${r.year})` : ''}</h3>
      <p className="hm-muted">{seasonsText(r)} · asked by {r.requester}{r.followers.length ? `, also wanted by ${r.followers.join(', ')}` : ''} · {ago(r.createdAt)}</p>
      <p>{STATE_WORDS[r.state]}{r.state === 'downloading' && r.progress !== null ? ` · ${Math.round(r.progress * 100)}%` : ''}{r.reason ? ` — ${r.reason}` : ''}</p>
      {r.state === 'review' ? (
        <p>
          Choose where it goes (Brigarr couldn't tell):{' '}
          <label>Section <select value={section} onChange={(e) => setSection(e.target.value as TargetSection)}>
            {sections.map((s) => <option key={s} value={s}>{TARGET_NAMES[s]}</option>)}
          </select></label>
        </p>
      ) : null}
      {error ? <p className="hm-error" role="alert">{error}</p> : null}
      {waiting ? (
        <p>
          <button type="button" className="hm-btn" disabled={busy} onClick={() => void go(r.state === 'review' ? { approve: true, section } : { approve: true })}>Approve</button>{' '}
          {!declining ? <button type="button" className="hm-pill" onClick={() => setDeclining(true)}>Decline…</button> : null}
        </p>
      ) : null}
      {waiting && declining ? (
        <p>
          <label>Reason (the guest sees this)<input className="hm-search" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} /></label>{' '}
          <button type="button" className="hm-btn" disabled={busy || !reason.trim()} onClick={() => void go({ approve: false, reason: reason.trim() })}>Decline</button>{' '}
          <button type="button" className="hm-pill" onClick={() => setDeclining(false)}>Cancel</button>
        </p>
      ) : null}
    </section>
  );
}

export function RequestsPage(props: { onNavigate?(id: string): void }) {
  const [tab, setTab] = useState<Tab>('waiting');
  const [rows, setRows] = useState<AdminRequest[] | null>(null);
  const [waiting, setWaiting] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    getRequests(tab).then((r) => { setRows(r.requests); setWaiting(r.waiting); setError(null); }, () => setError('Could not load the requests.'));
  }, [tab]);
  useEffect(() => { load(); const t = setInterval(load, 15_000); return () => clearInterval(t); }, [load]);
  return (
    <div className="hm-shell">
      <AppSidebar active="requests" counts={waiting ? { requests: waiting } : {}} onSelect={(id) => id !== 'requests' && props.onNavigate?.(id)} onSignOut={() => void signOut()} />
      <main className="hm-main">
        <h1>Requests</h1>
        <p className="hm-pills">{TABS.map((t) => <button key={t.id} type="button" className={`hm-pill${tab === t.id ? ' on' : ''}`} onClick={() => setTab(t.id)}>{t.label}{t.id === 'waiting' && waiting ? ` (${waiting})` : ''}</button>)}</p>
        {error ? <p className="hm-error" role="alert">{error}</p> : null}
        {rows === null ? <p className="hm-muted">Loading…</p> : rows.length === 0 ? <p className="hm-muted">Nothing here.</p> : rows.map((r) => <RequestCard key={r.id} r={r} onChanged={load} />)}
      </main>
    </div>
  );
}
