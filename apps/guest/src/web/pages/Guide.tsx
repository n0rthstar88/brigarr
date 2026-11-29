import { useEffect, useState } from 'react';
import { ApiError, getGuide, type Guide } from '../api';
import { DEVICES, requestingSteps } from '../guide-text';

/** Phase 6d: how to watch (Jellyfin apps) and how to ask for things. Shown after joining; always under How to watch. */
export function GuidePage(props: { firstRun?: boolean; onDone(): void }) {
  const [g, setG] = useState<Guide | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [device, setDevice] = useState<string | null>(null);
  useEffect(() => { getGuide().then(setG, (e) => setError(e instanceof ApiError ? e.message : 'Could not load the guide.')); }, []);
  if (error) return <p className="hm-error" role="alert">{error}</p>;
  if (!g) return <p className="hm-muted g-loading">Loading…</p>;
  const picked = DEVICES.find((d) => d.id === device);
  return (
    <section className="g-guide">
      <header className="g-guide-head">
        <h1>{props.firstRun ? `Welcome, ${g.username}!` : 'How to watch'}</h1>
        {props.firstRun ? <button type="button" className="hm-pill" onClick={props.onDone}>Skip</button> : null}
      </header>
      <h2>Watching</h2>
      <p>You watch in the Jellyfin app. Pick where you'll watch:</p>
      <p className="g-actions">
        {DEVICES.map((d) => (
          <button key={d.id} type="button" className={`hm-pill${device === d.id ? ' on' : ''}`} aria-pressed={device === d.id} onClick={() => setDevice(d.id)}>{d.label}</button>
        ))}
      </p>
      {picked ? <ol className="g-steps">{picked.steps(g.jellyfinUrl, g.username).map((s) => <li key={s}>{s}</li>)}</ol> : null}
      {g.kind === 'regular' ? (
        <>
          <h2>Asking for something</h2>
          <ol className="g-steps">{requestingSteps(g.siteUrl).map((s) => <li key={s}>{s}</li>)}</ol>
        </>
      ) : null}
      {g.houseRules ? (
        <>
          <h2>House rules</h2>
          <ul className="g-steps">{g.houseRules.split("\n").filter((l) => l.trim()).map((l, i) => <li key={i}>{l}</li>)}</ul>
        </>
      ) : null}
      {props.firstRun ? <p><button type="button" className="hm-btn" onClick={props.onDone}>Start browsing</button></p> : null}
    </section>
  );
}
