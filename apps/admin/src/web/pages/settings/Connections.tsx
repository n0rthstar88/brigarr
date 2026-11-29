import { useEffect, useState } from 'react';
import { getConnections, type Connection } from '../../api';
import { useViewMode } from '../../view-mode';

/** Phase 8c: what Brigarr talks to. Keys are never shown; Edit opens the setup wizard's apps step (setup wizard). */

const EDITABLE = new Set(['Sonarr', 'Radarr', 'Prowlarr', 'SABnzbd', 'Jellyfin', 'Seerr']);

function writesText(c: Connection, simple: boolean): string {
  if (c.writes === 'on') return simple ? 'Brigarr can change it' : 'Writes on';
  if (c.writes === 'read-only') return c.offReason ?? (simple ? 'Brigarr only reads it' : 'Read-only');
  return simple ? `Brigarr can't change it yet (${c.offReason ?? 'off'})` : `Writes ${c.offReason ?? 'off'}`;
}

export function ConnectionsTab() {
  const { mode } = useViewMode();
  const simple = mode === 'simple';
  const [apps, setApps] = useState<Connection[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function load() {
    setBusy(true);
    getConnections().then((r) => { setApps(r.apps); setError(null); }, (e: unknown) => setError(e instanceof Error ? e.message : 'Could not check the connections.'))
      .finally(() => setBusy(false));
  }
  useEffect(load, []);

  return (
    <div className="hm-panel">
      <h3>Connections</h3>
      <p className="hm-muted">{simple ? 'The apps Brigarr works with, and whether each one answers right now.' : 'Each app Brigarr talks to, checked now. Keys are never shown.'}</p>
      {error ? <p className="hm-error" role="alert">{error}</p> : null}
      {apps === null && !error ? <p className="hm-muted">Checking…</p> : null}
      {apps ? (
        <table className="hm-table">
          <thead><tr><th>App</th><th>Address</th><th>Key</th><th>Answers</th>{simple ? null : <th>Version</th>}<th>Changes</th><th /></tr></thead>
          <tbody>
            {apps.map((c) => (
              <tr key={c.app} data-app={c.app}>
                <td>{c.app}</td>
                <td>{c.address ?? <span className="hm-muted">not set up</span>}</td>
                <td>{c.keySet ? 'set ✓' : <span className="hm-muted">none</span>}</td>
                <td>{c.address === null ? '—' : c.reachable ? <span className="hm-ok">yes</span> : <span className="hm-error">no</span>}</td>
                {simple ? null : <td>{c.version ?? '—'}</td>}
                <td className={c.writes === 'on' ? 'hm-ok' : 'hm-muted'}>{writesText(c, simple)}</td>
                <td>{EDITABLE.has(c.app) ? <button type="button" className="hm-pill" aria-label={`Edit ${c.app}`} onClick={() => { window.location.hash = '#/setup/apps'; }}>Edit</button> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      <p><button type="button" className="hm-pill" disabled={busy} onClick={load}>{busy ? 'Checking…' : 'Check again'}</button></p>
      <p className="hm-muted">
        To change an address or key, press Edit (it opens setup step 2; keys are kept encrypted and never shown). On an install
        without stored settings, run <code>brigarr-secret set &lt;name&gt;</code> on the Brigarr server instead, then restart Brigarr.
      </p>
    </div>
  );
}
