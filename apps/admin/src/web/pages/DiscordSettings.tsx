import type { AlertKind, DiscordStatus } from '@brigarr/contracts';
import { useEffect, useState } from 'react';
import { getDiscordStatus, setDiscordSwitch } from '../api';

/** Phase 7b: is the BrigARR bot connected, and which alerts go to Discord. */

const LABELS: [AlertKind, string][] = [
  ['requests', 'Guest requests'], ['invites', 'New accounts'], ['updates', 'Updates'], ['held', 'Held copies'],
  ['held-reminder', 'Daily held reminder'], ['download-failed', 'Failed downloads'], ['problems', 'Problems found'],
  ['review', 'New on Review'], ['drives', 'Drive space low'], ['apps-down', "App can't be reached"], ['batches', 'Move batch finished'], ['indexers', 'Indexer failing'],
];

function connection(s: DiscordStatus): string {
  if (s.mode === 'off') return 'Discord alerts are off.';
  if (s.mode === 'webhook') return 'Webhook only (no buttons)';
  return s.connected ? 'Connected as BrigARR' : `Not connected: ${s.lastError ?? 'connecting…'}`;
}

export function DiscordSettings() {
  const [s, setS] = useState<DiscordStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { getDiscordStatus().then(setS, () => setError('Could not load the Discord settings.')); }, []);
  async function toggle(kind: AlertKind, on: boolean) {
    setS((cur) => (cur ? { ...cur, switches: { ...cur.switches, [kind]: on } } : cur));
    try { setS(await setDiscordSwitch(kind, on)); setError(null); } catch { setError('Could not save that switch.'); }
  }
  return (
    <div className="hm-panel">
      <h3>Discord</h3>
      {error ? <p className="hm-error" role="alert">{error}</p> : null}
      {s === null ? <p className="hm-muted">Loading…</p> : (
        <>
          <p className="hm-muted">{connection(s)}</p>
          {s.mode === 'off' ? null : (
            <ul className="hm-list">{LABELS.map(([kind, label]) => (
              <li key={kind}>
                <label><input type="checkbox" aria-label={label} checked={s.switches[kind] ?? true} onChange={(e) => void toggle(kind, e.target.checked)} /> {label}</label>
              </li>
            ))}</ul>
          )}
        </>
      )}
    </div>
  );
}
