import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Database } from './db';

/**
 * Setup wizard: the one-time link that opens setup before an owner exists. The code is printed once (container log and
 * the host script), stored only as a hash, valid 24 hours, used once; a new one replaces the old.
 */

const VALID_MS = 24 * 3600_000;
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest();

function migrate(db: Database): void {
  db.exec('CREATE TABLE IF NOT EXISTS setup_codes (hash BLOB NOT NULL, expires_at INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0)');
}

export function issueSetupCode(db: Database, now: number): string {
  migrate(db);
  const code = randomBytes(32).toString('base64url');
  db.transaction(() => {
    db.prepare('DELETE FROM setup_codes').run();
    db.prepare('INSERT INTO setup_codes (hash, expires_at) VALUES (?, ?)').run(sha(code), now + VALID_MS);
  })();
  return code;
}

export function useSetupCode(db: Database, code: string, now: number): boolean {
  migrate(db);
  if (typeof code !== 'string' || code.length > 100) return false;
  const row = db.prepare('SELECT rowid AS id, hash, expires_at, used FROM setup_codes').get() as { id: number; hash: Buffer; expires_at: number; used: number } | undefined;
  if (!row || row.used || row.expires_at < now) return false;
  if (!timingSafeEqual(row.hash, sha(code))) return false;
  // Used once: a second browser with the same link gets nothing.
  return db.prepare('UPDATE setup_codes SET used = 1 WHERE rowid = ? AND used = 0').run(row.id).changes === 1;
}
