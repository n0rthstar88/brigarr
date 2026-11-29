import { MoveBatch } from '@brigarr/contracts';
import type { Database } from '../db';
import type { Alert, AlertSource } from '../discord';
import { createPosted } from './posted';

/** Phase 8b: one notice per finished move batch. No buttons: a move never starts from a tap. */
export function batchesSource(db: Database, adminUrl: string): AlertSource {
  const posted = createPosted(db);
  const finished = (): Alert[] => (db.prepare("SELECT json FROM move_batches WHERE status IN ('done', 'failed', 'stopped') ORDER BY id").all() as { json: string }[])
    .map((r) => MoveBatch.parse(JSON.parse(r.json)))
    .map((b) => {
      const n = b.titles.length;
      const content = b.status === 'done'
        ? `✅ Batch ${b.id} done: ${n} title${n === 1 ? '' : 's'} moved, watch history checked. Start the next batch in Brigarr: ${adminUrl}/moves`
        : `⚠️ Batch ${b.id} stopped: ${b.steps.find((s) => s.status === 'failed')?.message ?? 'it did not finish.'} Nothing more will move until you look: ${adminUrl}/moves`;
      return { key: `batch:${b.id}`, kind: 'batches' as const, content };
    });
  return {
    kind: 'batches',
    pending() {
      const all = finished();
      if (posted.firstRun('batches')) { for (const a of all) posted.mark(a.key); return []; }
      return all.filter((a) => !posted.has(a.key));
    },
    mark: posted.mark,
  };
}
