import { checkPassword, checkUsername, type SessionInfo } from '@brigarr/contracts';
import { Logo } from '@brigarr/ui';
import { useEffect, useState } from 'react';
import { ApiError, join, joinCheck } from '../api';

/** Phase 6d: the invite link. Pick a username and password; Brigarr makes the account and signs you in. */
export function JoinPage(props: { code: string; onJoined(s: SessionInfo): void }) {
  const [state, setState] = useState<'checking' | 'ok' | 'bad'>('checking');
  const [message, setMessage] = useState<string | null>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    joinCheck(props.code).then(
      (r) => { if (r.ok) setState('ok'); else { setMessage(r.error); setState('bad'); } },
      (e) => { setMessage(e instanceof ApiError ? e.message : 'Something went wrong.'); setState('bad'); },
    );
  }, [props.code]);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const bad = checkUsername(username) ?? checkPassword(password, username) ?? (password !== again ? "The passwords don't match." : null);
    if (bad) { setError(bad); return; }
    setBusy(true);
    setError(null);
    try {
      props.onJoined(await join(props.code, username, password));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="g-signin">
      <div className="hm-logo"><Logo size={40} /> Brigarr</div>
      {state === 'checking' ? <p className="hm-muted">Checking your invite…</p> : null}
      {state === 'bad' ? <p role="alert">{message}</p> : null}
      {state === 'ok' ? (
        <>
          <p>You're invited! Pick a username and password. They're also what you'll use in the Jellyfin app to watch.</p>
          <form onSubmit={(e) => void submit(e)}>
            <label>Username<input className="hm-search" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} /></label>
            <label>Password<input className="hm-search" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
            <label>Password again<input className="hm-search" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} /></label>
            <p className="hm-muted">3 to 32 letters, numbers, dots, dashes or underscores. Passwords need at least 8 characters.</p>
            {error ? <p className="hm-error" role="alert">{error}</p> : null}
            <button type="submit" className="hm-btn" disabled={busy}>{busy ? 'Making your account…' : 'Make my account'}</button>
          </form>
        </>
      ) : null}
    </main>
  );
}
