import { AlertKind, type ActionId, type AlertSwitches } from '@brigarr/contracts';
import type { Database } from './db';
import type { DiscordTransport, OutButton } from './discord-bot';

/** Phase 6b §6.8: the admin's own alerts in the #media-stack Discord channel (a webhook). */

const WEBHOOK = /^https:\/\/(discord\.com|discordapp\.com)\/api\/webhooks\/\d+\/[\w-]+$/;

export function parseWebhookUrl(s: string): string {
  const v = s.trim();
  if (!WEBHOOK.test(v)) throw new Error('not a Discord webhook URL');
  return v;
}

/** Markdown and mentions in titles, names and reasons are shown as typed. */
export function escapeMd(s: string): string {
  return s.replace(/[\\*_~`|>[\]()#-]/g, (c) => `\\${c}`).replace(/@/g, '@​');
}

/** Phase 7b: what an alert's buttons are about — the record a tap is checked against (never the message text). */
export type AboutRef =
  | { type: 'held'; id: number; fingerprint: string }
  | { type: 'request'; id: number; state: string }
  | { type: 'update'; services: string[] }
  | { type: 'problem'; id: number; fingerprint: string };

export interface Alert {
  key: string;
  kind: AlertKind;
  content: string;
  /** Alerts sharing a group: more than GROUP_MAX in one round post as one message (no buttons). */
  group?: string;
  actions?: { about: AboutRef; buttons: ActionId[] };
  pingOwner?: boolean;
}

export interface AlertSource {
  kind: AlertKind;
  pending(): Alert[];
  mark(key: string): void;
  groupText?(alerts: Alert[]): string;
}

/** The part of the button store (discord-actions.ts) the notifier needs. */
export interface ActionStore {
  reserve(about: AboutRef, buttons: ActionId[]): number;
  attach(rowId: number, messageId: string, content: string): void;
  drop(rowId: number): void;
  buttonsFor(rowId: number, buttons: ActionId[]): OutButton[][];
}

const GROUP_MAX = 5;

export function createDiscordNotifier(deps: { db: Database; transport: DiscordTransport; adminUrl: string; sources: AlertSource[]; actions?: ActionStore & { expireOld(): Promise<void> } }) {
  const { db, transport } = deps;
  db.exec('CREATE TABLE IF NOT EXISTS alert_switches (kind TEXT PRIMARY KEY, on_flag INTEGER NOT NULL)');

  function switches(): AlertSwitches {
    const out = Object.fromEntries(AlertKind.options.map((k) => [k, true])) as Record<AlertKind, boolean>;
    for (const r of db.prepare('SELECT kind, on_flag FROM alert_switches').all() as { kind: AlertKind; on_flag: number }[]) {
      if (r.kind in out) out[r.kind] = r.on_flag === 1;
    }
    return out;
  }
  function setSwitch(kind: AlertKind, on: boolean, who: { sub: string; name: string }): AlertSwitches {
    const before = switches()[kind];
    db.prepare('INSERT INTO alert_switches (kind, on_flag) VALUES (?, ?) ON CONFLICT(kind) DO UPDATE SET on_flag = excluded.on_flag').run(kind, on ? 1 : 0);
    db.prepare('INSERT INTO change_log (at, who_sub, who_name, action, target, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(new Date().toISOString(), who.sub, who.name, 'alerts.switch', kind, JSON.stringify({ on: before }), JSON.stringify({ on }));
    return switches();
  }

  /** Sends one alert (with its buttons when it has any); false when Discord refused it. */
  async function sendOne(a: Alert): Promise<boolean> {
    if (!a.actions || !deps.actions) return (await transport.send({ content: a.content, ...(a.pingOwner ? { pingOwner: true } : {}) })) !== null;
    const row = deps.actions.reserve(a.actions.about, a.actions.buttons);
    const id = await transport.send({ content: a.content, buttons: deps.actions.buttonsFor(row, a.actions.buttons), ...(a.pingOwner ? { pingOwner: true } : {}) });
    if (id === null) { deps.actions.drop(row); return false; }
    deps.actions.attach(row, id, a.content);
    return true;
  }

  async function runRound(): Promise<void> {
    const on = switches();
    for (const src of deps.sources) {
      const all = src.pending();
      if (!on[src.kind]) { for (const a of all) src.mark(a.key); continue; }
      const groups = new Map<string, Alert[]>();
      for (const a of all) if (a.group) groups.set(a.group, [...(groups.get(a.group) ?? []), a]);
      const grouped = new Set<string>();
      for (const [, list] of groups) {
        if (list.length <= GROUP_MAX || !src.groupText) continue;
        if ((await transport.send({ content: src.groupText(list) })) === null) return; // Down or rate-limited: wait for the next round.
        for (const a of list) { src.mark(a.key); grouped.add(a.key); }
      }
      for (const a of all) {
        if (grouped.has(a.key)) continue;
        if (!(await sendOne(a))) return;
        src.mark(a.key);
      }
    }
    await deps.actions?.expireOld();
  }

  let running: Promise<void> | null = null;
  function notifyOnce(): Promise<void> {
    if (!running) running = runRound().finally(() => { running = null; });
    return running;
  }
  return { notifyOnce, switches, setSwitch };
}
