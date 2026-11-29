import { randomBytes } from 'node:crypto';
import type { ActionId } from '@brigarr/contracts';
import type { AdminSession } from './auth-types';
import type { Database } from './db';
import type { AboutRef, ActionStore } from './discord';
import type { DiscordTransport, OutButton, Tap } from './discord-bot';
import { ALL_WRITES_ON, type WriteTarget, type WritesOn } from './writes';
import type { WriteKind } from './stages';

/** Phase 7b: buttons under alerts — stored rows, James-only taps, confirms, reason boxes, stale and expired alerts. */

export interface ActionHandler {
  label: string;
  style: OutButton['style'];
  /** Asked privately before anything runs. */
  confirm?: { text: string; yes: string } | ((about: AboutRef) => { text: string; yes: string });
  /** A reason box opens first; the reason arrives in input.reason. */
  modal?: { title: string; label: string; min: number; max: number };
  /** One button per arg instead of one (e.g. one per app in an updates message). */
  variants?(about: AboutRef): { arg: string; label: string }[];
  /** Which stage gate the action writes under (phase 8b); missing = the plain per-app switch. */
  kind?: WriteKind;
  /** The writes this action makes (phase 8a): its button hides while any of them is off. Missing = none. */
  needs?(about: AboutRef): WriteTarget[];
  stillValid(about: AboutRef, arg?: string): { ok: true } | { ok: false; text: string };
  /** The result line for the message ("✅ Approved"); throwing keeps the buttons. */
  run(about: AboutRef, who: AdminSession, input: { reason?: string; arg?: string }): Promise<string>;
}

export interface DiscordActions extends ActionStore {
  /** This Brigarr's button tag (6 hex), kept in its database: a tap on another Brigarr's buttons is refused. */
  tag: string;
  handle(t: Tap): Promise<void>;
  expireOld(): Promise<void>;
}

export const DISCORD_WHO = (ownerId: string): AdminSession => ({ sub: `discord:${ownerId}`, name: 'The owner (via Discord)', groups: [], expiresAt: Number.MAX_SAFE_INTEGER });

const LIVE_MS = 7 * 24 * 3600_000;
const ID = /^brigarr:([0-9a-f]{6}):(\d{1,12}):([a-z.]+)(?::([a-z0-9_-]{1,41}))?$/;
const OLDER = 'This alert is from an older Brigarr — open Brigarr.';
const WRITES_OFF_TAP = "That can't be done yet — writes are off. Open Brigarr.";

interface MsgRow { id: number; message_id: string | null; about_json: string; buttons_json: string; original: string; created_at: string; state: 'open' | 'running' | 'answered' | 'expired'; result: string; done_args: string }

export function createDiscordActions(deps: {
  db: Database; transport: DiscordTransport; ownerId: string; adminUrl: string; tz: string;
  handlers: Partial<Record<ActionId, ActionHandler>>; now?: () => Date;
  /** Which writes are on now for a kind of action (default all): buttons of actions needing an off write are hidden. */
  writesFor?: (kind: WriteKind | null) => WritesOn;
}): DiscordActions {
  const { db, transport } = deps;
  const now = deps.now ?? (() => new Date());
  db.exec(`CREATE TABLE IF NOT EXISTS discord_messages (
    id INTEGER PRIMARY KEY, message_id TEXT UNIQUE, about_json TEXT NOT NULL, buttons_json TEXT NOT NULL, original TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('open', 'running', 'answered', 'expired')), result TEXT NOT NULL DEFAULT '',
    done_args TEXT NOT NULL DEFAULT '[]')`);
  db.exec('CREATE TABLE IF NOT EXISTS discord_instance (id INTEGER PRIMARY KEY CHECK (id = 1), tag TEXT NOT NULL)');
  db.prepare('INSERT OR IGNORE INTO discord_instance (id, tag) VALUES (1, ?)').run(randomBytes(3).toString('hex'));
  const tag = (db.prepare('SELECT tag FROM discord_instance WHERE id = 1').get() as { tag: string }).tag;
  const writesFor = deps.writesFor ?? (() => ALL_WRITES_ON);
  const allowed = (h: ActionHandler, about: AboutRef): boolean => {
    const w = writesFor(h.kind ?? null);
    return (h.needs?.(about) ?? []).every((t) => w[t] === true);
  };
  const cutShort = db.prepare("SELECT * FROM discord_messages WHERE state = 'running'").all() as MsgRow[];
  const get = (id: number): MsgRow | undefined => db.prepare('SELECT * FROM discord_messages WHERE id = ?').get(id) as MsgRow | undefined;
  const time = (d: Date): string => new Intl.DateTimeFormat('en-US', { timeZone: deps.tz, hour: 'numeric', minute: '2-digit' }).format(d);

  function buttonsOf(row: MsgRow, disabled = false): OutButton[][] {
    const about = JSON.parse(row.about_json) as AboutRef;
    const done = new Set(JSON.parse(row.done_args) as string[]);
    const out: OutButton[] = [];
    for (const a of JSON.parse(row.buttons_json) as ActionId[]) {
      const h = deps.handlers[a];
      if (!h || !allowed(h, about)) continue;
      if (h.variants) {
        for (const v of h.variants(about)) if (!done.has(v.arg)) out.push({ id: `brigarr:${tag}:${row.id}:${a}:${v.arg}`, label: v.label, style: h.style, ...(disabled ? { disabled: true } : {}) });
      } else out.push({ id: `brigarr:${tag}:${row.id}:${a}`, label: h.label, style: h.style, ...(disabled ? { disabled: true } : {}) });
    }
    return out.length ? [out] : [];
  }
  const text = (row: MsgRow, extra?: string): string => [row.original, row.result, extra].filter(Boolean).join('\n');

  async function edit(row: MsgRow, extra: string | undefined, buttons: OutButton[][]): Promise<void> {
    if (row.message_id) await transport.edit(row.message_id, { content: text(row, extra), buttons });
  }

  async function handle(t: Tap): Promise<void> {
    if (!t.customId.startsWith('brigarr:')) return;
    if (t.userId !== deps.ownerId) return t.replyPrivate('Only the owner can do that.');
    const m = ID.exec(t.customId);
    if (!m || m[1] !== tag) return t.replyPrivate(OLDER);
    const rowId = Number(m[2]);
    const action = m[3]!;
    const arg = m[4];
    const row = get(rowId);
    if (!row || !row.message_id) return t.replyPrivate('This alert is no longer known — open Brigarr.');
    if (action === 'cancel') return t.ack();
    if (row.state === 'expired') return t.replyPrivate('This alert has expired — open Brigarr.');
    if (row.state === 'answered') return t.replyPrivate('Already done.');
    if (row.state === 'running') return t.replyPrivate('Already working on it.');
    const h = deps.handlers[action as ActionId];
    if (!h || !(JSON.parse(row.buttons_json) as string[]).includes(action)) return t.replyPrivate('This button does nothing any more — open Brigarr.');
    if (!allowed(h, JSON.parse(row.about_json) as AboutRef)) return t.replyPrivate(WRITES_OFF_TAP);
    const variant = h.variants ? arg : undefined;
    if (h.variants && !variant) return t.replyPrivate('This button does nothing any more — open Brigarr.');
    if (h.confirm && arg !== 'yes' && !h.variants) {
      const c = typeof h.confirm === 'function' ? h.confirm(JSON.parse(row.about_json) as AboutRef) : h.confirm;
      return t.confirmPrivate(c.text, [
        { id: `brigarr:${tag}:${rowId}:${action}:yes`, label: c.yes, style: 'danger' },
        { id: `brigarr:${tag}:${rowId}:cancel`, label: 'Keep it', style: 'secondary' },
      ]);
    }
    if (h.modal && t.kind === 'button') return t.openModal({ id: `brigarr:${tag}:${rowId}:${action}:modal`, ...h.modal });
    const reason = t.kind === 'modal' ? (t.fields?.reason ?? '').trim() : undefined;

    await t.ack();
    // Claim the row: only one tap runs at a time.
    if (db.prepare("UPDATE discord_messages SET state = 'running' WHERE id = ? AND state = 'open'").run(rowId).changes !== 1) {
      return t.replyPrivate('Already working on it.');
    }
    const about = JSON.parse(row.about_json) as AboutRef;
    const valid = h.stillValid(about, variant);
    if (!valid.ok) {
      const result = [row.result, valid.text].filter(Boolean).join('\n');
      if (variant) {
        // Only this arg is stale (e.g. one app already up to date): its button goes, the others stay.
        const doneArgs = [...(JSON.parse(row.done_args) as string[]), variant];
        db.prepare("UPDATE discord_messages SET state = 'open', result = ?, done_args = ? WHERE id = ?").run(result, JSON.stringify(doneArgs), rowId);
        const after = get(rowId)!;
        const left = buttonsOf(after);
        if (!left.length) db.prepare("UPDATE discord_messages SET state = 'answered' WHERE id = ?").run(rowId);
        return edit(after, undefined, left);
      }
      db.prepare("UPDATE discord_messages SET state = 'answered', result = ? WHERE id = ?").run(result, rowId);
      return edit(get(rowId)!, undefined, []);
    }
    await edit(row, '⏳ Working on it…', buttonsOf(row, true));
    try {
      const line = await h.run(about, DISCORD_WHO(deps.ownerId), { ...(reason !== undefined ? { reason } : {}), ...(variant ? { arg: variant } : {}) });
      const result = [row.result, `${line} by the owner · ${time(now())}`].filter(Boolean).join('\n');
      const doneArgs = variant ? [...(JSON.parse(row.done_args) as string[]), variant] : [];
      db.prepare('UPDATE discord_messages SET result = ?, done_args = ?, state = ? WHERE id = ?').run(result, JSON.stringify(doneArgs), 'open', rowId);
      const after = get(rowId)!;
      const left = variant ? buttonsOf(after) : [];
      if (!left.length) db.prepare("UPDATE discord_messages SET state = 'answered' WHERE id = ?").run(rowId);
      await edit(after, undefined, left);
    } catch (e) {
      db.prepare("UPDATE discord_messages SET state = 'open' WHERE id = ?").run(rowId);
      await edit(row, `⚠️ ${e instanceof Error ? e.message : 'That did not work.'}`, buttonsOf(row));
    }
  }

  async function expireOld(): Promise<void> {
    const cut = new Date(now().getTime() - LIVE_MS).toISOString();
    db.prepare("DELETE FROM discord_messages WHERE message_id IS NULL AND created_at < ?").run(new Date(now().getTime() - 3600_000).toISOString());
    for (const row of db.prepare("SELECT * FROM discord_messages WHERE state = 'open' AND message_id IS NOT NULL AND created_at < ?").all(cut) as MsgRow[]) {
      db.prepare("UPDATE discord_messages SET state = 'expired' WHERE id = ?").run(row.id);
      await edit(row, `Open Brigarr to decide: ${deps.adminUrl}`, []);
    }
  }

  // A tap cut short by a restart: say so in the message and give the buttons back (its job, if any, is followed by its own service).
  for (const row of cutShort) db.prepare("UPDATE discord_messages SET state = 'open' WHERE id = ?").run(row.id);
  void Promise.all(cutShort.map((row) => edit(row, 'Brigarr restarted — check the result in Brigarr, or tap again.', buttonsOf(row)))).catch(() => undefined);

  return {
    tag,
    reserve(about, buttons) {
      return Number(db.prepare("INSERT INTO discord_messages (about_json, buttons_json, created_at, state) VALUES (?, ?, ?, 'open')")
        .run(JSON.stringify(about), JSON.stringify(buttons), now().toISOString()).lastInsertRowid);
    },
    attach(rowId, messageId, content) {
      db.prepare('UPDATE discord_messages SET message_id = ?, original = ? WHERE id = ?').run(messageId, content, rowId);
    },
    drop(rowId) {
      db.prepare('DELETE FROM discord_messages WHERE id = ? AND message_id IS NULL').run(rowId);
    },
    buttonsFor(rowId) {
      const row = get(rowId);
      return row ? buttonsOf(row) : [];
    },
    handle,
    expireOld,
  };
}
