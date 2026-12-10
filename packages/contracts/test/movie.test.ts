import { describe, expect, it } from 'vitest';
import { GuestProgress, MovieDetails, MovieMonitorBody, ProgressQuery } from '../src/index';

describe('movie contracts', () => {
  it('MovieMonitorBody takes only monitored', () => {
    expect(MovieMonitorBody.parse({ monitored: false })).toEqual({ monitored: false });
    expect(MovieMonitorBody.safeParse({ monitored: 'yes' }).success).toBe(false);
    expect(MovieMonitorBody.safeParse({ monitored: true, extra: 1 }).success).toBe(false);
  });

  it('MovieDetails carries the file or null and Brigarr status', () => {
    const d = {
      id: 5, title: 'Lo', year: 2019, status: 'released', studio: null, runtimeMin: 100, certification: 'PG', overview: null,
      path: '/m/Lo', qualityProfile: 'HD-1080p', monitored: true, sizeBytes: 0, posterUrl: null, section: null,
      file: null, download: { kind: 'downloading', percent: 3, etaSec: null }, writes: true,
    };
    expect(MovieDetails.parse(d)).toEqual(d);
  });
});

describe('guest progress', () => {
  it('a show answer has seasons and episodes with plain states, nothing about files', () => {
    const p = {
      kind: 'show', seasons: [{ season: 1, aired: 2, onDisk: 1, total: 2, episodes: [
        { episode: 1, title: 'Pilot', airDate: '2001-01-01T00:00:00Z', state: 'ready', percent: null },
        { episode: 2, title: null, airDate: null, state: 'downloading', percent: 45 },
      ] }],
    };
    expect(GuestProgress.parse(p)).toEqual(p);
    expect(GuestProgress.safeParse({ ...p, path: '/x' }).success).toBe(false);
    const ep = { episode: 1, title: null, airDate: null, state: 'ready', percent: null, releaseGroup: 'X' };
    expect(GuestProgress.safeParse({ kind: 'show', seasons: [{ season: 1, aired: 1, onDisk: 1, total: 1, episodes: [ep] }] }).success).toBe(false);
  });

  it('a movie answer is one state', () => {
    expect(GuestProgress.parse({ kind: 'movie', state: 'checking', percent: null })).toEqual({ kind: 'movie', state: 'checking', percent: null });
    expect(GuestProgress.safeParse({ kind: 'movie', state: 'held', percent: null }).success).toBe(false);
  });

  it('ProgressQuery takes a kind and a TMDB id', () => {
    expect(ProgressQuery.parse({ kind: 'show', tmdbId: '1622' })).toEqual({ kind: 'show', tmdbId: 1622 });
    expect(ProgressQuery.safeParse({ kind: 'tv', tmdbId: '1' }).success).toBe(false);
    expect(ProgressQuery.safeParse({ kind: 'movie', tmdbId: '0' }).success).toBe(false);
  });
});
