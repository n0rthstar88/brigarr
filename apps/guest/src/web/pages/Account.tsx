import type { SessionInfo } from '@brigarr/contracts';
import { useEffect, useState } from 'react';
import { ApiError, getEmail, getTheme, kidsOff, kidsOn, resetPin, saveEmail, saveTheme, setPin, signOut, signOutEverywhere, testEmail, type EmailSettings, type ThemeChoice } from '../api';
import { applyTheme, THEMES } from '@brigarr/ui/src/themes';

type Signed = Extract<SessionInfo, { signedIn: true }>;

function EmailPanel() {
  const [s, setS] = useState<EmailSettings | null>(null);
  const [address, setAddress] = useState('');
  const [onReady, setOnReady] = useState(false);
  const [onDeclined, setOnDeclined] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    getEmail().then((x) => { setS(x); setAddress(x.address ?? ''); setOnReady(x.onReady); setOnDeclined(x.onDeclined); }, () => setS(null));
  }, []);
  async function save() {
    setMsg(null);
    try {
      const x = await saveEmail({ address: address.trim() || null, onReady, onDeclined });
      setS(x); setOnReady(x.onReady); setOnDeclined(x.onDeclined); setMsg('Saved.');
    } catch (e) { setMsg(e instanceof ApiError ? e.message : 'Could not save.'); }
  }
  async function test() {
    setMsg(null);
    try { await testEmail(); setMsg('Test email sent.'); } catch (e) { setMsg(e instanceof ApiError ? e.message : 'Could not send.'); }
  }
  return (
    <div className="g-pin">
      <h2>Email</h2>
      <label>Email address<input className="hm-search" type="email" autoComplete="email" value={address} onChange={(e) => setAddress(e.target.value)} /></label>
      <label className="g-check"><input type="checkbox" checked={onReady} onChange={(e) => setOnReady(e.target.checked)} /> Email me when a request is ready</label>
      <label className="g-check"><input type="checkbox" checked={onDeclined} onChange={(e) => setOnDeclined(e.target.checked)} /> Email me when a request is declined</label>
      <p className="g-actions">
        <button type="button" className="hm-btn" onClick={() => void save()}>Save email settings</button>
        {s?.address ? <button type="button" className="hm-pill" onClick={() => void test()}>Send a test email</button> : null}
      </p>
      {msg ? <p className="hm-muted" role="status">{msg}</p> : null}
    </div>
  );
}
/**
 * Phase 8c: each guest picks their own colour theme; it follows them to every device. Its own tile beside the account
 * panel (below it on a phone). Each swatch wears its theme through data-theme, so the colours show before picking.
 */
function ThemeTile() {
  const [t, setT] = useState<ThemeChoice | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => { getTheme().then(setT, () => setT(null)); }, []);
  async function choose(value: string | null) {
    setMsg(null);
    try {
      const next = await saveTheme(value);
      setT(next);
      applyTheme(next.theme);
    } catch (e) {
      setMsg(e instanceof ApiError ? e.message : 'Could not save the theme.');
    }
  }
  if (!t) return null;
  const current = t.mine ? t.theme : null;
  return (
    <aside className="hm-panel g-side-tile" aria-label="Theme">
      <h2>Theme</h2>
      <p className="hm-muted">Colours for this site, on every device you sign in on.</p>
      <div className="g-theme-list" role="radiogroup" aria-label="Colours">
        <label className={`hm-theme${current === null ? ' on' : ''}`}>
          <input type="radio" name="guest-theme" checked={current === null} onChange={() => void choose(null)} aria-label="Site default" />
          <span>Site default</span>
        </label>
        {THEMES.map((x) => (
          <label key={x.id} className={`hm-theme${current === x.id ? ' on' : ''}`}>
            <input type="radio" name="guest-theme" checked={current === x.id} onChange={() => void choose(x.id)} aria-label={x.name} />
            <span className="hm-swatch" data-theme={x.id} aria-hidden="true"><i /><i /><i /></span>
            <span>{x.name}</span>
          </label>
        ))}
      </div>
      {msg ? <p className="hm-error" role="alert">{msg}</p> : null}
    </aside>
  );
}

const ROLE_WORDS = { owner: 'Owner', admin: 'Admin', member: 'Member', kid: 'Kid account' } as const;

export function AccountPage(props: { session: Signed; onChanged(): void }) {
  const { viewer, pinSet } = props.session;
  const lockOwner = props.session.lockOwner ?? viewer.name;
  const [mode, setMode] = useState<'none' | 'set-pin' | 'leave' | 'forgot'>('none');
  const [pin, setPinText] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(f: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await f();
      setMode('none');
      setPinText('');
      setPassword('');
      props.onChanged();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="g-account-wrap">
      <section className="hm-panel g-account">
        <h1>{viewer.name}</h1>
        <p className="hm-muted">{ROLE_WORDS[viewer.role]}{viewer.kidsProfile ? ' · in kids profile' : ''}</p>
  
        {viewer.role !== 'kid' && !viewer.kidsProfile ? (
          <button type="button" className="hm-btn" disabled={busy} onClick={() => (pinSet ? void run(kidsOn) : setMode('set-pin'))}>Switch to kids profile</button>
        ) : null}
        {mode === 'set-pin' ? (
          <div className="g-pin">
            <p>Choose a PIN. You'll need it to leave kids profile.</p>
            <label>New PIN (4 to 6 digits)<input className="hm-search" inputMode="numeric" autoComplete="off" value={pin} onChange={(e) => setPinText(e.target.value)} /></label>
            <button type="button" className="hm-btn" disabled={busy || !/^\d{4,6}$/.test(pin)} onClick={() => void run(async () => { await setPin(pin); await kidsOn(); })}>Save PIN and switch</button>
          </div>
        ) : null}
  
        {viewer.kidsProfile ? <button type="button" className="hm-btn" onClick={() => setMode('leave')}>Leave kids profile</button> : null}
        {mode === 'leave' ? (
          <div className="g-pin">
            <label>PIN<input className="hm-search" type="password" inputMode="numeric" autoComplete="off" value={pin} onChange={(e) => setPinText(e.target.value)} /></label>
            <button type="button" className="hm-btn" disabled={busy || !pin} onClick={() => void run(() => kidsOff(pin))}>Leave</button>{' '}
            <button type="button" className="hm-pill" onClick={() => { setMode('forgot'); setError(null); }}>Forgot PIN</button>
          </div>
        ) : null}
        {mode === 'forgot' ? (
          <div className="g-pin">
            <label>{`${lockOwner}'s Jellyfin password`}<input className="hm-search" type="password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
            <button type="button" className="hm-btn" disabled={busy || !password} onClick={() => void run(() => resetPin(password))}>Clear PIN and leave</button>
          </div>
        ) : null}
        {error ? <p className="hm-error" role="alert">{error}</p> : null}
  
        {!viewer.kidsProfile ? <EmailPanel /> : null}
        <p className="g-actions">
          <button type="button" className="hm-pill" onClick={() => void run(signOut)}>Sign out</button>
          <button type="button" className="hm-pill" onClick={() => void run(signOutEverywhere)}>Sign out everywhere</button>
        </p>
        {viewer.kidsProfile ? <p className="hm-muted">Signing out keeps this device in kids profile until the PIN is entered.</p> : null}
      </section>
      <ThemeTile />
    </div>
  );
}
