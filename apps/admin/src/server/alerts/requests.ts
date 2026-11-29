import type { Database } from '../db';
import type { ActionHandler } from '../discord-actions';
import { escapeMd, type AboutRef, type AlertSource } from '../discord';
import type { RequestService } from '../request-service';

/** Guest requests in Discord: the 6b messages, now with Approve / Decline buttons on waiting ones (phase 7b). */

type AlertState = 'waiting' | 'declined' | 'ready';
const ALERT_OF: Record<string, AlertState> = { requested: 'waiting', review: 'waiting', declined: 'declined', ready: 'ready' };

interface Row { id: number; kind: string; title: string; year: number | null; seasons_json: string | null; state: string; reason: string | null; requester_name: string }

/** The 6b request alerts as a source: first run marks what is already there (old news). */
export function createRequestAlerts(db: Database, adminUrl: string): AlertSource {
  db.exec(`
    CREATE TABLE IF NOT EXISTS discord_posted (request_id INTEGER NOT NULL, alert TEXT NOT NULL, PRIMARY KEY (request_id, alert));
    CREATE TABLE IF NOT EXISTS discord_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  const pending = db.prepare(`SELECT id, kind, title, year, seasons_json, state, reason, requester_name FROM requests r
    WHERE state IN ('requested', 'review', 'declined', 'ready')
      AND NOT EXISTS (SELECT 1 FROM discord_posted p WHERE p.request_id = r.id AND p.alert = CASE r.state WHEN 'declined' THEN 'declined' WHEN 'ready' THEN 'ready' ELSE 'waiting' END)
    ORDER BY seq`);
  const markRow = db.prepare('INSERT OR IGNORE INTO discord_posted (request_id, alert) VALUES (?, ?)');

  function message(r: Row, alert: AlertState): string {
    const name = `**${escapeMd(r.title)}${r.year ? ` (${r.year})` : ''}**`;
    let what = r.kind === 'show' ? 'Show' : 'Movie';
    if (r.kind === 'show' && r.seasons_json) {
      const s = JSON.parse(r.seasons_json) as 'all' | number[];
      what += s === 'all' ? ' · all seasons' : ` · season${s.length === 1 ? '' : 's'} ${s.join(', ')}`;
    }
    const who = `asked by ${escapeMd(r.requester_name)}`;
    if (alert === 'waiting') return `🔔 New request: ${name}\n${what} · ${who}${r.state === 'review' ? ' · needs a look' : ''}\nApprove or decline: ${adminUrl}/requests`;
    if (alert === 'declined') return `✖️ Declined: ${name}\n${what} · ${who}${r.reason ? `\nReason: ${escapeMd(r.reason)}` : ''}`;
    return `✅ Ready: ${name}\n${what} · ${who}`;
  }

  return {
    kind: 'requests',
    pending() {
      const rows = pending.all() as Row[];
      if (!db.prepare("SELECT 1 FROM discord_meta WHERE key = 'started'").get()) {
        db.transaction(() => {
          for (const r of rows) markRow.run(r.id, ALERT_OF[r.state]!);
          db.prepare("INSERT INTO discord_meta (key, value) VALUES ('started', ?)").run(new Date().toISOString());
        })();
        return [];
      }
      return rows.map((r) => {
        const alert = ALERT_OF[r.state]!;
        const base = { key: `${r.id}:${alert}`, kind: 'requests' as const, content: message(r, alert) };
        if (alert !== 'waiting') return base;
        const buttons: ('request.approve' | 'request.decline')[] = r.state === 'review' ? ['request.decline'] : ['request.approve', 'request.decline'];
        return { ...base, actions: { about: { type: 'request' as const, id: r.id, state: r.state }, buttons } };
      });
    },
    mark(key) {
      const [id, alert] = key.split(':');
      markRow.run(Number(id), alert);
    },
  };
}

const DONE: Record<string, string> = { declined: 'declined' };

export function requestHandlers(deps: { db: Database; requests: Pick<RequestService, 'decide'>; adminUrl: string }): Record<'request.approve' | 'request.decline', ActionHandler> {
  function stillValid(about: AboutRef): { ok: true } | { ok: false; text: string } {
    if (about.type !== 'request') return { ok: false, text: 'This request changed — open Brigarr.' };
    const r = deps.db.prepare('SELECT state, decided_by FROM requests WHERE id = ?').get(about.id) as { state: string; decided_by: string | null } | undefined;
    if (!r) return { ok: false, text: 'This request is gone.' };
    if (r.state === about.state) return { ok: true };
    if (r.state === 'requested' || r.state === 'review') return { ok: false, text: 'This request changed — open Brigarr.' };
    return { ok: false, text: `Already ${DONE[r.state] ?? 'approved'} in Brigarr${r.decided_by ? ` by ${escapeMd(r.decided_by)}` : ''}.` };
  }
  const id = (about: AboutRef): number => { if (about.type !== 'request') throw new Error('not a request'); return about.id; };
  return {
    'request.approve': {
      label: 'Approve', style: 'success', stillValid, kind: 'requests',
      needs: (about) => {
        const r = deps.db.prepare('SELECT kind FROM requests WHERE id = ?').get(id(about)) as { kind: string } | undefined;
        return [r?.kind === 'movie' ? 'radarr' : 'sonarr'];
      },
      run: async (about, who) => {
        const after = await deps.requests.decide(id(about), { approve: true }, who);
        // No section could be chosen: the request waits on the Requests page instead of being added.
        return after.state === 'review' ? `📋 Needs a section — open Brigarr: ${deps.adminUrl}/requests` : '✅ Approved';
      },
    },
    'request.decline': {
      label: 'Decline', style: 'danger', stillValid,
      modal: { title: 'Decline request', label: 'Reason (the guest sees this)', min: 1, max: 200 },
      run: async (about, who, input) => {
        const reason = (input.reason ?? '').trim().slice(0, 200);
        await deps.requests.decide(id(about), { approve: false, reason }, who);
        return `✖️ Declined: ${escapeMd(reason)}`;
      },
    },
  };
}
