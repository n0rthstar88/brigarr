import { useState } from 'react';
import { QrCode } from '../../components/QrCode';
import { STEP_LEDE, STEP_TITLE } from './copy';
import { StepShell } from './Setup';

export interface OwnerApi {
  createOwner(username: string, password: string): Promise<{ ok: true } | { ok: false; error: string }>;
  totpStart(): Promise<{ otpauth: string }>;
  totpConfirm(code: string): Promise<{ recovery: string[] }>;
}

const MIN = 10;

/** Step 1: the owner account, then (optional) an authenticator app. The password stays in memory for the Jellyfin step. */
export function StepOwner(props: { api: OwnerApi; onDone(owner: { username: string; password: string }): void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [phase, setPhase] = useState<'form' | 'made' | 'totp' | 'codes'>('form');
  const [otpauth, setOtpauth] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reason = !username.trim() ? 'Pick a name to sign in with.'
    : password.length < MIN ? `The password needs at least ${MIN} characters.`
      : password !== again ? 'The two passwords don’t match yet.' : null;
  const done = () => props.onDone({ username: username.trim(), password });

  async function create() {
    setBusy(true); setError(null);
    try {
      const r = await props.api.createOwner(username.trim(), password);
      if (r.ok) setPhase('made'); else setError(r.error);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not make the account.'); } finally { setBusy(false); }
  }

  if (phase === 'form') {
    return (
      <StepShell title={STEP_TITLE.owner} lede={STEP_LEDE.owner} canContinue={reason === null} reason={reason ?? undefined} continueLabel="Create the owner account" busy={busy} onContinue={() => void create()}>
        <div className="hm-field"><label htmlFor="o-name">Name</label> <input id="o-name" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} /></div>
        <div className="hm-field"><label htmlFor="o-pw">Password</label> <input id="o-pw" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} /></div>
        <div className="hm-field"><label htmlFor="o-pw2">Password again</label> <input id="o-pw2" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} /></div>
        {error ? <p className="hm-error" role="alert">{error}</p> : null}
      </StepShell>
    );
  }

  return (
    <section className="hm-panel" aria-label={STEP_TITLE.owner}>
      <h2>{STEP_TITLE.owner}</h2>
      <p className="hm-ok">{`The owner account ${username.trim()} is made.`}</p>
      {phase === 'made' ? (
        <>
          <p className="hm-muted">Optional: an authenticator app (Google Authenticator, Aegis, 1Password…) adds a 6-digit code to every sign-in.</p>
          <button type="button" className="hm-pill" onClick={() => void props.api.totpStart().then((r) => { setOtpauth(r.otpauth); setPhase('totp'); }, () => setError('Could not start the authenticator setup.'))}>Add an authenticator app</button>{' '}
          <button type="button" className="hm-btn" onClick={done}>Continue without it</button>
        </>
      ) : null}
      {phase === 'totp' && otpauth ? (
        <>
          <p>Scan this with your authenticator app, then type the code it shows.</p>
          <QrCode text={otpauth} size={180} label="QR code for your authenticator app" />
          <div className="hm-field"><label htmlFor="o-code">Code from the app</label> <input id="o-code" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} /></div>
          <button type="button" className="hm-btn" disabled={!/^\d{6}$/.test(code.trim())} onClick={() => void props.api.totpConfirm(code.trim()).then((r) => { setRecovery(r.recovery); setPhase('codes'); }, (e: unknown) => setError(e instanceof Error ? e.message : 'That code didn’t work.'))}>Turn it on</button>
        </>
      ) : null}
      {phase === 'codes' ? (
        <>
          <p>Recovery codes: each one signs you in once if you lose your phone. They are shown once — save them somewhere safe now.</p>
          <ul className="hm-codes">{recovery.map((c) => <li key={c}><code>{c}</code></li>)}</ul>
          <button type="button" className="hm-btn" onClick={done}>I saved them, continue</button>
        </>
      ) : null}
      {error ? <p className="hm-error" role="alert">{error}</p> : null}
    </section>
  );
}
