import type { Database } from './db';

/** Phase 6b: guest requests (the admin is the source of truth), followers, per-person request settings. */
export function migrateRequests(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guest_request_id TEXT NOT NULL UNIQUE,
      requester_id TEXT NOT NULL,
      requester_name TEXT NOT NULL,
      kind TEXT NOT NULL,
      tmdb_id INTEGER NOT NULL,
      tvdb_id INTEGER,
      title TEXT NOT NULL,
      year INTEGER,
      seasons_json TEXT,
      state TEXT NOT NULL,
      progress REAL,
      eta_sec INTEGER,
      reason TEXT,
      app_id INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      decided_by TEXT,
      searched_at TEXT,
      seq INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS requests_seq ON requests (seq);
    CREATE INDEX IF NOT EXISTS requests_title ON requests (kind, tmdb_id);
    CREATE TABLE IF NOT EXISTS request_followers (
      request_id INTEGER NOT NULL,
      jellyfin_id TEXT NOT NULL,
      name TEXT NOT NULL,
      guest_request_id TEXT NOT NULL UNIQUE,
      PRIMARY KEY (request_id, jellyfin_id)
    );
    CREATE TABLE IF NOT EXISTS person_settings (
      jellyfin_id TEXT PRIMARY KEY,
      json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS request_seq (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      n INTEGER NOT NULL
    );
    INSERT OR IGNORE INTO request_seq (id, n) VALUES (1, 0);
    CREATE TABLE IF NOT EXISTS discord_posted (request_id INTEGER NOT NULL, alert TEXT NOT NULL, PRIMARY KEY (request_id, alert));
    CREATE TABLE IF NOT EXISTS seerr_imports (
      seerr_id INTEGER PRIMARY KEY,
      request_id INTEGER NOT NULL,
      jellyfin_id TEXT NOT NULL
    );
  `);
  // Phase 9: rows brought over from Seerr.
  const cols = (db.prepare('PRAGMA table_info(requests)').all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes('imported')) db.exec('ALTER TABLE requests ADD COLUMN imported INTEGER NOT NULL DEFAULT 0');
}
