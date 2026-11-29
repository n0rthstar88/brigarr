import { migrateStore } from './store';
import BetterSqlite3 from 'better-sqlite3';
import { migrateDownloads } from './downloads-db';
import { migrateProblems } from './problems-db';

export type Database = BetterSqlite3.Database;

/** Opens (or creates) the admin database. ':memory:' is allowed for tests. */
export function openDb(file: string): Database {
  const db = new BetterSqlite3(file);
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS library_items (
      key TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS source_status (
      app TEXT PRIMARY KEY,
      ok INTEGER NOT NULL,
      message TEXT,
      refreshed_at TEXT
    );
    CREATE TABLE IF NOT EXISTS tmdb_cache (
      kind TEXT NOT NULL,
      tmdb_id INTEGER NOT NULL,
      json TEXT NOT NULL,
      fetched_at TEXT NOT NULL,
      PRIMARY KEY (kind, tmdb_id)
    );
    CREATE TABLE IF NOT EXISTS classifications (
      key TEXT PRIMARY KEY,
      stable_id TEXT NOT NULL,
      json TEXT NOT NULL,
      facts_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS pins (
      stable_id TEXT PRIMARY KEY,
      section TEXT NOT NULL,
      pinned_at TEXT NOT NULL,
      pinned_by TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS change_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at TEXT NOT NULL,
      who_sub TEXT NOT NULL,
      who_name TEXT NOT NULL,
      action TEXT NOT NULL,
      target TEXT NOT NULL,
      before_json TEXT,
      after_json TEXT
    );
    CREATE TABLE IF NOT EXISTS classification_status (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      ran_at TEXT,
      skipped INTEGER NOT NULL,
      tmdb_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS audio_cache (
      series_key TEXT PRIMARY KEY,
      marker TEXT NOT NULL,
      json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS apply_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      started_at TEXT NOT NULL,
      json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS move_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL,
      finished_at TEXT,
      status TEXT NOT NULL,
      json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS watch_saves (
      batch_id INTEGER NOT NULL,
      user_id TEXT NOT NULL,
      stable_id TEXT NOT NULL,
      season INTEGER,
      episode INTEGER,
      json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS watch_saves_batch ON watch_saves (batch_id);
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      json TEXT NOT NULL
    );
  `);
  // Phase 2: databases created by phase 1 lack the skipped column.
  const cols = db.prepare('PRAGMA table_info(source_status)').all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === 'skipped')) {
    db.exec('ALTER TABLE source_status ADD COLUMN skipped INTEGER NOT NULL DEFAULT 0');
  }
  // Phase 3: when a failed or stopped batch was checked, for the 30-day watch-data purge.
  const batchCols = db.prepare('PRAGMA table_info(move_batches)').all() as Array<{ name: string }>;
  if (!batchCols.some((c) => c.name === 'acknowledged_at')) {
    db.exec('ALTER TABLE move_batches ADD COLUMN acknowledged_at TEXT');
  }
  // Phase 4: held downloads and manual downloads.
  migrateDownloads(db);
  // Phase 5: the problems check.
  migrateProblems(db);
  // Setup wizard: the encrypted settings store.
  migrateStore(db);
  return db;
}
