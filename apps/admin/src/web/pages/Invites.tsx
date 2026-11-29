import { INVITE_DAYS, INVITE_USES, type InviteKind, type InviteRow, type InviteStatus } from '@brigarr/contracts';
import { useCallback, useEffect, useState } from 'react';
import { getHouseRules, getInvites, makeInvite, removeTestAccounts, revokeInvite, saveHouseRules, signOut } from '../api';
import { AppSidebar } from '../components/AppSidebar';
import { QrCode } from '../components/QrCode';

const STATUS: Record<InviteStatus, string> = { open: 'Open', 'used-up': 'Used up', expired: 'Expired', revoked: 'Revoked' };
const day = (iso: string) => new Date(iso).toLocaleDateString();

function NewInvite(props: { onMade(): void }) {
  const [kind, setKind] = useState<InviteKind>('regular');
  const [note, setNote] = useState('');
  const [days, setDays] = useState(7);
  const [uses, setUses] = useState(1);
  const [link, setLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  async function make() {
    setBusy(true);
    setError(null);
    try {
      const a = await makeInvite({ kind, note: note.trim(), days, uses });
      setLink(a.link);
      setCopied(false);
      props.onMade();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not make the invite.');
    } finally {
      setBusy(false);
    }
  }
  if (link) {
    return (
      <section className="hm-panel" aria-label="New invite link">
        <h2>Invite ready</h2>
        <p>Send this link yourself. It's shown only now; after this the list shows only its note and status.</p>
        <p><code>{link}</code></p>
        <p>
          <button type="button" className="hm-btn" onClick={() => { void navigator.clipboard?.writeText(link).then(() => setCopied(true), () => undefined); }}>Copy link</button>{' '}
          {copied ? <span className="hm-muted">Copied.</span> : null}
        </p>
        <QrCode text={link} />
        <p><button type="button" className="hm-pill" onClick={() => { setLink(null); setNote(''); }}>Done</button></p>
      </section>
    );
  }
  return (
    <section className="hm-panel" aria-label="New invite">
      <h2>New invite</h2>
      <fieldset className="hm-field">
        <legend>Account</legend>
        <label><input type="radio" name="kind" checked={kind === 'regular'} onChange={() => setKind('regular')} /> Regular</label>{' '}
        <label><input type="radio" name="kind" checked={kind === 'kid'} onChange={() => setKind('kid')} /> Kid</label>
      </fieldset>
      <p><label>Note<input className="hm-search" maxLength={60} placeholder="optional, e.g. Mom's TV" value={note} onChange={(e) => setNote(e.target.value)} /></label></p>
      <p>
        <label>Expires <select value={days} onChange={(e) => setDays(Number(e.target.value))}>{INVITE_DAYS.map((d) => <option key={d} value={d}>{d === 1 ? '1 day' : `${d} days`}</option>)}</select></label>{' '}
        <label>Uses <select value={uses} onChange={(e) => setUses(Number(e.target.value))}>{INVITE_USES.map((u) => <option key={u} value={u}>{u}</option>)}</select></label>
      </p>
      {error ? <p className="hm-error" role="alert">{error}</p> : null}
      <p><button type="button" className="hm-btn" disabled={busy} onClick={() => void make()}>Make invite</button></p>
    </section>
  );
}

function InviteLine(props: { i: InviteRow; onChanged(): void }) {
  const { i } = props;
  const [asking, setAsking] = useState(false);
  const label = `${i.note || '(no note)'} · ${i.kind === 'kid' ? 'Kid' : 'Regular'}`;
  return (
    <tr aria-label={label}>
      <td>{i.note || <span className="hm-muted">(no note)</span>}</td>
      <td>{i.kind === 'kid' ? 'Kid' : 'Regular'}</td>
      <td>{day(i.createdAt)}</td>
      <td>{day(i.expiresAt)}</td>
      <td>{i.usesLeft}</td>
      <td>{i.usedBy.join(', ')}</td>
      <td>{STATUS[i.status]}</td>
      <td>
        {i.status === 'open' && !asking ? <button type="button" className="hm-pill" onClick={() => setAsking(true)}>Revoke</button> : null}
        {asking ? (
          <>
            <button type="button" className="hm-btn" onClick={() => { void revokeInvite(i.id).then(() => { setAsking(false); props.onChanged(); }, () => undefined); }}>Yes, revoke</button>{' '}
            <button type="button" className="hm-pill" onClick={() => setAsking(false)}>Cancel</button>
          </>
        ) : null}
      </td>
    </tr>
  );
}

function HouseRules() {
  const [text, setText] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => { getHouseRules().then((r) => setText(r.text), () => setText('')); }, []);
  if (text === null) return null;
  return (
    <section className="hm-panel" aria-label="House rules settings">
      <h2>House rules</h2>
      <p className="hm-muted">Shown in the welcome guide. <code>{'{owner}'}</code> becomes your Jellyfin name.</p>
      <label>House rules<textarea className="hm-search" rows={7} maxLength={2000} value={text} onChange={(e) => { setText(e.target.value); setMsg(null); }} /></label>
      <p className="hm-muted">{text.length} / 2000</p>
      <p>
        <button type="button" className="hm-btn" onClick={() => { void saveHouseRules(text).then((r) => { setText(r.text); setMsg('Saved.'); }, () => setMsg('Could not save.')); }}>Save house rules</button>{' '}
        {msg ? <span className="hm-muted">{msg}</span> : null}
      </p>
    </section>
  );
}

export function InvitesPage(props: { onNavigate?(id: string): void }) {
  const [data, setData] = useState<{ mode: 'off' | 'test' | 'on'; invites: InviteRow[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cleanMsg, setCleanMsg] = useState<string | null>(null);
  const load = useCallback(() => { getInvites().then((d) => { setData(d); setError(null); }, () => setError('Could not load the invites.')); }, []);
  useEffect(load, [load]);
  return (
    <div className="hm-shell">
      <AppSidebar active="invites" onSelect={(id) => id !== 'invites' && props.onNavigate?.(id)} onSignOut={() => void signOut()} />
      <main className="hm-main">
        <h1>Invites</h1>
        {error ? <p className="hm-error" role="alert">{error}</p> : null}
        {data === null ? <p className="hm-muted">Loading…</p> : data.mode === 'off' ? (
          <p className="hm-muted">Invites are switched off (INVITE_ACCOUNTS=off). Turn them on to make accounts from invites.</p>
        ) : (
          <>
            {data.mode === 'test' ? (
              <p className="hm-banner">
                Testing: only names starting with <code>brigarr-test-</code> can be made.{' '}
                <button type="button" className="hm-pill" onClick={() => { void removeTestAccounts().then((r) => { setCleanMsg(`Removed ${r.removed} test account${r.removed === 1 ? '' : 's'}.${r.failed ? ` ${r.failed} couldn't be removed.` : ''}`); load(); }, () => setCleanMsg('Could not remove them.')); }}>Remove test accounts</button>{' '}
                {cleanMsg ? <span>{cleanMsg}</span> : null}
              </p>
            ) : null}
            <NewInvite onMade={load} />
            <section className="hm-panel" aria-label="Invites">
              <h2>Invites</h2>
              {data.invites.length === 0 ? <p className="hm-muted">No invites yet.</p> : (
                <table className="hm-table">
                  <thead><tr><th>Note</th><th>Account</th><th>Made</th><th>Expires</th><th>Uses left</th><th>Used by</th><th>Status</th><th /></tr></thead>
                  <tbody>{data.invites.map((i) => <InviteLine key={i.id} i={i} onChanged={load} />)}</tbody>
                </table>
              )}
            </section>
          </>
        )}
        <HouseRules />
      </main>
    </div>
  );
}
