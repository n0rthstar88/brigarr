import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import type { Database } from './db';

/**
 * Setup wizard: Brigarr's settings, stored under their environment-variable names. Secret values (keys, tokens,
 * passwords) are encrypted with AES-256-GCM using a key file that lives outside the database (and outside backups of
 * it); the setting's name is the authenticated data, so a value can't be moved to another name.
 */

export interface Who { sub: string; name: string }

export interface Store {
  locked: false;
  get(name: string): string | undefined;
  /** null deletes. */
  set(name: string, value: string | null, who: Who): void;
  names(): string[];
  isSecret(name: string): boolean;
  /** Every value, decrypted (for building the config at start). */
  snapshot(): Record<string, string>;
}

export interface LockedStore { locked: true; reason: string }

const SECRET_PATTERN = /(_API_KEY|_TOKEN|_PASSWORD|_SECRET)$/;
const SECRET_EXTRA = new Set(['SESSION_KEY', 'GUEST_SESSION_KEY', 'DISCORD_WEBHOOK_URL']);

/** Which settings are secrets (encrypted at rest, never shown back, logged as "secret"). */
export const SECRET_SETTINGS: Pick<ReadonlySet<string>, 'has'> = {
  has: (name: string) => SECRET_PATTERN.test(name) || SECRET_EXTRA.has(name),
};

export function migrateStore(db: Database): void {
  db.exec('CREATE TABLE IF NOT EXISTS store (name TEXT PRIMARY KEY, secret INTEGER NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL)');
}

function readKey(keyFile: string): Buffer | LockedStore {
  let st;
  try { st = statSync(keyFile); } catch { return { locked: true, reason: `The store key file ${keyFile} is missing.` }; }
  // Group/other may not read it (the key opens every stored secret).
  if ((st.mode & 0o077) !== 0) return { locked: true, reason: `The store key file ${keyFile} is readable by others (chmod 600 it).` };
  let raw: Buffer;
  try { raw = readFileSync(keyFile); } catch { return { locked: true, reason: `The store key file ${keyFile} can't be read.` }; }
  if (raw.length < 32) return { locked: true, reason: `The store key file ${keyFile} is too short (needs 32 bytes).` };
  return raw.subarray(0, 32);
}

export function openStore(db: Database, keyFile: string, now: () => Date = () => new Date()): Store | LockedStore {
  migrateStore(db);
  const key = readKey(keyFile);
  if (!Buffer.isBuffer(key)) return key;

  const seal = (name: string, value: string): string => {
    const nonce = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', key, nonce);
    c.setAAD(Buffer.from(name, 'utf8'));
    const body = Buffer.concat([c.update(value, 'utf8'), c.final()]);
    return Buffer.concat([nonce, c.getAuthTag(), body]).toString('base64');
  };
  const open = (name: string, sealed: string): string => {
    try {
      const raw = Buffer.from(sealed, 'base64');
      const d = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
      d.setAAD(Buffer.from(name, 'utf8'));
      d.setAuthTag(raw.subarray(12, 28));
      return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
    } catch {
      // Wrong key, damaged value, or a value moved to another name. Never guess.
      throw new Error(`The stored value of ${name} cannot be read (wrong key or damaged).`);
    }
  };

  type Row = { name: string; secret: number; value: string };
  const read = (r: Row): string => (r.secret ? open(r.name, r.value) : r.value);
  // Review minor: a different key would make the first read at start throw and Brigarr crash-loop; say so instead.
  // A wrong key opens none of them; one damaged (or moved) value still fails alone, when it is read.
  const secretRows = db.prepare('SELECT name, secret, value FROM store WHERE secret = 1').all() as Row[];
  const opens = (r: Row) => { try { read(r); return true; } catch { return false; } };
  if (secretRows.length > 0 && !secretRows.some(opens)) {
    return { locked: true, reason: 'The store key file doesn’t open the stored settings (a different key?). Put the original key back.' };
  }
  const isSecret = (name: string) => SECRET_SETTINGS.has(name);

  return {
    locked: false,
    get(name) {
      const r = db.prepare('SELECT name, secret, value FROM store WHERE name = ?').get(name) as Row | undefined;
      return r ? read(r) : undefined;
    },
    set(name, value, who) {
      const at = now().toISOString();
      const secret = isSecret(name);
      db.transaction(() => {
        if (value === null) db.prepare('DELETE FROM store WHERE name = ?').run(name);
        else {
          db.prepare('INSERT INTO store (name, secret, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(name) DO UPDATE SET secret = excluded.secret, value = excluded.value, updated_at = excluded.updated_at')
            .run(name, secret ? 1 : 0, secret ? seal(name, value) : value, at);
        }
        db.prepare('INSERT INTO change_log (at, who_sub, who_name, action, target, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(at, who.sub, who.name, value === null ? 'store:delete' : 'store:set', `store:${name}`, null, value === null ? null : JSON.stringify(secret ? 'secret' : value));
      })();
    },
    names() {
      return (db.prepare('SELECT name FROM store ORDER BY name').all() as { name: string }[]).map((r) => r.name);
    },
    isSecret,
    snapshot() {
      const out: Record<string, string> = {};
      for (const r of db.prepare('SELECT name, secret, value FROM store').all() as Row[]) out[r.name] = read(r);
      return out;
    },
  };
}
