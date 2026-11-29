import {
  checkPassword, checkUsername, INVALID_INVITE, NAME_TAKEN,
  type GuideInfo, type InviteKind, type InviteRow, type InviteStatus, type JoinBody, type NewInviteAnswer, type NewInviteBody,
} from '@brigarr/contracts';
import type { JellyfinAccounts } from '@brigarr/clients';
import { createHash, randomBytes } from 'node:crypto';
import { BadRequestError, NotFoundError } from './classification-service';
import type { Database } from './db';
import { escapeMd } from './discord';

/** Phase 6d: invites. Codes are stored as SHA-256 only; accounts are made one at a time. */

export type InviteMode = 'off' | 'test' | 'on';
export const TEST_PREFIX = 'brigarr-test-';
export const DEFAULT_HOUSE_RULES = [
  "Ask for things you'll actually watch.",
  'Requests may wait for {owner} to approve them, and there may be a limit per week.',
  'Kid accounts only see kid-safe titles.',
  "Please don't share your login.",
  'Something wrong or missing? Tell {owner}.',
].join('\n');
const HOUSE_RULES_MAX = 2000;
const CANT_NOW = "Brigarr can't make accounts right now. Try again soon.";

export type AcceptResult = { ok: true; username: string } | { ok: false; status: 400 | 409 | 410 | 503; error: string };

export function migrateInvites(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS invites (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code_hash TEXT NOT NULL UNIQUE,
      kind TEXT NOT NULL,
      note TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      uses_left INTEGER NOT NULL,
      revoked_at TEXT,
      made_by TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS invite_accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      jellyfin_id TEXT NOT NULL,
      username TEXT NOT NULL,
      invite_id INTEGER NOT NULL,
      made_at TEXT NOT NULL,
      status TEXT NOT NULL,
      posted INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS house_rules (id INTEGER PRIMARY KEY CHECK (id = 1), text TEXT NOT NULL);
  `);
}

interface InviteDbRow { id: number; code_hash: string; kind: InviteKind; note: string; created_at: string; expires_at: string; uses_left: number; revoked_at: string | null }
interface AccountRow { id: number; jellyfin_id: string; username: string; invite_id: number; status: 'ok' | 'orphan' | 'removed'; posted: number }

export interface InviteServiceDeps {
  db: Database;
  accounts: Pick<JellyfinAccounts, 'nameTaken' | 'kidsLibraryIds' | 'create' | 'setPolicy' | 'remove' | 'claimByName'>;
  mode: InviteMode;
  kidsLibraries: string[];
  siteUrl: string;
  ownerName(): Promise<string>;
  now?: () => Date;
}

const hash = (code: string) => createHash('sha256').update(code, 'utf8').digest('hex');

/** Jellyfin's own policy from the new user, with Brigarr's rules on top (Regular: all but Live TV; Kid: only the Kids libraries). */
export function policyFor(kind: InviteKind, base: Record<string, unknown>, kidsIds: string[]): Record<string, unknown> {
  const p: Record<string, unknown> = {
    ...base, IsAdministrator: false, IsDisabled: false, EnableLiveTvAccess: false, EnableLiveTvManagement: false,
    EnableContentDeletion: false, EnableRemoteAccess: true,
  };
  delete p.MaxParentalRating;
  // Kids: only the Kids libraries, and no plugin channels (they aren't kid-filtered).
  if (kind === 'kid') return { ...p, EnableAllFolders: false, EnabledFolders: kidsIds, EnableAllChannels: false, EnabledChannels: [] };
  return { ...p, EnableAllFolders: true };
}

export function createInviteService(deps: InviteServiceDeps) {
  const { db } = deps;
  migrateInvites(db);
  const now = deps.now ?? (() => new Date());
  const base = deps.siteUrl.replace(/\/+$/, '');
  const log = db.prepare('INSERT INTO change_log (at, who_sub, who_name, action, target, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?, ?)');

  const usedBy = (id: number): string[] =>
    (db.prepare("SELECT username FROM invite_accounts WHERE invite_id = ? AND status != 'orphan' ORDER BY id").all(id) as { username: string }[]).map((r) => r.username);
  const statusOf = (r: InviteDbRow): InviteStatus =>
    r.revoked_at ? 'revoked' : r.uses_left <= 0 ? 'used-up' : r.expires_at <= now().toISOString() ? 'expired' : 'open';
  const toRow = (r: InviteDbRow): InviteRow => ({
    id: r.id, kind: r.kind, note: r.note, createdAt: r.created_at, expiresAt: r.expires_at, usesLeft: r.uses_left, usedBy: usedBy(r.id), status: statusOf(r),
  });
  const byCode = (code: string) => db.prepare('SELECT * FROM invites WHERE code_hash = ?').get(hash(code)) as InviteDbRow | undefined;

  async function create(b: NewInviteBody, who: { sub: string; name: string }): Promise<NewInviteAnswer> {
    if (deps.mode === 'off') throw new BadRequestError('Invites are switched off.');
    if (b.kind === 'kid' && !(await deps.accounts.kidsLibraryIds(deps.kidsLibraries)).length) {
      throw new BadRequestError('No Kids library found in Jellyfin, so a Kid invite would see nothing.');
    }
    const code = randomBytes(32).toString('base64url');
    const at = now();
    const expires = new Date(at.getTime() + b.days * 86_400_000).toISOString();
    const r = db.prepare('INSERT INTO invites (code_hash, kind, note, created_at, expires_at, uses_left, made_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(hash(code), b.kind, b.note, at.toISOString(), expires, b.uses, who.name);
    const id = Number(r.lastInsertRowid);
    log.run(at.toISOString(), who.sub, who.name, 'invites.create', `invite:${id}`, null, JSON.stringify({ kind: b.kind, note: b.note, days: b.days, uses: b.uses }));
    return { invite: toRow(db.prepare('SELECT * FROM invites WHERE id = ?').get(id) as InviteDbRow), link: `${base}/join/${code}` };
  }

  const list = (): InviteRow[] => (db.prepare('SELECT * FROM invites ORDER BY id DESC LIMIT 500').all() as InviteDbRow[]).map(toRow);

  function revoke(id: number, who: { sub: string; name: string }): void {
    const r = db.prepare('SELECT * FROM invites WHERE id = ?').get(id) as InviteDbRow | undefined;
    if (!r) throw new NotFoundError('invite not found');
    if (r.revoked_at) return;
    db.prepare('UPDATE invites SET revoked_at = ? WHERE id = ?').run(now().toISOString(), id);
    log.run(now().toISOString(), who.sub, who.name, 'invites.revoke', `invite:${id}`, null, null);
  }

  function check(code: string): { ok: true; kind: InviteKind } | { ok: false } {
    if (deps.mode === 'off') return { ok: false };
    const r = byCode(code);
    return r && statusOf(r) === 'open' ? { ok: true, kind: r.kind } : { ok: false };
  }

  async function acceptNow(b: JoinBody): Promise<AcceptResult> {
    if (deps.mode === 'off') return { ok: false, status: 503, error: 'Invites are switched off.' };
    const inv = byCode(b.code);
    if (!inv || statusOf(inv) !== 'open') return { ok: false, status: 410, error: INVALID_INVITE };
    const bad = checkUsername(b.username) ?? checkPassword(b.password, b.username);
    if (bad) return { ok: false, status: 400, error: bad };
    if (deps.mode === 'test' && !b.username.toLowerCase().startsWith(TEST_PREFIX)) {
      return { ok: false, status: 400, error: `While Brigarr is being tested, names must start with ${TEST_PREFIX}` };
    }
    let kidsIds: string[] = [];
    try {
      if (await deps.accounts.nameTaken(b.username)) return { ok: false, status: 409, error: NAME_TAKEN };
      if (inv.kind === 'kid') {
        kidsIds = await deps.accounts.kidsLibraryIds(deps.kidsLibraries);
        if (!kidsIds.length) return { ok: false, status: 503, error: CANT_NOW };
      }
    } catch {
      return { ok: false, status: 503, error: CANT_NOW };
    }
    const at = now().toISOString();
    /** Undo a user Brigarr made but couldn't finish; if even that fails, record it so Discord and the clean-up know. */
    const undo = async (id: string): Promise<AcceptResult> => {
      try {
        await deps.accounts.remove(id);
      } catch {
        db.prepare("INSERT INTO invite_accounts (jellyfin_id, username, invite_id, made_at, status) VALUES (?, ?, ?, ?, 'orphan')").run(id, b.username, inv.id, at);
      }
      return { ok: false, status: 503, error: CANT_NOW };
    };
    let made: { id: string; policy: Record<string, unknown> };
    try {
      made = await deps.accounts.create(b.username, b.password);
    } catch (e) {
      // A clear refusal (an HTTP status) made nothing. Anything else (timeout, lost answer) may have made the user.
      if (typeof (e as { status?: unknown }).status === 'number') return { ok: false, status: 503, error: CANT_NOW };
      let id: string | null = null;
      try {
        id = await deps.accounts.claimByName(b.username);
      } catch {
        db.prepare("INSERT INTO invite_accounts (jellyfin_id, username, invite_id, made_at, status) VALUES ('', ?, ?, ?, 'orphan')").run(b.username, inv.id, at);
        return { ok: false, status: 503, error: CANT_NOW };
      }
      return id ? undo(id) : { ok: false, status: 503, error: CANT_NOW };
    }
    try {
      await deps.accounts.setPolicy(made.id, policyFor(inv.kind, made.policy, kidsIds));
    } catch {
      return undo(made.id);
    }
    db.transaction(() => {
      db.prepare('UPDATE invites SET uses_left = uses_left - 1 WHERE id = ?').run(inv.id);
      db.prepare("INSERT INTO invite_accounts (jellyfin_id, username, invite_id, made_at, status) VALUES (?, ?, ?, ?, 'ok')").run(made.id, b.username, inv.id, at);
      log.run(at, 'invite', b.username, 'invites.use', `invite:${inv.id}`, null, JSON.stringify({ username: b.username, kind: inv.kind }));
    })();
    return { ok: true, username: b.username };
  }

  // One account at a time: two people on the last use of an invite can't both get one.
  let queue: Promise<unknown> = Promise.resolve();
  function accept(b: JoinBody): Promise<AcceptResult> {
    const run = queue.then(() => acceptNow(b));
    queue = run.catch(() => undefined);
    return run;
  }

  async function removeTestAccounts(who: { sub: string; name: string }): Promise<{ removed: number; failed: number }> {
    if (deps.mode !== 'test') throw new BadRequestError('Removing test accounts is only possible while testing.');
    const rows = (db.prepare("SELECT * FROM invite_accounts WHERE status != 'removed'").all() as AccountRow[])
      .filter((r) => r.username.toLowerCase().startsWith(TEST_PREFIX));
    let removed = 0;
    let failed = 0;
    for (const r of rows) {
      try {
        await deps.accounts.remove(r.jellyfin_id);
        db.prepare("UPDATE invite_accounts SET status = 'removed' WHERE id = ?").run(r.id);
        log.run(now().toISOString(), who.sub, who.name, 'invites.remove-test-account', `jellyfin-user:${r.username}`, null, null);
        removed++;
      } catch {
        failed++;
      }
    }
    return { removed, failed };
  }

  const houseRules = (): string => (db.prepare('SELECT text FROM house_rules WHERE id = 1').get() as { text: string } | undefined)?.text ?? DEFAULT_HOUSE_RULES;

  function setHouseRules(text: string, who: { sub: string; name: string }): string {
    const t = text.replace(/\r\n?/g, '\n').trim();
    if (t.length > HOUSE_RULES_MAX) throw new BadRequestError(`House rules can be at most ${HOUSE_RULES_MAX} characters.`);
    const before = houseRules();
    db.prepare('INSERT INTO house_rules (id, text) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET text = excluded.text').run(t);
    log.run(now().toISOString(), who.sub, who.name, 'invites.house-rules', 'house-rules', JSON.stringify(before), JSON.stringify(t));
    return t;
  }

  async function guideInfo(kind: InviteKind): Promise<GuideInfo> {
    let owner = 'the owner';
    try {
      owner = (await deps.ownerName()) || owner;
    } catch {
      // Jellyfin down: the guide still shows, with a neutral name.
    }
    return { ownerName: owner, houseRules: houseRules().replaceAll('{owner}', owner), kind };
  }

  function pendingAlerts(): { key: string; content: string }[] {
    const rows = db.prepare(`SELECT a.*, i.kind, i.note FROM invite_accounts a JOIN invites i ON i.id = a.invite_id
      WHERE a.posted = 0 AND a.status IN ('ok', 'orphan') ORDER BY a.id`).all() as (AccountRow & { kind: InviteKind; note: string })[];
    return rows.map((r) => ({
      key: `account:${r.id}`,
      content: r.status === 'orphan'
        ? `⚠️ Brigarr made the Jellyfin user **${escapeMd(r.username)}** but couldn't finish or undo it. Remove it in Jellyfin.`
        : `🆕 New account: **${escapeMd(r.username)}** (${r.kind === 'kid' ? 'Kid' : 'Regular'})${r.note ? ` from invite *${escapeMd(r.note)}*` : ''}`,
    }));
  }

  function markAlerted(key: string): void {
    const id = Number(key.split(':')[1]);
    if (Number.isInteger(id)) db.prepare('UPDATE invite_accounts SET posted = 1 WHERE id = ?').run(id);
  }

  return { mode: deps.mode, create, list, revoke, check, accept, removeTestAccounts, houseRules, setHouseRules, guideInfo, pendingAlerts, markAlerted };
}
export type InviteService = ReturnType<typeof createInviteService>;
