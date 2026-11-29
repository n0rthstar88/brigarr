import { describe, expect, it } from 'vitest';
import {
  audioTag, classify, ratingTag, stableId,
  type ClassifyFacts, type LibraryItem, type TargetSection, type TmdbFacts,
} from '../src/index';

function item(over: Partial<LibraryItem>): LibraryItem {
  const kind = over.kind ?? 'movie';
  return {
    key: kind === 'movie' ? 'radarr:1' : 'sonarr:1', source: kind === 'movie' ? 'radarr' : 'sonarr', sourceId: 1, kind,
    title: 'Title', sortTitle: 'title', year: 2000, tmdbId: 100, tvdbId: kind === 'show' ? 200 : null,
    path: '/data/Media-Server/x', rootFolder: '/data/Media-Server/Movies/Movies', drive: 'data', section: 'movies',
    certification: null, genres: [], originalLanguage: 'English', sizeOnDisk: 1, hasFiles: true, posterUrl: null,
    keywords: [], seriesType: kind === 'show' ? 'standard' : null, network: null, runtime: null,
    episodeCount: kind === 'show' ? 20 : null, audioLanguages: null,
    ...over,
  };
}

const none: ClassifyFacts = { tmdb: null, audioLanguages: null };
const tmdb = (over: Partial<TmdbFacts>): ClassifyFacts => ({
  tmdb: { usCertification: null, originCountries: [], keywords: [], genres: [], ...over },
  audioLanguages: null,
});

type Case = {
  name: string; item: Partial<LibraryItem>; facts?: ClassifyFacts; pin?: TargetSection;
  suggested: TargetSection; section: TargetSection | null; review: string[]; tags?: string[]; noTags?: string[]; rating?: string;
};

const show = (o: Partial<LibraryItem>) => ({ kind: 'show' as const, ...o });

const cases: Case[] = [
  { name: "Bob's Burgers (RF 1)", item: show({ certification: 'TV-14', genres: ['Animation', 'Comedy'] }),
    suggested: 'shows', section: 'shows', review: [], tags: ['show', 'tv-14'], noTags: ['kids', 'anime'] },
  { name: 'The Simpsons (rule B: PG without Family → Shows, no review)', item: show({ certification: 'TV-PG', genres: ['Animation', 'Comedy'] }),
    suggested: 'shows', section: 'shows', review: [], noTags: ['kids', 'needs-review'] },
  { name: 'The Simpsons with TMDB genres', item: show({ certification: 'TV-PG', genres: ['Animation', 'Comedy'] }),
    facts: tmdb({ genres: ['Family', 'Animation', 'Comedy'] }),
    suggested: 'shows', section: 'shows', review: [], noTags: ['kids'] },
  { name: 'PG film without Family (Star Wars)', item: { certification: 'PG', genres: ['Adventure', 'Action', 'Science Fiction'] },
    suggested: 'movies', section: 'movies', review: [], noTags: ['kids'] },
  { name: 'Bluey', item: show({ certification: 'TV-Y', genres: ['Animation', 'Children'] }),
    suggested: 'kids-shows', section: 'kids-shows', review: [], tags: ['kids'] },
  { name: 'Spirited Away', item: { certification: 'PG', genres: ['Animation', 'Family'], originalLanguage: 'Japanese' },
    suggested: 'kids-movies', section: 'kids-movies', review: [], tags: ['anime', 'kids'] },
  { name: 'Ghost in the Shell', item: { certification: 'R', genres: ['Animation'], originalLanguage: 'Japanese' },
    suggested: 'anime-movies', section: 'anime-movies', review: [], tags: ['anime'] },
  { name: 'Arcane', item: show({ certification: 'TV-14', genres: ['Animation'] }),
    suggested: 'shows', section: 'shows', review: [] },
  { name: 'Attack on Titan', item: show({ certification: 'TV-MA', genres: ['Animation', 'Anime'], originalLanguage: 'Japanese', seriesType: 'anime' }),
    suggested: 'anime-shows', section: 'anime-shows', review: [] },
  { name: 'Naruto', item: show({ certification: 'TV-PG', genres: ['Animation', 'Anime'], originalLanguage: 'Japanese', seriesType: 'anime' }),
    suggested: 'anime-shows', section: 'anime-shows', review: [], noTags: ['kids'] },
  { name: 'PG-13 family film (RF 1)', item: { certification: 'PG-13', genres: ['Family', 'Adventure'] },
    suggested: 'movies', section: 'movies', review: [], noTags: ['kids'] },
  { name: 'Unrated documentary', item: { certification: 'NR', genres: ['Documentary'] },
    suggested: 'movies', section: 'movies', review: [], rating: 'unrated' },
  { name: 'Unrated cartoon', item: { certification: null, genres: ['Animation'] },
    suggested: 'movies', section: null, review: ['unrated-kidish'] },
  { name: 'G horror', item: { certification: 'G', genres: ['Horror'] },
    suggested: 'movies', section: null, review: ['kids-rating-adult-genre'] },
  { name: 'Foreign show rating', item: show({ certification: 'PG', genres: ['Drama'] }),
    suggested: 'shows', section: 'shows', review: [], rating: 'unrated' },
  { name: 'TMDB fills rating', item: show({ certification: '16', genres: ['Drama'] }), facts: tmdb({ usCertification: 'TV-14' }),
    suggested: 'shows', section: 'shows', review: [], rating: 'tv-14' },
  { name: 'Avatar-like', item: show({ certification: 'TV-Y7', genres: ['Animation'], seriesType: 'anime' }),
    suggested: 'kids-shows', section: null, review: ['anime-conflict'] },
  { name: 'One-episode series', item: show({ certification: 'TV-MA', genres: ['Drama'], episodeCount: 1 }),
    suggested: 'shows', section: null, review: ['looks-like-movie'] },
  { name: 'Zero monitored episodes is unknown, not one', item: show({ certification: 'TV-MA', genres: ['Drama'], episodeCount: 0 }),
    suggested: 'shows', section: 'shows', review: [] },
  { name: 'No ids', item: { certification: 'R', tmdbId: null },
    suggested: 'movies', section: null, review: ['no-match'] },
  { name: 'Pinned', item: show({ certification: null, genres: ['Animation', 'Comedy'] }), pin: 'kids-shows',
    suggested: 'shows', section: 'kids-shows', review: ['unrated-kidish'], tags: ['pinned', 'kids'], noTags: ['needs-review'] },
  { name: 'Keyword trap', item: { certification: 'PG-13', genres: ['Animation'], keywords: ['anime inspired'] },
    suggested: 'movies', section: 'movies', review: [], noTags: ['anime'] },
  { name: 'Live action, Japanese', item: { certification: 'R', genres: ['Drama'], originalLanguage: 'Japanese' },
    suggested: 'movies', section: 'movies', review: [], noTags: ['anime'] },
];

describe('classify', () => {
  for (const c of cases) {
    it(c.name, () => {
      const r = classify(item(c.item), c.facts ?? none, c.pin ?? null);
      expect(r.suggested).toBe(c.suggested);
      expect(r.section).toBe(c.section);
      expect(r.review).toEqual(c.review);
      for (const t of c.tags ?? []) expect(r.tags).toContain(t);
      for (const t of c.noTags ?? []) expect(r.tags).not.toContain(t);
      if (c.rating) expect(r.rating).toBe(c.rating);
      expect(new Set(r.tags).size).toBe(r.tags.length);
      expect(r.why.length).toBeGreaterThan(0);
    });
  }

  it('counts the TMDB anime keyword id and origin country', () => {
    const r = classify(item({ certification: 'R', genres: ['Animation'] }), tmdb({ keywords: [{ id: 210024, name: 'anime' }] }), null);
    expect(r.suggested).toBe('anime-movies');
    const jp = classify(item({ certification: 'R', genres: ['Animation'] }), tmdb({ originCountries: ['JP'] }), null);
    expect(jp.suggested).toBe('anime-movies');
  });

  it('adds drive, kind and audio tags in order', () => {
    const r = classify(item({ certification: 'R', drive: 'data2', audioLanguages: ['Japanese', 'English'] }), none, null);
    expect(r.tags).toEqual(['movie', 'r', 'dual-audio', 'data2']);
    const showAudio = classify(item({ kind: 'show', certification: 'TV-MA', drive: null }), { tmdb: null, audioLanguages: ['English'] }, null);
    expect(showAudio.tags).toEqual(['show', 'tv-ma', 'en-dub']);
  });

  it('carries the stable id and current folder', () => {
    const r = classify(item({ section: 'anime', tmdbId: 129 }), none, null);
    expect(r).toMatchObject({ key: 'radarr:1', stableId: 'tmdb:movie:129', current: 'anime', pinned: null });
  });

  it('marks the pin as Anime when pinned to an anime section', () => {
    const r = classify(item({ certification: 'R' }), none, 'anime-movies');
    expect(r.tags).toContain('anime');
    expect(r.why).toContain('Pinned to Anime Movies');
  });
});

describe('ratingTag (RF 5)', () => {
  const table: Array<[string | null, 'movie' | 'show', string | null, string]> = [
    ['PG-13', 'movie', null, 'pg13'], ['pg-13', 'movie', null, 'pg13'], [' TV-PG ', 'show', null, 'tv-pg'],
    ['TV-Y7-FV', 'show', null, 'tv-y7'], ['NR', 'movie', null, 'unrated'], ['Not Rated', 'movie', null, 'unrated'],
    ['Unrated', 'movie', null, 'unrated'], ['', 'movie', null, 'unrated'], [null, 'movie', null, 'unrated'],
    ['16', 'show', 'TV-MA', 'tv-ma'], ['16', 'show', null, 'unrated'], ['PG', 'show', null, 'unrated'],
    ['NC-17', 'movie', null, 'nc17'], ['TV-G', 'movie', null, 'tv-g'], [null, 'movie', 'R', 'r'],
  ];
  for (const [cert, kind, us, want] of table) {
    it(`${JSON.stringify(cert)} (${kind}, TMDB ${us}) → ${want}`, () => expect(ratingTag(cert, kind, us)).toBe(want));
  }
});

describe('stableId', () => {
  it('prefers TMDB for movies and TVDB for shows', () => {
    expect(stableId(item({ tmdbId: 129 }))).toBe('tmdb:movie:129');
    expect(stableId(item({ kind: 'show', tvdbId: 71663, tmdbId: 456 }))).toBe('tvdb:71663');
    expect(stableId(item({ kind: 'show', tvdbId: null, tmdbId: 456 }))).toBe('tmdb:tv:456');
    expect(stableId(item({ kind: 'show', key: 'sonarr:9', tvdbId: null, tmdbId: null }))).toBe('sonarr:9');
  });
});

describe('audioTag', () => {
  it('names English-only and dual audio', () => {
    expect(audioTag(['English'])).toBe('en-dub');
    expect(audioTag(['Japanese', 'English'])).toBe('dual-audio');
    expect(audioTag(['Japanese'])).toBeNull();
    expect(audioTag(null)).toBeNull();
  });
});
