import { describe, expect, it, vi } from 'vitest';
import { TmdbBrowse } from '../src/tmdb-browse';

function setup(handler: (u: URL) => unknown) {
  const urls: URL[] = [];
  const fetchImpl = vi.fn(async (url: string | URL | Request) => {
    const u = new URL(String(url));
    urls.push(u);
    const out = handler(u);
    return out instanceof Response ? out : Response.json(out);
  }) as unknown as typeof fetch;
  return { tmdb: new TmdbBrowse({ token: 'tmdb-token', fetchImpl }), urls };
}

describe('TmdbBrowse', () => {
  it('search drops people and keeps adult flag', async () => {
    const { tmdb } = setup(() => ({ results: [
      { media_type: 'movie', id: 1, title: 'Lo', release_date: '2009-01-01', poster_path: '/abcdefghij.jpg', adult: false },
      { media_type: 'tv', id: 2, name: 'Bluey', first_air_date: '2018-10-01', poster_path: null, adult: false },
      { media_type: 'person', id: 3, name: 'Someone' },
      { media_type: 'movie', id: 4, title: 'X', adult: true },
    ], total_pages: 1 }));
    expect(await tmdb.search('lo')).toEqual([
      { kind: 'movie', tmdbId: 1, title: 'Lo', year: 2009, posterPath: '/abcdefghij.jpg', adult: false },
      { kind: 'show', tmdbId: 2, title: 'Bluey', year: 2018, posterPath: null, adult: false },
      { kind: 'movie', tmdbId: 4, title: 'X', year: null, posterPath: null, adult: true },
    ]);
  });

  it('every request has include_adult=false and the bearer token, never in the URL', async () => {
    const { tmdb, urls } = setup(() => ({ results: [], total_pages: 1 }));
    await tmdb.trending();
    await tmdb.popular('show');
    await tmdb.discover('movie', { genres: [16], originalLanguage: 'ja' }, 2);
    for (const u of urls) {
      expect(u.searchParams.get('include_adult')).toBe('false');
      expect(u.toString()).not.toContain('tmdb-token');
    }
    expect(urls[2]!.searchParams.get('with_genres')).toBe('16');
    expect(urls[2]!.searchParams.get('with_original_language')).toBe('ja');
    expect(urls[2]!.searchParams.get('page')).toBe('2');
  });

  it('rating reads US certification and TV rating', async () => {
    const { tmdb } = setup((u) => (u.pathname.includes('/movie/')
      ? { results: [{ iso_3166_1: 'US', release_dates: [{ certification: 'PG-13', type: 3 }] }] }
      : { results: [{ iso_3166_1: 'US', rating: 'TV-Y7' }] }));
    expect(await tmdb.rating('movie', 671)).toBe('PG-13');
    expect(await tmdb.rating('show', 82728)).toBe('TV-Y7');
  });

  it('image refuses other sizes and names', async () => {
    const { tmdb, urls } = setup(() => new Response(new Uint8Array([1, 2]), { headers: { 'content-type': 'image/jpeg' } }));
    await expect(tmdb.image('original', '/abcdefghij.jpg')).rejects.toThrow();
    await expect(tmdb.image('w342', '/../etc/passwd')).rejects.toThrow();
    await expect(tmdb.image('w342', 'abcdefghij.jpg')).rejects.toThrow();
    expect(urls).toHaveLength(0);
    const img = await tmdb.image('w342', '/abcdefghij.jpg');
    expect(img.contentType).toBe('image/jpeg');
    expect(urls[0]!.toString()).toBe('https://image.tmdb.org/t/p/w342/abcdefghij.jpg');
  });

  it('findByTvdb maps a TVDB id to the TMDB show id', async () => {
    const { tmdb, urls } = setup(() => ({ tv_results: [{ id: 82728 }] }));
    expect(await tmdb.findByTvdb(353546)).toBe(82728);
    expect(urls[0]!.pathname).toBe('/3/find/353546');
    expect(urls[0]!.searchParams.get('external_source')).toBe('tvdb_id');
    expect(await setup(() => ({ tv_results: [] })).tmdb.findByTvdb(1)).toBeNull();
  });

  it('details maps credits, similar, trailer and rating', async () => {
    const { tmdb } = setup(() => ({
      id: 671, title: 'HP', release_date: '2001-11-16', poster_path: '/pppppppppp.jpg', backdrop_path: '/bbbbbbbbbb.jpg', overview: 'o', runtime: 152,
      genres: [{ name: 'Fantasy' }], adult: false,
      credits: { cast: [{ id: 10, name: 'D', character: 'H', profile_path: '/cccccccccc.jpg' }] },
      recommendations: { results: [{ media_type: 'movie', id: 672, title: 'HP2', release_date: '2002-01-01', poster_path: null, adult: false }] },
      videos: { results: [{ site: 'YouTube', type: 'Teaser', key: 'tease' }, { site: 'YouTube', type: 'Trailer', key: 'dQw4w9WgXcQ' }] },
      release_dates: { results: [{ iso_3166_1: 'US', release_dates: [{ certification: 'PG', type: 3 }] }] },
    }));
    const d = await tmdb.details('movie', 671);
    expect(d).toMatchObject({ kind: 'movie', tmdbId: 671, title: 'HP', year: 2001, runtimeMin: 152, seasons: null, genres: ['Fantasy'], rating: 'PG', trailerKey: 'dQw4w9WgXcQ', backdropPath: '/bbbbbbbbbb.jpg' });
    expect(d.cast).toEqual([{ personId: 10, name: 'D', character: 'H', profilePath: '/cccccccccc.jpg' }]);
    expect(d.similar.map((s) => s.tmdbId)).toEqual([672]);
  });
});
