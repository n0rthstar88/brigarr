import { applyTheme, THEMES } from '@brigarr/ui/src/themes';
import { useEffect, useRef, useState } from 'react';
import { getLook, getSigninLook, saveLook, saveSigninLook, type SigninLookSettings } from '../../api';

/**
 * Phase 8c: the admin's default theme. Picking one previews it at once; Save keeps it. The guest site uses it for anyone
 * who hasn't picked their own (guests choose on their Account page). Themes only change colors.
 */
export function LookTab() {
  const [saved, setSaved] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const savedRef = useRef<string | null>(null);
  savedRef.current = saved;

  useEffect(() => {
    getLook().then((l) => { setSaved(l.defaultTheme); setPicked(l.defaultTheme); }, () => setMsg({ ok: false, text: 'Could not load the theme.' }));
    // Leaving the tab without saving puts the saved theme back.
    return () => { if (savedRef.current) applyTheme(savedRef.current); };
  }, []);

  function pick(id: string) {
    setPicked(id);
    setMsg(null);
    applyTheme(id);
  }

  async function save() {
    if (!picked) return;
    setBusy(true);
    try {
      const l = await saveLook(picked);
      setSaved(l.defaultTheme);
      setMsg({ ok: true, text: "Saved. The guest site uses it too, for anyone who hasn't picked their own." });
    } catch {
      setMsg({ ok: false, text: 'Could not save the theme.' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="hm-panel">
      <h3>Look</h3>
      <p className="hm-muted">Pick a color theme for the admin. It is also the guest site's default; each guest can pick their own on their Account page.</p>
      {saved === null && !msg ? <p className="hm-muted">Loading…</p> : null}
      {picked !== null ? (
        <>
          <div className="hm-themes" role="radiogroup" aria-label="Theme">
            {THEMES.map((t) => (
              <label key={t.id} className={`hm-theme${t.id === picked ? ' on' : ''}`}>
                <input type="radio" name="theme" value={t.id} checked={t.id === picked} onChange={() => pick(t.id)} aria-label={t.name} />
                {/* The swatch wears the theme itself: [data-theme] sets the variables for this little box. */}
                <span className="hm-swatch" data-theme={t.id} aria-hidden="true"><i /><i /><i /></span>
                <span>{t.name}{t.id === saved ? ' (saved)' : ''}</span>
              </label>
            ))}
          </div>
          <button type="button" className="hm-btn" disabled={busy || picked === saved} onClick={() => void save()}>Save</button>
        </>
      ) : null}
      {msg ? <p className={msg.ok ? 'hm-ok' : 'hm-error'} role="status">{msg.text}</p> : null}
    </div>
  );
}

/** The guest sign-in page's texts: site name (last word in the theme gradient), the word under it, and a notice box. */
export function SigninLookPanel() {
  const [v, setV] = useState<SigninLookSettings | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { getSigninLook().then(setV, () => setMsg({ ok: false, text: 'Could not load the sign-in page settings.' })); }, []);
  async function save() {
    if (!v) return;
    setBusy(true);
    try {
      setV(await saveSigninLook(v));
      setMsg({ ok: true, text: 'Saved. The guest sign-in page shows it within a minute.' });
    } catch {
      setMsg({ ok: false, text: 'Could not save. Name up to 60 characters, subtitle 40, notice 300.' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="hm-panel">
      <h3>Guest sign-in page</h3>
      <p className="hm-muted">What guests see before they sign in. Leave a box empty to hide it (an empty name shows "Brigarr").</p>
      {v ? (
        <div style={{ display: 'grid', gap: 10, maxWidth: 560 }}>
          <label>Site name<input className="hm-search" maxLength={60} value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} placeholder="Brigarr" /></label>
          <label>Word under the name<input className="hm-search" maxLength={40} value={v.subtitle} onChange={(e) => setV({ ...v, subtitle: e.target.value })} placeholder="Requests" /></label>
          <label>Notice<textarea className="hm-search" rows={3} maxLength={300} value={v.notice} onChange={(e) => setV({ ...v, notice: e.target.value })} placeholder="Shown in a highlighted box under the form" /></label>
          <div><button type="button" className="hm-btn" disabled={busy} onClick={() => void save()}>Save</button></div>
        </div>
      ) : null}
      {msg ? <p className={msg.ok ? 'hm-muted' : 'hm-error'} role={msg.ok ? 'status' : 'alert'}>{msg.text}</p> : null}
    </div>
  );
}
