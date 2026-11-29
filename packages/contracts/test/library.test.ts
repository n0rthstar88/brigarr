import { describe, expect, it } from 'vitest';
import { LibraryItem } from '../src/index';

const validMovie = {
  key: 'radarr:1',
  source: 'radarr',
  sourceId: 1,
  kind: 'movie',
  title: 'Spirited Away',
  sortTitle: 'spirited away',
  year: 2001,
  tmdbId: 129,
  tvdbId: null,
  path: '/data3/Media-Server/Anime/Spirited Away (2001)',
  rootFolder: '/data3/Media-Server/Anime',
  drive: 'data3',
  section: 'anime',
  certification: 'PG',
  genres: ['Animation', 'Family'],
  originalLanguage: 'Japanese',
  sizeOnDisk: 9_000_000_000,
  hasFiles: true,
  posterUrl: '/api/poster/radarr:1',
  keywords: ['anime'],
  seriesType: null,
  network: null,
  runtime: 125,
  episodeCount: null,
  audioLanguages: ['Japanese', 'English'],
} as const;

describe('LibraryItem', () => {
  it('accepts a valid movie', () => {
    expect(LibraryItem.parse(validMovie)).toEqual(validMovie);
  });

  it('rejects an unknown drive', () => {
    expect(LibraryItem.safeParse({ ...validMovie, drive: 'data1' }).success).toBe(false);
  });

  it('accepts missing year, ids, certification and poster', () => {
    const sparse = { ...validMovie, year: null, tmdbId: null, certification: null, posterUrl: null };
    expect(LibraryItem.safeParse(sparse).success).toBe(true);
  });

  it('rejects an unknown series type', () => {
    expect(LibraryItem.safeParse({ ...validMovie, seriesType: 'weird' }).success).toBe(false);
  });

  it('requires keywords', () => {
    const { keywords: _k, ...noKeywords } = validMovie;
    expect(LibraryItem.safeParse(noKeywords).success).toBe(false);
  });
});
