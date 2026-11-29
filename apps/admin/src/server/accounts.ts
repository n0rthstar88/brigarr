import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { Database } from './db';
import type { Store } from './store';
import { matchStep, verify as verifyCode } from './totp';

/**
 * Setup wizard: Brigarr's own admin accounts (the owner made in step 1, more later in Settings → Sign-in). Passwords are
 * scrypt hashes; an authenticator secret lives encrypted in the store; recovery codes are kept only as hashes.
 */

export interface AdminUser { id: number; username: string; role: 'owner' | 'admin'; totp: boolean }

const MIN_PASSWORD = 10;
const MAX_FAILS = 5;
const WINDOW_MS = 15 * 60_000;
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export function migrateAccounts(db: Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS admin_users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    role TEXT NOT NULL,
    pw_hash TEXT NOT NULL,
    totp INTEGER NOT NULL DEFAULT 0,
    recovery_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL
  )`);
}

const hashPw = (password: string, salt: Buffer): Buffer => scryptSync(password, salt, 32, SCRYPT);
const sha = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');
const totpName = (id: number) => `ACCOUNT_${id}_TOTP_SECRET`;

type Row = { id: number; username: string; role: 'owner' | 'admin'; pw_hash: string; totp: number; recovery_json: string };
const toUser = (r: Row): AdminUser => ({ id: r.id, username: r.username, role: r.role, totp: r.totp === 1 });

export function createAccounts(deps: { db: Database; store: Store | null; now?: () => number }) {
  const { db } = deps;
  const now = deps.now ?? Date.now;
  migrateAccounts(db);
  // Failed tries, per name and per address, kept in memory (a restart forgets them, which is fine).
  const fails = new Map<string, number[]>();
  const recent = (k: string): number[] => (fails.get(k) ?? []).filter((t) => now() - t < WINDOW_MS);
  const locked = (k: string) => recent(k).length >= MAX_FAILS;
  const fail = (k: string) => fails.set(k, [...recent(k), now()]);

  function create(u: { username: string; password: string; role: 'owner' | 'admin' }): AdminUser {
    const username = u.username.trim();
    if (!/^[A-Za-z0-9._-]{1,40}$/.test(username)) throw new Error('Use letters, numbers, dots, dashes or underscores (up to 40).');
    if (u.password.length < MIN_PASSWORD) throw new Error(`The password needs at least ${MIN_PASSWORD} characters.`);
    if (db.prepare('SELECT 1 FROM admin_users WHERE username = ?').get(username)) throw new Error('That name is already taken.');
    const salt = randomBytes(16);
    const stored = `scrypt$${salt.toString('base64')}$${hashPw(u.password, salt).toString('base64')}`;
    const r = db.prepare('INSERT INTO admin_users (username, role, pw_hash, created_at) VALUES (?, ?, ?, ?)').run(username, u.role, stored, new Date(now()).toISOString());
    return { id: Number(r.lastInsertRowid), username, role: u.role, totp: false };
  }

  function verify(username: string, password: string, ip: string): { ok: true; user: AdminUser } | { ok: false; reason: 'wrong' | 'locked' } {
    const nameKey = `u:${username.trim().toLowerCase()}`;
    const ipKey = `ip:${ip}`;
    if (locked(nameKey) || locked(ipKey)) return { ok: false, reason: 'locked' };
    const r = db.prepare('SELECT * FROM admin_users WHERE username = ?').get(username.trim()) as Row | undefined;
    // Same work whether or not the name exists, so timing doesn't tell which names are real.
    const [, saltB64 = '', hashB64 = ''] = (r?.pw_hash ?? 'scrypt$AAAAAAAAAAAAAAAAAAAAAA==$').split('$');
    const got = hashPw(password, Buffer.from(saltB64, 'base64'));
    const want = Buffer.from(hashB64, 'base64');
    if (!r || want.length !== got.length || !timingSafeEqual(got, want)) {
      fail(nameKey); fail(ipKey);
      return { ok: false, reason: 'wrong' };
    }
    return { ok: true, user: toUser(r) };
  }

  /** Turns the authenticator on (returns 8 recovery codes, shown once) or off (null). */
  function setTotp(id: number, secret: string | null): string[] {
    if (!deps.store) throw new Error('Authenticator codes need the settings store.');
    const who = { sub: `local:${id}`, name: 'account' };
    if (secret === null) {
      deps.store.set(totpName(id), null, who);
      db.prepare("UPDATE admin_users SET totp = 0, recovery_json = '[]' WHERE id = ?").run(id);
      return [];
    }
    const codes = Array.from({ length: 8 }, () => randomBytes(6).toString('base64url').slice(0, 10).toLowerCase());
    deps.store.set(totpName(id), secret, who);
    db.prepare('UPDATE admin_users SET totp = 1, recovery_json = ? WHERE id = ?').run(JSON.stringify(codes.map(sha)), id);
    return codes;
  }

  /** An authenticator code, or one unused recovery code (used up on success). */
  function checkCode(id: number, code: string): boolean {
    const r = db.prepare('SELECT * FROM admin_users WHERE id = ?').get(id) as Row | undefined;
    if (!r || r.totp !== 1 || !deps.store) return false;
    const secret = deps.store.get(totpName(id));
    if (secret && verifyCode(secret, code.trim(), now() / 1000)) return true;
    const hashes = JSON.parse(r.recovery_json) as string[];
    const h = sha(code.trim().toLowerCase());
    if (!hashes.includes(h)) return false;
    db.prepare('UPDATE admin_users SET recovery_json = ? WHERE id = ?').run(JSON.stringify(hashes.filter((x) => x !== h)), id);
    return true;
  }

  // Review I2: the last code step each account signed in with, so a seen code can't be replayed in its window.
  const lastStep = new Map<number, number>();

  /** The sign-in code step: wrong codes count toward the same lockout as wrong passwords (per name and per address). */
  function signInCode(id: number, code: string, ip: string): { ok: true } | { ok: false; reason: 'wrong' | 'locked' } {
    const r = db.prepare('SELECT * FROM admin_users WHERE id = ?').get(id) as Row | undefined;
    if (!r || r.totp !== 1 || !deps.store) return { ok: false, reason: 'wrong' };
    const nameKey = `u:${r.username.toLowerCase()}`;
    const ipKey = `ip:${ip}`;
    if (locked(nameKey) || locked(ipKey)) return { ok: false, reason: 'locked' };
    const secret = deps.store.get(totpName(id));
    const step = secret ? matchStep(secret, code.trim(), now() / 1000) : null;
    if (step !== null && step > (lastStep.get(id) ?? -1)) { lastStep.set(id, step); return { ok: true }; }
    if (step === null && checkRecovery(r, code)) return { ok: true };
    fail(nameKey); fail(ipKey);
    return { ok: false, reason: locked(nameKey) || locked(ipKey) ? 'locked' : 'wrong' };
  }

  function checkRecovery(r: Row, code: string): boolean {
    const hashes = JSON.parse(r.recovery_json) as string[];
    const h = sha(code.trim().toLowerCase());
    if (!hashes.includes(h)) return false;
    db.prepare('UPDATE admin_users SET recovery_json = ? WHERE id = ?').run(JSON.stringify(hashes.filter((x) => x !== h)), r.id);
    return true;
  }

  return {
    count: () => (db.prepare('SELECT COUNT(*) AS n FROM admin_users').get() as { n: number }).n,
    create, verify, setTotp, checkCode, signInCode,
    list: () => (db.prepare('SELECT * FROM admin_users ORDER BY id').all() as Row[]).map(toUser),
    get: (id: number) => { const r = db.prepare('SELECT * FROM admin_users WHERE id = ?').get(id) as Row | undefined; return r ? toUser(r) : null; },
  };
}
export type Accounts = ReturnType<typeof createAccounts>;
