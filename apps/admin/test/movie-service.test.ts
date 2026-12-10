import { describe, expect, it, vi } from 'vitest';
import { ClientError, type MovieFacts, type QueueItem } from '@brigarr/clients';
import { WRITES_OFF } from '@brigarr/contracts';
import { ConflictError } from '../src/server/apply-service';
import type { AdminSession } from '../src/server/auth-types';
import { BadRequestError, NotFoundError } from '../src/server/classification-service';
import { openDb } from '../src/server/db';
import { createDownloadsDb } from '../src/server/downloads-db';
import { createMovieService } from '../src/server/movie-service';
import { ALL_WRITES_OFF, ALL_WRITES_ON, type WritesOn } from '../src/server/writes';

const NOW = new Date('2026-12-10T08:00:00Z');
const JAMES: AdminSession = { sub: 'u1', name: 'James', groups: ['brigarr-admins'], expiresAt: Number.MAX_SAFE_INTEGER };

const LO: MovieFacts = {
  id: 5, title: 'Lo', year: 2019, status: 'released', studio: 'A24', runtimeMin: 101, certification: 'PG-13', overview: 'o',
  path: '/data3/Movies/Lo (2019)', qualityProfileId: 4, monitored: true, sizeBytes: 2e9, isAvailable: true, posterRemoteUrl: null,
  file: { id: 77, relativePath: 'Lo.mkv', path: '/m/Lo.mkv', sizeBytes: 2e9, quality: 'WEBDL-1080p', resolution: '1920x1080', videoCodec: 'x265', audio: ['English'], subtitles: [], releaseGroup: 'G' },
};
const queueItem = (over: Partial<QueueItem>): QueueItem => ({
  id: 1, downloadId: 'DL1', title: 't', titleId: 5, episodeIds: [], state: 'downloading', status: 'ok', messages: [], outputPath: null, ...over,
});

function setup(o: { writes?: WritesOn; movie?: MovieFacts | null; queue?: QueueItem[]; throws?: boolean; writeFails?: boolean } = {}) {
  const db = openDb(':memory:');
  db.prepare('INSERT INTO library_items (key, source, json) VALUES (?, ?, ?)').run('radarr:5', 'radarr', JSON.stringify({ title: 'Lo', posterUrl: '/api/poster/radarr:5' }));
  db.prepare('INSERT INTO classifications (key, stable_id, json, facts_json) VALUES (?, ?, ?, ?)').run('radarr:5', 'tmdb:1', JSON.stringify({ section: 'movies' }), '{}');
  const fail = async () => { if (o.writeFails) throw new ClientError('radarr', 'HTTP 500', 500); };
  const radarr = {
    movie: vi.fn(async () => {
      if (o.throws) throw new ClientError('radarr', 'HTTP 500', 500);
      return o.movie === undefined ? LO : o.movie;
    }),
    movieHistory: vi.fn(async () => [{ at: NOW.toISOString(), kind: 'grabbed' as const, sourceTitle: 'x', quality: null, message: null }]),
    commandState: vi.fn(async (id: number) => ({ id, state: 'running' as const, message: null })),
    setMovieMonitored: vi.fn(async () => { await fail(); }),
    startMovieCommand: vi.fn(async (_b: unknown) => { await fail(); return 88; }),
    queue: vi.fn(async () => o.queue ?? []),
    qualityProfiles: vi.fn(async () => [{ id: 4, name: 'HD-1080p' }] as never),
  };
  const movies = createMovieService({ radarr, db, writesOn: () => o.writes ?? ALL_WRITES_ON, now: () => NOW });
  const log = () => db.prepare('SELECT action, target, after_json FROM change_log ORDER BY id').all() as { action: string; target: string; after_json: string }[];
  return { db, radarr, movies, log };
}

describe('movie service', () => {
  it('builds the page from Radarr, the library row and the classification', async () => {
    const d = await setup().movies.get(5);
    expect(d).toMatchObject({
      id: 5, title: 'Lo', qualityProfile: 'HD-1080p', posterUrl: '/api/poster/radarr:5', section: 'Movies', file: { id: 77 }, download: null, writes: true,
    });
  });

  it('a queued download shows its percent; a held copy wins', async () => {
    const q = [queueItem({ sizeBytes: 100, leftBytes: 40, etaSec: 30 })];
    expect((await setup({ queue: q }).movies.get(5)).download).toEqual({ kind: 'downloading', percent: 60, etaSec: 30 });
    const s = setup({ queue: q });
    createDownloadsDb(s.db).insertHeld({
      nzoId: 'n1', name: 'x', category: 'manual', app: 'radarr', downloadId: 'dl1', queueId: null, title: null, reason: 'bad', status: 'waiting',
      path: '/h', files: [], heldAt: NOW.toISOString(), approvedAt: null, wouldAutoDelete: false,
    });
    expect((await s.movies.get(5)).download).toMatchObject({ kind: 'held' });
  });

  it('a movie Radarr no longer has is NotFound; Radarr down is a plain conflict', async () => {
    await expect(setup({ movie: null }).movies.get(5)).rejects.toBeInstanceOf(NotFoundError);
    const err = await setup({ throws: true }).movies.get(5).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as Error).message).toBe("Can't reach Radarr. Try again.");
  });

  it('monitor, search and refresh write to Radarr and log each', async () => {
    const s = setup();
    await s.movies.monitor(5, { monitored: false }, JAMES);
    expect(s.radarr.setMovieMonitored).toHaveBeenCalledWith(5, false);
    expect(await s.movies.search(5, JAMES)).toBe(88);
    expect(s.radarr.startMovieCommand).toHaveBeenCalledWith({ name: 'MoviesSearch', movieIds: [5] });
    expect(await s.movies.refresh(5, JAMES)).toBe(88);
    expect(s.radarr.startMovieCommand).toHaveBeenLastCalledWith({ name: 'RefreshMovie', movieIds: [5] });
    expect(s.log().map((l) => [l.action, l.target])).toEqual([['movie.monitor', 'radarr:5'], ['movie.search', 'radarr:5'], ['movie.refresh', 'radarr:5']]);
    expect(JSON.parse(s.log()[1]!.after_json)).toEqual({ commandId: 88 });
  });

  it('writes off refuses before Radarr; a failed write is logged and answered plainly', async () => {
    const off = setup({ writes: ALL_WRITES_OFF });
    await expect(off.movies.search(5, JAMES)).rejects.toThrow(WRITES_OFF);
    await expect(off.movies.monitor(5, { monitored: true }, JAMES)).rejects.toBeInstanceOf(BadRequestError);
    expect(off.radarr.startMovieCommand).not.toHaveBeenCalled();
    expect(off.log()).toEqual([]);
    const bad = setup({ writeFails: true });
    await expect(bad.movies.refresh(5, JAMES)).rejects.toThrow('Radarr did not take it. Try again.');
    expect(JSON.parse(bad.log()[0]!.after_json)).toMatchObject({ failed: expect.any(String) });
  });

  it('history and command state pass through', async () => {
    const s = setup();
    expect(await s.movies.history(5)).toHaveLength(1);
    expect(await s.movies.command(5, 88)).toEqual({ id: 88, state: 'running', message: null });
  });
});
