import type { HeldJob, ImportTarget } from '@brigarr/contracts';
import type { Database } from './db';

/** A download James added through Brigarr (SABnzbd category `manual`), with the title he said it is, if any. */
export interface ManualDownload {
  nzoId: string;
  name: string;
  intended: ImportTarget | null;
  addedAt: string;
}

export function migrateDownloads(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS held_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nzo_id TEXT NOT NULL UNIQUE,
      json TEXT NOT NULL,
      status TEXT NOT NULL,
      held_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS held_jobs_status ON held_jobs (status);
    CREATE TABLE IF NOT EXISTS manual_downloads (
      nzo_id TEXT PRIMARY KEY,
      json TEXT NOT NULL
    );
  `);
}

export interface DownloadsDb {
  getByNzo(nzoId: string): HeldJob | null;
  getHeld(id: number): HeldJob | null;
  insertHeld(job: Omit<HeldJob, 'id'>): HeldJob;
  updateHeld(job: HeldJob): void;
  listHeld(status?: HeldJob['status']): HeldJob[];
  getManual(nzoId: string): ManualDownload | null;
  putManual(m: ManualDownload): void;
}

type Row = { id: number; json: string };
const toJob = (r: Row): HeldJob => ({ ...(JSON.parse(r.json) as Omit<HeldJob, 'id'>), id: r.id });

/** Tables come from openDb (migrateDownloads). */
export function createDownloadsDb(db: Database): DownloadsDb {
  const byNzo = db.prepare('SELECT id, json FROM held_jobs WHERE nzo_id = ?');
  const byId = db.prepare('SELECT id, json FROM held_jobs WHERE id = ?');
  const insert = db.prepare('INSERT INTO held_jobs (nzo_id, json, status, held_at) VALUES (?, ?, ?, ?)');
  const update = db.prepare('UPDATE held_jobs SET json = ?, status = ? WHERE id = ?');
  const all = db.prepare('SELECT id, json FROM held_jobs ORDER BY id');
  const withStatus = db.prepare('SELECT id, json FROM held_jobs WHERE status = ? ORDER BY id');
  const manual = db.prepare('SELECT json FROM manual_downloads WHERE nzo_id = ?');
  const putManual = db.prepare('INSERT INTO manual_downloads (nzo_id, json) VALUES (?, ?) ON CONFLICT (nzo_id) DO UPDATE SET json = excluded.json');
  const body = (j: Omit<HeldJob, 'id'> | HeldJob): string => {
    const { id: _id, ...rest } = j as HeldJob;
    return JSON.stringify(rest);
  };
  return {
    getByNzo(nzoId) {
      const r = byNzo.get(nzoId) as Row | undefined;
      return r ? toJob(r) : null;
    },
    getHeld(id) {
      const r = byId.get(id) as Row | undefined;
      return r ? toJob(r) : null;
    },
    insertHeld(job) {
      const info = insert.run(job.nzoId, body(job), job.status, job.heldAt);
      return { ...job, id: Number(info.lastInsertRowid) };
    },
    updateHeld(job) {
      update.run(body(job), job.status, job.id);
    },
    listHeld(status) {
      const rows = (status === undefined ? all.all() : withStatus.all(status)) as Row[];
      return rows.map(toJob);
    },
    getManual(nzoId) {
      const r = manual.get(nzoId) as { json: string } | undefined;
      return r ? (JSON.parse(r.json) as ManualDownload) : null;
    },
    putManual(m) {
      putManual.run(m.nzoId, JSON.stringify(m));
    },
  };
}
