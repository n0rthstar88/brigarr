import BetterSqlite3 from 'better-sqlite3';

export type GuestDb = BetterSqlite3.Database;

/** The guest app's own database (guests, sessions, PINs, caches). ':memory:' for tests. */
export function openGuestDb(file: string): GuestDb {
  const db = new BetterSqlite3(file);
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS guests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      jellyfin_id TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      role TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      guest_id INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      last_used_at TEXT NOT NULL,
      role_checked_at TEXT NOT NULL,
      kids_profile INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS sessions_guest ON sessions (guest_id);
    CREATE TABLE IF NOT EXISTS pins (
      guest_id INTEGER PRIMARY KEY,
      hash TEXT NOT NULL,
      salt TEXT NOT NULL,
      failed INTEGER NOT NULL DEFAULT 0,
      locked_until TEXT
    );
    CREATE TABLE IF NOT EXISTS tmdb_cache (
      key TEXT PRIMARY KEY,
      json TEXT NOT NULL,
      fetched_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ratings (
      kind TEXT NOT NULL,
      tmdb_id INTEGER NOT NULL,
      rating TEXT,
      fetched_at TEXT NOT NULL,
      PRIMARY KEY (kind, tmdb_id)
    );
  `);
  // Phase 8c: each guest's own colour theme (null = the admin's default). Older databases get the column here.
  const cols = (db.prepare('PRAGMA table_info(guests)').all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes('theme')) db.exec('ALTER TABLE guests ADD COLUMN theme TEXT');
  return db;
}
