import { useState } from 'react';
import { STEP_LEDE, STEP_TITLE } from './copy';
import { StepShell } from './Setup';
import type { GuestDefaults } from './setup-api';

type GuestValues = { guestSiteUrl: string; publicJellyfinUrl: string; invites: 'off' | 'on'; tmdbToken?: string; smtp?: { user: string; password: string } };

/** Step 8: the guest site. TMDB is needed for it (discover runs on it). */
export function StepGuest(props: { api: { step(id: 'guest', v: GuestValues): Promise<{ ok: true; warning?: string }> }; defaults?: GuestDefaults | null; onDone(): void }) {
  const [site, setSite] = useState(props.defaults?.guestSiteUrl ?? '');
  const [jf, setJf] = useState(props.defaults?.publicJellyfinUrl ?? '');
  const [invites, setInvites] = useState(props.defaults?.invites === 'on');
  const [tmdb, setTmdb] = useState('');
  const [smtpUser, setSmtpUser] = useState('');
  const [smtpPw, setSmtpPw] = useState('');
  const [warning, setWarning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const valid = /^https?:\/\/\S+$/.test(site) && /^https?:\/\/\S+$/.test(jf);
  async function save() {
    setError(null);
    const v: GuestValues = { guestSiteUrl: site, publicJellyfinUrl: jf, invites: invites ? 'on' : 'off', ...(tmdb ? { tmdbToken: tmdb } : {}), ...(smtpUser && smtpPw ? { smtp: { user: smtpUser, password: smtpPw } } : {}) };
    try {
      const r = await props.api.step('guest', v);
      if (r.warning) setWarning(r.warning); else props.onDone();
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save.'); }
  }
  return (
    <StepShell title={STEP_TITLE.guest} lede={STEP_LEDE.guest} canContinue={valid} reason="Fill in both addresses." continueLabel="Save" onContinue={() => void save()}>
      <div className="hm-field"><label htmlFor="g-site">Guest site address</label> <input id="g-site" placeholder="https://media.example" value={site} onChange={(e) => setSite(e.target.value.trim())} /></div>
      <div className="hm-field"><label htmlFor="g-jf">Jellyfin address for guests</label> <input id="g-jf" placeholder="https://watch.example" value={jf} onChange={(e) => setJf(e.target.value.trim())} /></div>
      <label className="hm-check"><input type="checkbox" checked={invites} onChange={(e) => setInvites(e.target.checked)} /> Invites make Jellyfin accounts for new people</label>
      <div className="hm-field"><label htmlFor="g-tmdb">TMDB token</label> <input id="g-tmdb" type="password" autoComplete="off" value={tmdb} onChange={(e) => setTmdb(e.target.value.trim())} /></div>
      <p className="hm-muted">The guest site needs it to show what’s popular and search everything. Get a free “API Read Access Token” at themoviedb.org → Settings → API (about 2 minutes).</p>
      <details><summary>Emails when requests are ready (optional)</summary>
        <div className="hm-field"><label htmlFor="g-smtp-u">Gmail address</label> <input id="g-smtp-u" value={smtpUser} onChange={(e) => setSmtpUser(e.target.value.trim())} /></div>
        <div className="hm-field"><label htmlFor="g-smtp-p">Gmail app password</label> <input id="g-smtp-p" type="password" autoComplete="off" value={smtpPw} onChange={(e) => setSmtpPw(e.target.value)} /></div>
      </details>
      {warning ? <><p className="hm-wa" role="status">{warning}</p><button type="button" className="hm-pill" onClick={props.onDone}>Continue anyway</button></> : null}
      {error ? <p className="hm-error" role="alert">{error}</p> : null}
    </StepShell>
  );
}
