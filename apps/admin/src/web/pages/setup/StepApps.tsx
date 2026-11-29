import { useState } from 'react';
import { STEP_LEDE, STEP_TITLE } from './copy';
import { StepShell } from './Setup';

export type SetupApp = 'sonarr' | 'radarr' | 'prowlarr' | 'sabnzbd' | 'jellyfin' | 'seerr';
export interface AppInput { url: string; apiKey?: string; username?: string; password?: string }
export type AppTest = { ok: true; version: string | null } | { ok: false; message: string; hint?: string };
export interface AppsApi {
  testApp(app: SetupApp, input: AppInput): Promise<AppTest>;
  saveApps(apps: Partial<Record<SetupApp, AppInput>>): Promise<void>;
}

const NAME: Record<SetupApp, string> = { sonarr: 'Sonarr', radarr: 'Radarr', prowlarr: 'Prowlarr', sabnzbd: 'SABnzbd', jellyfin: 'Jellyfin', seerr: 'Seerr' };
/** Bundled: the apps' names on the private Docker network the install made. */
const BUNDLED_URL: Partial<Record<SetupApp, string>> = { sonarr: 'http://sonarr:8989', radarr: 'http://radarr:7878', prowlarr: 'http://prowlarr:9696', sabnzbd: 'http://sabnzbd:8080', jellyfin: 'http://jellyfin:8096' };
const REQUIRED: SetupApp[] = ['sonarr', 'radarr', 'sabnzbd', 'jellyfin'];

interface Row { url: string; apiKey: string; result: AppTest | null; testing: boolean }

/** Step 2: each app found (bundled) or asked for (existing), tested, ✓ or a plain reason. */
export function StepApps(props: { api: AppsApi; mode: 'bundled' | 'existing'; owner?: { username: string; password: string }; onDone(): void }) {
  const bundled = props.mode === 'bundled';
  const apps: SetupApp[] = bundled ? ['sonarr', 'radarr', 'prowlarr', 'sabnzbd', 'jellyfin'] : ['sonarr', 'radarr', 'prowlarr', 'sabnzbd', 'jellyfin', 'seerr'];
  const [rows, setRows] = useState<Record<string, Row>>(() => Object.fromEntries(apps.map((a) => [a, { url: bundled ? BUNDLED_URL[a] ?? '' : '', apiKey: '', result: null, testing: false }])));
  const [jfUser, setJfUser] = useState(props.owner?.username ?? '');
  const [samePw, setSamePw] = useState(bundled && !!props.owner);
  const [jfPw, setJfPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const update = (a: SetupApp, r: Partial<Row>) => setRows((cur) => ({ ...cur, [a]: { ...cur[a]!, ...r } }));
  const jfPassword = samePw ? props.owner?.password ?? '' : jfPw;
  const inputOf = (a: SetupApp): AppInput => {
    const r = rows[a]!;
    if (a === 'jellyfin') return { url: r.url, ...(jfUser ? { username: jfUser } : {}), ...(jfPassword ? { password: jfPassword } : {}) };
    return { url: r.url, ...(r.apiKey ? { apiKey: r.apiKey } : {}) };
  };
  async function test(a: SetupApp) {
    update(a, { testing: true, result: null });
    let result: AppTest;
    try { result = await props.api.testApp(a, inputOf(a)); } catch { result = { ok: false, message: 'The test could not run.' }; }
    update(a, { testing: false, result });
  }
  const passed = (a: SetupApp) => rows[a]?.result?.ok === true;
  const ready = REQUIRED.every(passed);

  async function save() {
    setBusy(true); setError(null);
    try {
      await props.api.saveApps(Object.fromEntries(apps.filter(passed).map((a) => [a, inputOf(a)])));
      props.onDone();
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save the apps.'); } finally { setBusy(false); }
  }

  return (
    <StepShell title={STEP_TITLE.apps} lede={STEP_LEDE.apps} canContinue={ready} reason="Turns on when Sonarr, Radarr, SABnzbd and Jellyfin each have a ✓." continueLabel="Save and continue" busy={busy} onContinue={() => void save()}>
      <p><button type="button" className="hm-pill" onClick={() => apps.forEach((a) => { if (rows[a]!.url) void test(a); })}>Test all</button></p>
      {apps.map((a) => {
        const r = rows[a]!;
        const res = r.result;
        return (
          <fieldset key={a} className="hm-setup-app" role="group" aria-label={NAME[a]}>
            <legend>
              <span className={`hm-tile ${res ? (res.ok ? 'ok' : 'bad') : ''}`} aria-hidden="true">{res ? (res.ok ? '✓' : '✗') : '·'}</span> {NAME[a]}
              {a === 'seerr' ? <span className="hm-muted"> · optional, only if you still use it</span> : null}
              {res?.ok && res.version ? <span className="hm-muted"> {`v${res.version}`}</span> : null}
            </legend>
            {!bundled ? <div className="hm-field"><label htmlFor={`${a}-url`}>Address</label> <input id={`${a}-url`} placeholder="http://192.0.2.10:8989" value={r.url} onChange={(e) => update(a, { url: e.target.value.trim(), result: null })} /></div> : <p className="hm-muted">{r.url}</p>}
            {a === 'jellyfin' ? (
              <>
                <div className="hm-field"><label htmlFor="jf-user">Jellyfin admin name</label> <input id="jf-user" value={jfUser} onChange={(e) => { setJfUser(e.target.value); update(a, { result: null }); }} /></div>
                {bundled && props.owner ? <label className="hm-check"><input type="checkbox" checked={samePw} onChange={(e) => setSamePw(e.target.checked)} /> Use my Brigarr password for Jellyfin too</label> : null}
                {!props.owner && props.mode === 'bundled' ? <p className="hm-muted">Already connected? Leave the password empty: Brigarr keeps its own Jellyfin key while it works.</p> : null}
                {!samePw ? <div className="hm-field"><label htmlFor="jf-pw">Jellyfin password</label> <input id="jf-pw" type="password" autoComplete="off" value={jfPw} onChange={(e) => { setJfPw(e.target.value); update(a, { result: null }); }} /></div> : null}
                <p className="hm-muted">{bundled ? 'Brigarr sets up the new Jellyfin with this admin, then makes its own key.' : 'Brigarr signs in once to make its own key; the password isn’t kept.'}</p>
              </>
            ) : !bundled ? <div className="hm-field"><label htmlFor={`${a}-key`}>API key</label> <input id={`${a}-key`} type="password" autoComplete="off" value={r.apiKey} onChange={(e) => update(a, { apiKey: e.target.value.trim(), result: null })} /></div> : null}
            <button type="button" className="hm-pill" disabled={!r.url || r.testing} onClick={() => void test(a)}>{r.testing ? 'Testing…' : 'Test'}</button>
            {res && !res.ok ? <><p className="hm-error">{res.message}</p>{res.hint ? <p className="hm-muted">{res.hint}</p> : null}</> : null}
          </fieldset>
        );
      })}
      {error ? <p className="hm-error" role="alert">{error}</p> : null}
    </StepShell>
  );
}
