import { ClientError } from '@brigarr/clients';
import type { LibraryItem, TmdbFacts } from '@brigarr/contracts';
import { describe, expect, it } from 'vitest';
import { openDb } from '../src/server/db';
import { createFactsService } from '../src/server/facts-service';

const TOKEN = 'tmdb-secret-token';

function movie(id: number): LibraryItem {
  return {
    key: `radarr:${id}`, source: 'radarr', sourceId: id, kind: 'movie', title: `M${id}`, sortTitle: `m${id}`, year: 2000,
    tmdbId: id, tvdbId: null, path: `/data/m${id}`, rootFolder: null, drive: 'data', section: 'movies', certification: 'R',
    genres: [], originalLanguage: 'English', sizeOnDisk: 1, hasFiles: true, posterUrl: null, keywords: [], seriesType: null,
    network: null, runtime: null, episodeCount: null, audioLanguages: ['English'],
  };
}

function show(id: number, sizeOnDisk = 10): LibraryItem {
  return { ...movie(id), key: `sonarr:${id}`, source: 'sonarr', kind: 'show', tvdbId: id, sizeOnDisk, audioLanguages: null, episodeCount: 10 };
}

const facts = (n: number): TmdbFacts => ({ usCertification: 'R', originCountries: ['US'], keywords: [{ id: n, name: `k${n}` }], genres: [] });

function fakeTmdb(fail?: (n: number) => Error | null, delayMs = 0) {
  const calls: number[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const run = async (id: number) => {
    calls.push(id);
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      const err = fail?.(calls.length) ?? null;
      if (err) throw err;
      return facts(id);
    } finally {
      inFlight--;
    }
  };
  return { calls, max: () => maxInFlight, client: { getMovieFacts: run, getShowFacts: run } };
}

function fakeSonarr(files: string[][] = [['Japanese', 'English'], ['Japanese']]) {
  const calls: number[] = [];
  return { calls, client: { getEpisodeFileLanguages: async (id: number) => { calls.push(id); return files; } } };
}

function setup(opts: { tmdb?: ReturnType<typeof fakeTmdb> | null; sonarr?: ReturnType<typeof fakeSonarr>; clock?: { t: number } } = {}) {
  const clock = opts.clock ?? { t: Date.parse('2026-11-22T12:00:00Z') };
  const tmdb = opts.tmdb === undefined ? fakeTmdb() : opts.tmdb;
  const sonarr = opts.sonarr ?? fakeSonarr();
  const service = createFactsService({ db: openDb(':memory:'), tmdb: tmdb?.client ?? null, sonarr: sonarr.client, now: () => new Date(clock.t) });
  return { service, tmdb, sonarr, clock };
}

describe('facts service', () => {
  it('fetches each title from TMDB once and then uses the cache', async () => {
    const { service, tmdb } = setup();
    const items = [movie(1), movie(2)];
    const first = await service.gather(items);
    await service.gather(items);
    expect(tmdb!.calls).toEqual([1, 2]);
    expect(first.facts.get('radarr:1')?.tmdb).toEqual(facts(1));
    expect(first.tmdb).toEqual({ enabled: true, ok: true, message: null });
  });

  it('fetches again after 30 days', async () => {
    const { service, tmdb, clock } = setup();
    await service.gather([movie(1)]);
    clock.t += 31 * 86_400_000;
    await service.gather([movie(1)]);
    expect(tmdb!.calls).toEqual([1, 1]);
  });

  it('stops after TMDB refuses the token and still returns facts for every title (RF 3)', async () => {
    const tmdb = fakeTmdb(() => new ClientError('tmdb', 'HTTP 401', 401));
    const { service } = setup({ tmdb });
    const items = Array.from({ length: 10 }, (_, i) => movie(i + 1));
    const res = await service.gather(items);
    expect(tmdb.calls.length).toBeLessThanOrEqual(4);
    expect(res.tmdb).toEqual({ enabled: true, ok: false, message: 'TMDB refused the token' });
    expect(res.facts.size).toBe(10);
    expect(res.facts.get('radarr:7')).toEqual({ tmdb: null, audioLanguages: null });
  });

  it('uses a stale cached row when TMDB rate-limits', async () => {
    let limited = false;
    const tmdb = fakeTmdb(() => (limited ? new ClientError('tmdb', 'HTTP 429', 429) : null));
    const { service, clock } = setup({ tmdb });
    await service.gather([movie(1)]);
    clock.t += 31 * 86_400_000;
    limited = true;
    const res = await service.gather([movie(1)]);
    expect(res.tmdb.message).toBe('TMDB rate limit, trying again next refresh');
    expect(res.facts.get('radarr:1')?.tmdb).toEqual(facts(1));
  });

  it('says TMDB is unreachable when every fetch fails', async () => {
    const { service } = setup({ tmdb: fakeTmdb(() => new ClientError('tmdb', 'unreachable')) });
    const res = await service.gather([movie(1), movie(2)]);
    expect(res.tmdb).toEqual({ enabled: true, ok: false, message: 'TMDB unreachable' });
  });

  it('makes no TMDB calls when TMDB is off', async () => {
    const { service } = setup({ tmdb: null });
    const res = await service.gather([movie(1)]);
    expect(res.tmdb).toEqual({ enabled: false, ok: true, message: null });
    expect(res.facts.get('radarr:1')).toEqual({ tmdb: null, audioLanguages: null });
  });

  it('never puts the token in a status message', async () => {
    for (const err of [new ClientError('tmdb', 'HTTP 401', 401), new ClientError('tmdb', 'HTTP 429', 429), new Error(`boom ${TOKEN}`)]) {
      const { service } = setup({ tmdb: fakeTmdb(() => err) });
      const res = await service.gather([movie(1)]);
      expect(JSON.stringify(res.tmdb)).not.toContain(TOKEN);
    }
  });

  it('keeps the audio languages every episode file shares, cached by size', async () => {
    const sonarr = fakeSonarr();
    const { service } = setup({ tmdb: null, sonarr });
    const res = await service.gather([show(5)]);
    expect(res.facts.get('sonarr:5')?.audioLanguages).toEqual(['Japanese']);
    await service.gather([show(5)]);
    expect(sonarr.calls).toEqual([5]);
    await service.gather([show(5, 99)]);
    expect(sonarr.calls).toEqual([5, 5]);
  });

  it('asks nothing about shows with no files', async () => {
    const sonarr = fakeSonarr();
    const { service } = setup({ tmdb: null, sonarr });
    const res = await service.gather([{ ...show(6), hasFiles: false }]);
    expect(sonarr.calls).toEqual([]);
    expect(res.facts.get('sonarr:6')?.audioLanguages).toBeNull();
  });

  it('never runs more than 4 requests at once', async () => {
    const tmdb = fakeTmdb(undefined, 5);
    const { service } = setup({ tmdb });
    await service.gather(Array.from({ length: 10 }, (_, i) => movie(i + 1)));
    expect(tmdb.calls).toHaveLength(10);
    expect(tmdb.max()).toBeLessThanOrEqual(4);
    expect(tmdb.max()).toBeGreaterThan(1);
  });

  it('gives up quickly when TMDB is unreachable on a cold cache', async () => {
    const tmdb = fakeTmdb(() => new ClientError('tmdb', 'unreachable'));
    const { service } = setup({ tmdb });
    const res = await service.gather(Array.from({ length: 100 }, (_, i) => movie(i + 1)));
    expect(tmdb.calls.length).toBeLessThanOrEqual(12);
    expect(res.tmdb).toEqual({ enabled: true, ok: false, message: 'TMDB unreachable' });
    expect(res.facts.size).toBe(100);
  });

  it('remembers a title TMDB no longer has, without calling TMDB unreachable', async () => {
    const tmdb = fakeTmdb((n) => (n === 2 ? new ClientError('tmdb', 'HTTP 404', 404) : null));
    const { service } = setup({ tmdb });
    await service.gather([movie(1)]);
    const res = await service.gather([movie(1), movie(999)]);
    expect(res.tmdb).toEqual({ enabled: true, ok: true, message: null });
    expect(res.facts.get('radarr:999')?.tmdb).toBeNull();
    await service.gather([movie(1), movie(999)]);
    expect(tmdb.calls).toEqual([1, 999]);
  });
});
