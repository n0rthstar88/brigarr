import type { QueueItem } from '@brigarr/clients';
import { TARGET_NAMES, type EpisodeStatus, type TargetSection } from '@brigarr/contracts';
import type { AdminSession } from './auth-types';
import type { Database } from './db';
import type { createDownloadsDb } from './downloads-db';

/** What the show page and the movie page share: the library row, queue status, held copies, change_log rows. */

/** The Library's poster url and Brigarr's section name for a title key (`sonarr:243`). */
export function libraryInfo(db: Database, key: string): { posterUrl: string | null; section: string | null } {
  const json = (table: string): Record<string, unknown> | null => {
    const row = db.prepare(`SELECT json FROM ${table} WHERE key = ?`).get(key) as { json: string } | undefined;
    try {
      return row ? (JSON.parse(row.json) as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };
  const item = json('library_items');
  const c = json('classifications');
  const section = typeof c?.section === 'string' && c.section in TARGET_NAMES ? TARGET_NAMES[c.section as TargetSection] : null;
  return { posterUrl: typeof item?.posterUrl === 'string' ? item.posterUrl : null, section };
}

const IMPORTING = new Set(['importPending', 'importing', 'importBlocked']);

/** A queue item as the page says it: importing, or downloading with its percent and time left. */
export function queueStatus(q: QueueItem): EpisodeStatus {
  if (IMPORTING.has(q.state)) return { kind: 'importing' };
  const size = q.sizeBytes ?? 0;
  const percent = size > 0 && q.leftBytes !== undefined ? Math.round(((size - q.leftBytes) / size) * 100) : null;
  return { kind: 'downloading', percent, etaSec: q.etaSec ?? null };
}

/**
 * Waiting held copies of one title: only when James's naming or the job's own queue item ties the job to it (no guess
 * from file names). `episodeIds` is empty for a movie.
 */
export function heldFor(downloads: ReturnType<typeof createDownloadsDb>, app: 'sonarr' | 'radarr', id: number, queue: QueueItem[]): { jobId: number; episodeIds: number[] }[] {
  const out: { jobId: number; episodeIds: number[] }[] = [];
  for (const job of downloads.listHeld('waiting')) {
    if (job.app !== app) continue;
    if (job.named?.app === app && job.named.titleId === id) {
      out.push({ jobId: job.id, episodeIds: Object.values(job.named.episodes).flat() });
    } else if (job.downloadId !== null) {
      const q = queue.find((x) => x.downloadId?.toLowerCase() === job.downloadId!.toLowerCase());
      if (q?.titleId === id) out.push({ jobId: job.id, episodeIds: q.episodeIds });
    }
  }
  return out;
}

/** One change_log row per page action (target `sonarr:243` / `radarr:5`). */
export function pageLog(db: Database, now: () => Date) {
  const insert = db.prepare(
    'INSERT INTO change_log (at, who_sub, who_name, action, target, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  return (who: AdminSession, action: string, target: string, after: unknown) =>
    insert.run(now().toISOString(), who.sub, who.name, action, target, null, JSON.stringify(after));
}
