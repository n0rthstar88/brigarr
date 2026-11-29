import type { GuestRequest, TitleCard, Viewer } from '@brigarr/contracts';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, decideApproval, getApprovals, getMyRequests, type Approval } from '../api';
import { stateLine } from '../components/RequestButton';

const seasonsText = (s: GuestRequest['seasons']) => (s === null ? '' : s === 'all' ? ' · all seasons' : ` · season${s.length > 1 ? 's' : ''} ${s.join(', ')}`);

function ApprovalCard(props: { a: Approval; onDone(): void }) {
  const { a } = props;
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function go(b: { approve: boolean; reason?: string }) {
    setBusy(true);
    setError(null);
    try { await decideApproval(a.adminId, b); props.onDone(); } catch (e) { setError(e instanceof ApiError ? e.message : 'Could not save that.'); } finally { setBusy(false); }
  }
  return (
    <section className="hm-panel" aria-label={`Approve ${a.title}`}>
      <h3>{a.title}</h3>
      <p className="hm-muted">{a.kind === 'movie' ? 'Movie' : 'Show'}{seasonsText(a.seasons)} · asked by {a.requester}{a.state === 'review' ? ' · needs a section in Brigarr admin' : ''}</p>
      {error ? <p className="hm-error" role="alert">{error}</p> : null}
      <p className="g-actions">
        {a.state === 'requested' ? <button type="button" className="hm-btn" disabled={busy} onClick={() => void go({ approve: true })}>Approve</button> : null}
        {!declining ? <button type="button" className="hm-pill" onClick={() => setDeclining(true)}>Decline…</button> : null}
      </p>
      {declining ? (
        <div className="g-pin">
          <label>Reason<input className="hm-search" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
          <button type="button" className="hm-btn" disabled={busy || !reason.trim()} onClick={() => void go({ approve: false, reason: reason.trim() })}>Decline</button>
        </div>
      ) : null}
    </section>
  );
}

export function RequestsPage(props: { viewer: Viewer; onOpen(c: TitleCard): void }) {
  const [mine, setMine] = useState<GuestRequest[] | null>(null);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [error, setError] = useState<string | null>(null);
  const canDecide = (props.viewer.role === 'owner' || props.viewer.role === 'admin') && !props.viewer.kidsProfile;
  const load = useCallback(() => {
    getMyRequests().then((r) => { setMine(r.requests); setError(null); }, (e) => setError(e instanceof ApiError ? e.message : 'Could not load your requests.'));
    if (canDecide) getApprovals().then((r) => setApprovals(r.approvals), () => setApprovals([]));
  }, [canDecide]);
  useEffect(() => { load(); const t = setInterval(load, 30_000); return () => clearInterval(t); }, [load]);
  return (
    <>
      {canDecide && approvals.length ? (
        <section className="g-row"><h2>Requests to approve ({approvals.length})</h2>{approvals.map((a) => <ApprovalCard key={a.adminId} a={a} onDone={load} />)}</section>
      ) : null}
      <h2>My requests</h2>
      {error ? <p className="hm-error" role="alert">{error}</p> : null}
      {mine === null ? (error ? null : <p className="hm-muted">Loading…</p>) : mine.length === 0 ? <p className="hm-muted">You haven't asked for anything yet.</p> : mine.map((r) => (
        <section key={r.id} className="hm-panel g-req" aria-label={r.title}>
          <button type="button" className="g-brand" onClick={() => props.onOpen({ kind: r.kind, tmdbId: r.tmdbId, title: r.title, year: null, poster: r.poster, available: false })}><h3>{r.title}</h3></button>
          <p className="hm-muted">{r.kind === 'movie' ? 'Movie' : 'Show'}{seasonsText(r.seasons)}</p>
          <p>{stateLine(r)}{r.reason ? ` — ${r.reason}` : ''}</p>
          {r.state === 'downloading' && r.progress !== null ? <div className="g-bar"><div style={{ width: `${Math.round(r.progress * 100)}%` }} /></div> : null}
          {r.watchUrl ? <a className="hm-btn" href={r.watchUrl} target="_blank" rel="noopener noreferrer">Watch in Jellyfin</a> : null}
        </section>
      ))}
    </>
  );
}
