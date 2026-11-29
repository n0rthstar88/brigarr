import type { MoveBatch } from '@brigarr/contracts';
import { describe, expect, it } from 'vitest';
import { batchesSource } from '../src/server/alerts/batches';
import { openDb } from '../src/server/db';

const URL0 = 'https://192.0.2.217:8790';
type Db = ReturnType<typeof openDb>;

function addBatch(db: Db, id: number, status: MoveBatch['status'], o: { titles?: string[]; failed?: string } = {}) {
  const titles = o.titles ?? ['A', 'B'];
  const batch: MoveBatch = {
    id, createdAt: '2026-11-27T10:00:00.000Z', who: 'James', mode: 'backfill', keys: titles.map((_, i) => `radarr:${i}`), titles,
    status,
    steps: [
      { name: 'backup', status: 'ok', message: null, at: null },
      { name: 'move', status: o.failed ? 'failed' : 'ok', message: o.failed ?? null, at: null },
    ],
    backups: [], snapshotNote: 'n', watch: null, acknowledgedBy: null,
  } as MoveBatch;
  const row = db.prepare('SELECT 1 FROM move_batches WHERE id = ?').get(id);
  if (row) db.prepare('UPDATE move_batches SET status = ?, json = ? WHERE id = ?').run(status, JSON.stringify(batch), id);
  else db.prepare('INSERT INTO move_batches (id, created_at, status, json) VALUES (?, ?, ?, ?)').run(id, batch.createdAt, status, JSON.stringify(batch));
}

const drain = (src: ReturnType<typeof batchesSource>) => {
  const out = src.pending();
  for (const a of out) src.mark(a.key);
  return out;
};

describe('batch finished notice (phase 8b)', () => {
  it('a batch finished before the first run is old news', () => {
    const db = openDb(':memory:');
    addBatch(db, 1, 'done');
    const src = batchesSource(db, URL0);
    expect(drain(src)).toEqual([]);
    expect(drain(src)).toEqual([]);
  });

  it('posts once when a batch is done, with no buttons', () => {
    const db = openDb(':memory:');
    const src = batchesSource(db, URL0);
    expect(drain(src)).toEqual([]);
    addBatch(db, 2, 'running');
    expect(drain(src)).toEqual([]);
    addBatch(db, 2, 'done', { titles: ['A', 'B', 'C', 'D', 'E'] });
    const out = drain(src);
    expect(out).toEqual([{ key: 'batch:2', kind: 'batches', content: `✅ Batch 2 done: 5 titles moved, watch history checked. Start the next batch in Brigarr: ${URL0}/moves` }]);
    expect(drain(src)).toEqual([]);
  });

  it('a stopped or failed batch names why and says nothing more will move', () => {
    const db = openDb(':memory:');
    const src = batchesSource(db, URL0);
    drain(src);
    addBatch(db, 3, 'stopped', { failed: 'Watch history missing for 2 users.' });
    addBatch(db, 4, 'failed', { failed: 'The move failed.' });
    expect(drain(src).map((a) => a.content)).toEqual([
      `⚠️ Batch 3 stopped: Watch history missing for 2 users. Nothing more will move until you look: ${URL0}/moves`,
      `⚠️ Batch 4 stopped: The move failed. Nothing more will move until you look: ${URL0}/moves`,
    ]);
  });
});
