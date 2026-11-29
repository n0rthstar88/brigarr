import { applyTheme, THEMES } from '@brigarr/ui/src/themes';
import { useEffect, useRef, useState } from 'react';
import { getLook, saveLook } from '../../api';

/**
 * Phase 8c: the admin's default theme. Picking one previews it at once; Save keeps it. The guest site uses it for anyone
 * who hasn't picked their own (guests choose on their Account page). Themes only change colours.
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
      <p className="hm-muted">Pick a colour theme for the admin. It is also the guest site's default; each guest can pick their own on their Account page.</p>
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
