import BetterSqlite3 from 'better-sqlite3';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openDb } from '../src/server/db';

describe('openDb', () => {
  it('upgrades a phase 1 database that has no skipped column', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'brigarr-db-')), 'admin.db');
    const old = new BetterSqlite3(file);
    old.exec("CREATE TABLE source_status (app TEXT PRIMARY KEY, ok INTEGER NOT NULL, message TEXT, refreshed_at TEXT); INSERT INTO source_status VALUES ('sonarr', 1, NULL, 'x');");
    old.close();
    const db = openDb(file);
    expect(db.prepare('SELECT skipped FROM source_status WHERE app = ?').get('sonarr')).toEqual({ skipped: 0 });
  });

  it('adds acknowledged_at to a move_batches table made before it existed', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'brigarr-db-')), 'admin.db');
    const old = new BetterSqlite3(file);
    old.exec("CREATE TABLE move_batches (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT NOT NULL, finished_at TEXT, status TEXT NOT NULL, json TEXT NOT NULL); INSERT INTO move_batches (created_at, status, json) VALUES ('x', 'failed', '{}');");
    old.close();
    const db = openDb(file);
    expect(db.prepare('SELECT acknowledged_at FROM move_batches').get()).toEqual({ acknowledged_at: null });
    db.close();
    expect(() => openDb(file).close()).not.toThrow();
  });
});
