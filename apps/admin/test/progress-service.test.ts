import { describe, expect, it, vi } from 'vitest';
import type { EpisodeView, MovieDetails, ShowDetails } from '@brigarr/contracts';
import { GuestProgress } from '@brigarr/contracts';
import { ConflictError } from '../src/server/apply-service';
import { NotFoundError } from '../src/server/classification-service';
import { openDb } from '../src/server/db';
import { createProgressService } from '../src/server/progress-service';

const ep = (id: number, episode: number, over: Partial<EpisodeView> = {}): EpisodeView => ({
  id, season: 1, episode, title: `E${episode}`, airDate: '2001-01-01T00:00:00Z', aired: true, monitored: true, overview: 'secret plot', fileId: null, status: null, ...over,
});
const SHOW = {
  id: 243, title: 'Ginger', path: '/data2/x', seasons: [
    { season: 1, monitored: true, aired: 5, onDisk: 1, total: 6, sizeBytes: 1, episodes: [
      ep(1, 1, { fileId: 9 }), ep(2, 2, { status: { kind: 'downloading', percent: 45, etaSec: 9 } }), ep(3, 3, { status: { kind: 'held', heldJobId: 27 } }),
      ep(4, 4, { status: { kind: 'importing' } }), ep(5, 5), ep(6, 6, { aired: false, airDate: '2027-01-01T00:00:00Z' }),
    ] },
  ], files: [{ path: '/d/x.mkv', releaseGroup: 'AndreMor' }],
} as unknown as ShowDetails;
const movie = (over: Partial<MovieDetails>) => ({ id: 5, status: 'released', file: null, download: null, path: '/m', ...over }) as MovieDetails;

function setup(o: { show?: () => Promise<ShowDetails>; movie?: () => Promise<MovieDetails> } = {}) {
  const db = openDb(':memory:');
  const row = (key: string, source: string, tmdbId: number) => db.prepare('INSERT INTO library_items (key, source, json) VALUES (?, ?, ?)').run(key, source, JSON.stringify({ key, tmdbId }));
  row('sonarr:243', 'sonarr', 1622);
  row('radarr:5', 'radarr', 555);
  const shows = { get: vi.fn(o.show ?? (async () => SHOW)) };
  const movies = { get: vi.fn(o.movie ?? (async () => movie({ file: {} as never }))) };
  return { svc: createProgressService({ db, shows, movies }), shows, movies };
}

describe('guest progress', () => {
  it('a show: plain states per episode, nothing about files, plots or held reasons', async () => {
    const s = setup();
    const p = await s.svc.progress('show', 1622);
    expect(s.shows.get).toHaveBeenCalledWith(243);
    expect(p).toEqual({ kind: 'show', seasons: [{ season: 1, aired: 5, onDisk: 1, total: 6, episodes: [
      { episode: 1, title: 'E1', airDate: '2001-01-01T00:00:00Z', state: 'ready', percent: null },
      { episode: 2, title: 'E2', airDate: '2001-01-01T00:00:00Z', state: 'downloading', percent: 45 },
      { episode: 3, title: 'E3', airDate: '2001-01-01T00:00:00Z', state: 'checking', percent: null },
      { episode: 4, title: 'E4', airDate: '2001-01-01T00:00:00Z', state: 'checking', percent: null },
      { episode: 5, title: 'E5', airDate: '2001-01-01T00:00:00Z', state: 'missing', percent: null },
      { episode: 6, title: 'E6', airDate: '2027-01-01T00:00:00Z', state: 'not-aired', percent: null },
    ] }] });
    expect(GuestProgress.safeParse(p).success).toBe(true);
    expect(JSON.stringify(p)).not.toMatch(/data2|AndreMor|secret|heldJobId|fileId|overview/);
  });

  it('a movie: ready, downloading, checking, missing or not released', async () => {
    const cases: [Partial<MovieDetails>, unknown][] = [
      [{ file: {} as never }, { kind: 'movie', state: 'ready', percent: null }],
      [{ download: { kind: 'downloading', percent: 12, etaSec: 1 } }, { kind: 'movie', state: 'downloading', percent: 12 }],
      [{ download: { kind: 'held', heldJobId: 3 } }, { kind: 'movie', state: 'checking', percent: null }],
      [{}, { kind: 'movie', state: 'missing', percent: null }],
      [{ status: 'announced' }, { kind: 'movie', state: 'not-released', percent: null }],
    ];
    for (const [over, want] of cases) {
      expect(await setup({ movie: async () => movie(over) }).svc.progress('movie', 555)).toEqual(want);
    }
  });

  it('not in the library, or gone from the app: null without asking', async () => {
    const s = setup();
    expect(await s.svc.progress('movie', 1622)).toBeNull();
    expect(await s.svc.progress('show', 9)).toBeNull();
    expect(s.shows.get).not.toHaveBeenCalled();
    expect(s.movies.get).not.toHaveBeenCalled();
    expect(await setup({ movie: async () => { throw new NotFoundError('gone'); } }).svc.progress('movie', 555)).toBeNull();
  });

  it('the app down is an error the guest route turns into nothing', async () => {
    await expect(setup({ show: async () => { throw new ConflictError("Can't reach Sonarr. Try again."); } }).svc.progress('show', 1622)).rejects.toBeInstanceOf(ConflictError);
  });
});
