import type { Database } from '../db';
import type { AlertSource } from '../discord';
import { createQueue, createState } from './posted';

/** Phase 7b: an app failing for 10 minutes in a row → one message; one more when it's back. */

const DOWN_AFTER_MS = 10 * 60_000;

export function createAppsDownWatch(deps: { db: Database; probes: { name: string; ping: () => Promise<unknown> }[]; tz: string; now?: () => Date }): { tick(): Promise<void>; source: AlertSource } {
  const now = deps.now ?? (() => new Date());
  const state = createState(deps.db);
  const queue = createQueue(deps.db, 'apps-down');
  const time = (ms: number): string => new Intl.DateTimeFormat('en-US', { timeZone: deps.tz, hour: 'numeric', minute: '2-digit' }).format(new Date(ms));
  async function tick(): Promise<void> {
    const t = now().getTime();
    await Promise.all(deps.probes.map(async (p) => {
      const key = `app:${p.name}`;
      const s = state.get<{ failingSince: number | null; down: boolean }>(key) ?? { failingSince: null, down: false };
      let ok = true;
      try { await p.ping(); } catch { ok = false; }
      if (ok) {
        if (s.down) queue.push(`${key}:up:${t}`, `🟢 ${p.name} is back (down ${Math.round((t - s.failingSince!) / 60_000)} min)`);
        state.set(key, { failingSince: null, down: false });
        return;
      }
      const since = s.failingSince ?? t;
      if (!s.down && t - since >= DOWN_AFTER_MS) {
        queue.push(`${key}:down:${t}`, `🔴 ${p.name} can't be reached (since ${time(since)})`);
        state.set(key, { failingSince: since, down: true });
      } else state.set(key, { failingSince: since, down: s.down });
    }));
  }
  return { tick, source: queue.source };
}
