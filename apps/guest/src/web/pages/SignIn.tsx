import type { SessionInfo } from '@brigarr/contracts';
import { Logo } from '@brigarr/ui';
import { useState } from 'react';
import { ApiError, signIn } from '../api';

export function SignInPage(props: { onSignedIn(s: SessionInfo): void; kidsLocked?: boolean }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      props.onSignedIn(await signIn(username, password));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="g-signin">
      <div className="hm-logo"><Logo size={40} /> Brigarr</div>
      <p className="hm-muted">Sign in with your Jellyfin username and password.</p>
      {props.kidsLocked ? <p className="hm-banner">This device is in kids profile.</p> : null}
      <form onSubmit={(e) => void submit(e)}>
        <label>Username<input className="hm-search" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} /></label>
        <label>Password<input className="hm-search" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        {error ? <p className="hm-error" role="alert">{error}</p> : null}
        <button type="submit" className="hm-btn" disabled={busy || !username.trim()}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
    </main>
  );
}
