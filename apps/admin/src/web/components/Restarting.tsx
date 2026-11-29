import { useEffect } from 'react';

/** Fired when a save answers `restarting: true` (review I3: settings are read once at start). */
export const RESTART_EVENT = 'brigarr-restarting';

/** Tells the page a restart is coming when a server answer says so; passes the answer through. */
export function noteRestart<T>(answer: T): T {
  if ((answer as { restarting?: unknown } | null)?.restarting === true) window.dispatchEvent(new Event(RESTART_EVENT));
  return answer;
}

/**
 * "Brigarr is restarting…": asks /api/health every 2 s and reloads once Brigarr went away and answers again (or after
 * 90 s, in case the restart was too quick to see).
 */
export function RestartingScreen(props: { reload?: () => void; what?: string }) {
  useEffect(() => {
    const reload = props.reload ?? (() => window.location.reload());
    let wentAway = false;
    let done = false;
    const started = Date.now();
    const timer = setInterval(() => {
      void fetch('/api/health', { cache: 'no-store' }).then((r) => r.ok, () => false).then((up) => {
        if (done) return;
        if (!up) wentAway = true;
        if ((up && wentAway) || Date.now() - started > 90_000) { done = true; clearInterval(timer); reload(); }
      });
    }, 2000);
    return () => { done = true; clearInterval(timer); };
  }, []);
  return (
    <main className="hm-setup-alone">
      <div className="hm-panel" role="status">
        <h2>Brigarr is restarting…</h2>
        <p className="hm-muted">{props.what ?? 'So the new settings take effect.'} This page comes back by itself in a minute.</p>
      </div>
    </main>
  );
}
