import type { QueueItem } from '@brigarr/clients';
import { describe, expect, it } from 'vitest';
import { createRequestTracker, currentState } from '../src/server/request-tracker';
import type { RequestRow } from '../src/server/request-service';
import { ALL_WRITES_ON, type WritesOn } from '../src/server/writes';
import { writesForKind } from '../src/server/stages';

const row = (o: Partial<RequestRow>): RequestRow => ({
  id: 1, guest_request_id: 'g', requester_id: 'u', requester_name: 'n', kind: 'movie', tmdb_id: 1, tvdb_id: null, title: 'Lo', year: 2009,
  seasons_json: null, state: 'searching', progress: null, eta_sec: null, reason: null, app_id: 5, created_at: '', updated_at: '', decided_by: null,
  searched_at: '2026-11-26T11:00:00.000Z', seq: 1, imported: 0, ...o,
});
const q = (o: Partial<QueueItem>): QueueItem => ({ id: 1, downloadId: 'D1', title: 'x', titleId: 5, episodeIds: [], state: 'downloading', status: 'ok', messages: [], outputPath: null, sizeBytes: 1000, leftBytes: 600, etaSec: 300, ...o });

function world(rows: RequestRow[], o: { queue?: QueueItem[]; files?: number; seasons?: { season: number; monitored: boolean; aired: number; onDisk: number }[]; released?: boolean; held?: string[]; writes?: WritesOn } = {}) {
  const updates: { id: number; f: Partial<RequestRow> }[] = [];
  const calls: string[] = [];
  const arr = {
    queue: async () => o.queue ?? [],
    files: async () => Array.from({ length: o.files ?? 0 }, (_, i) => ({ id: i, path: '/x', bytes: 1 })),
    seasonsOf: async () => o.seasons ?? [],
    released: async () => o.released ?? true,
    searchTitle: async (id: number, s?: number[]) => { calls.push(`search ${id} ${JSON.stringify(s ?? null)}`); },
  };
  const tracker = createRequestTracker({
    requests: { tracked: () => rows, update: (id, f) => { updates.push({ id, f }); return { ...rows.find((r) => r.id === id)!, ...f }; } },
    arr: { sonarr: arr, radarr: arr },
    heldDownloadIds: () => new Set(o.held ?? []),
    writesOn: () => o.writes ?? ALL_WRITES_ON,
    now: () => new Date('2026-11-26T12:00:00.000Z'),
  });
  return { tracker, updates, calls };
}

describe('request tracker', () => {
  it('queue item makes downloading with percent', async () => {
    const w = world([row({})], { queue: [q({})] });
    await w.tracker.trackOnce();
    expect(w.updates).toEqual([{ id: 1, f: { state: 'downloading', progress: 0.4, eta_sec: 300 } }]);
  });

  it('held copy makes finding; import pending makes checking', async () => {
    const a = world([row({})], { queue: [q({})], held: ['D1'] });
    await a.tracker.trackOnce();
    expect(a.updates[0]!.f.state).toBe('finding');
    const b = world([row({})], { queue: [q({ state: 'importPending' })] });
    await b.tracker.trackOnce();
    expect(b.updates[0]!.f.state).toBe('checking');
  });

  it('a failed download is searching again, not downloading', async () => {
    const w = world([row({ state: 'downloading', progress: 0.9 })], { queue: [q({ state: 'failedPending', leftBytes: 0 })] });
    await w.tracker.trackOnce();
    expect(w.updates[0]!.f).toMatchObject({ state: 'searching', progress: null });
  });

  it('overlapping rounds run once', async () => {
    let n = 0;
    const slow = createRequestTracker({
      requests: { tracked: () => { n++; return []; }, update: () => { throw new Error('x'); } },
      arr: { sonarr: {} as never, radarr: {} as never }, heldDownloadIds: () => new Set(), writesOn: () => ALL_WRITES_ON,
    });
    await Promise.all([slow.trackOnce(), slow.trackOnce()]);
    expect(n).toBe(1);
  });

  it('a movie file makes ready', async () => {
    const w = world([row({ state: 'downloading' })], { files: 1 });
    await w.tracker.trackOnce();
    expect(w.updates[0]!.f).toMatchObject({ state: 'ready', progress: null, eta_sec: null });
  });

  it('all requested aired episodes on disk makes ready, some makes partly', async () => {
    const seasons = [{ season: 1, monitored: true, aired: 10, onDisk: 10 }, { season: 2, monitored: true, aired: 8, onDisk: 3 }];
    const ready = world([row({ kind: 'show', seasons_json: '[1]' })], { seasons });
    await ready.tracker.trackOnce();
    expect(ready.updates[0]!.f.state).toBe('ready');
    const partly = world([row({ kind: 'show', seasons_json: '"all"' })], { seasons });
    await partly.tracker.trackOnce();
    expect(partly.updates[0]!.f.state).toBe('partly');
  });

  it('future release with nothing found waits for release', async () => {
    const movie = world([row({})], { released: false });
    await movie.tracker.trackOnce();
    expect(movie.updates[0]!.f.state).toBe('waiting-release');
    const show = world([row({ kind: 'show', seasons_json: '[3]' })], { seasons: [{ season: 3, monitored: true, aired: 0, onDisk: 0 }] });
    await show.tracker.trackOnce();
    expect(show.updates[0]!.f.state).toBe('waiting-release');
  });

  it('stage moves: the tracker (given its requests view) runs no search even with sonarr writes on (phase 8b)', async () => {
    const w = world([row({ state: 'searching', searched_at: '2026-11-26T05:00:00.000Z' })], { writes: writesForKind(ALL_WRITES_ON, 'moves', 'requests') });
    await w.tracker.trackOnce();
    expect(w.calls).toEqual([]);
    const at = world([row({ state: 'searching', searched_at: '2026-11-26T05:00:00.000Z' })], { writes: writesForKind(ALL_WRITES_ON, 'all', 'requests') });
    await at.tracker.trackOnce();
    expect(at.calls).toEqual(['search 5 null']);
  });

  it('nothing changes, nothing is written; a 6-hour-old search is run again', async () => {
    const same = world([row({ state: 'searching', searched_at: '2026-11-26T11:00:00.000Z' })]);
    await same.tracker.trackOnce();
    expect(same.updates).toEqual([]);
    expect(same.calls).toEqual([]);
    const old = world([row({ state: 'searching', searched_at: '2026-11-26T05:00:00.000Z' })]);
    await old.tracker.trackOnce();
    expect(old.calls).toEqual(['search 5 null']);
    expect(old.updates[0]!.f.searched_at).toBe('2026-11-26T12:00:00.000Z');
  });

  it('an app that does not answer leaves its requests as they are', async () => {
    const w = world([row({})]);
    (w.tracker as unknown as { _break?: () => void });
    const broken = createRequestTracker({
      requests: { tracked: () => [row({})], update: () => { throw new Error('should not update'); } },
      arr: { sonarr: { queue: async () => { throw new Error('down'); } } as never, radarr: { queue: async () => { throw new Error('down'); } } as never },
      heldDownloadIds: () => new Set(), writesOn: () => ALL_WRITES_ON, now: () => new Date(),
    });
    await expect(broken.trackOnce()).resolves.toBeUndefined();
  });
});

describe('currentState (phase 9: the import asks the same question)', () => {
  const radarr = (files: unknown[]) => ({ queue: async () => [], files: async () => files, seasonsOf: async () => [], released: async () => true, searchTitle: async () => undefined });
  const arr = (files: unknown[]) => ({ radarr: radarr(files), sonarr: radarr([]) }) as unknown as Parameters<typeof currentState>[3];
  it('currentState says ready for a movie with a file and searching without one', async () => {
    expect(await currentState(row({}), [], new Set(), arr([{ id: 1, path: '/m.mkv', bytes: 1 }]))).toMatchObject({ state: 'ready' });
    expect(await currentState(row({}), [], new Set(), arr([]))).toMatchObject({ state: 'searching' });
  });
});
