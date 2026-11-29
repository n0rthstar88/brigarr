import type { AlertKind } from '@brigarr/contracts';
import type { Database } from '../db';
import type { AlertSource } from '../discord';

/** Phase 7b: which alerts were already posted, for every source but the 6b requests one. */
export interface Posted {
  has(key: string): boolean;
  mark(key: string): void;
  /** First call for this source: true once, so its caller marks what is already there as old news. */
  firstRun(source: string): boolean;
}

export function createPosted(db: Database): Posted {
  db.exec('CREATE TABLE IF NOT EXISTS alert_posted (key TEXT PRIMARY KEY, at TEXT NOT NULL)');
  const mark = (key: string): void => { db.prepare('INSERT OR IGNORE INTO alert_posted (key, at) VALUES (?, ?)').run(key, new Date().toISOString()); };
  return {
    has: (key) => db.prepare('SELECT 1 FROM alert_posted WHERE key = ?').get(key) !== undefined,
    mark,
    firstRun(source) {
      const k = `started:${source}`;
      if (db.prepare('SELECT 1 FROM alert_posted WHERE key = ?').get(k)) return false;
      mark(k);
      return true;
    },
  };
}

/** Local date (YYYY-MM-DD) and hour in a time zone. */
export function localParts(d: Date, tz: string): { date: string; hour: number } {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
    .formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
}

/** Small JSON state per key (drive and app watches, the Review count). */
export function createState(db: Database) {
  db.exec('CREATE TABLE IF NOT EXISTS alert_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  return {
    get<T>(key: string): T | undefined {
      const r = db.prepare('SELECT value FROM alert_state WHERE key = ?').get(key) as { value: string } | undefined;
      return r ? (JSON.parse(r.value) as T) : undefined;
    },
    set(key: string, value: unknown): void {
      db.prepare('INSERT INTO alert_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
    },
  };
}

/** Alerts made by timers (drives, apps down): queued until the notifier posts them. */
export function createQueue(db: Database, kind: AlertKind): { push(key: string, content: string): void; source: AlertSource } {
  db.exec('CREATE TABLE IF NOT EXISTS alert_queue (key TEXT PRIMARY KEY, kind TEXT NOT NULL, content TEXT NOT NULL, at TEXT NOT NULL)');
  return {
    push(key, content) {
      db.prepare('INSERT OR IGNORE INTO alert_queue (key, kind, content, at) VALUES (?, ?, ?, ?)').run(key, kind, content, new Date().toISOString());
    },
    source: {
      kind,
      pending: () => (db.prepare('SELECT key, content FROM alert_queue WHERE kind = ? ORDER BY at, key').all(kind) as { key: string; content: string }[]).map((r) => ({ ...r, kind })),
      mark: (key) => { db.prepare('DELETE FROM alert_queue WHERE key = ?').run(key); },
    },
  };
}
