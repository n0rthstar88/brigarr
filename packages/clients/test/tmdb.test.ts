import { describe, expect, it, vi } from 'vitest';
import { TmdbClient } from '../src/tmdb';
import movie129 from './fixtures/tmdb-movie-129.json';
import tv1396 from './fixtures/tmdb-tv-1396.json';
import tv46260 from './fixtures/tmdb-tv-46260.json';

const TOKEN = 'test-token';

function client(respond: (url: string) => Response) {
  const fetchImpl = vi.fn(async (url: string | URL | Request) => respond(String(url)));
  return { fetchImpl, tmdb: new TmdbClient({ token: TOKEN, fetchImpl: fetchImpl as unknown as typeof fetch }) };
}

const byId = (url: string) => {
  if (url.includes('/movie/129')) return Response.json(movie129);
  if (url.includes('/tv/1396')) return Response.json(tv1396);
  if (url.includes('/tv/46260')) return Response.json(tv46260);
  return new Response('nope', { status: 404 });
};

describe('TmdbClient', () => {
  it('reads movie facts from one GET with the token in a header', async () => {
    const { tmdb, fetchImpl } = client(byId);
    const facts = await tmdb.getMovieFacts(129);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.themoviedb.org/3/movie/129?append_to_response=release_dates,keywords&language=en-US');
    expect(url).not.toContain(TOKEN);
    expect(init.method).toBe('GET');
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
    expect(facts.usCertification).toBe('PG');
    expect(facts.originCountries).toEqual(['JP']);
    expect(facts.keywords).toContainEqual({ id: 210024, name: 'anime' });
    expect(facts.genres).toEqual(['Animation', 'Family', 'Fantasy']);
  });

  it('reads show facts, with no US rating when only another country has one', async () => {
    const { tmdb, fetchImpl } = client(byId);
    const naruto = await tmdb.getShowFacts(46260);
    expect(String(fetchImpl.mock.calls[0]![0])).toBe('https://api.themoviedb.org/3/tv/46260?append_to_response=content_ratings,keywords&language=en-US');
    expect(naruto).toMatchObject({ usCertification: null, originCountries: ['JP'] });
    expect(naruto.keywords).toContainEqual({ id: 210024, name: 'anime' });
    expect((await tmdb.getShowFacts(1396)).usCertification).toBe('TV-MA');
  });

  it('falls back to production countries when origin_country is missing', async () => {
    const { origin_country: _o, ...noOrigin } = movie129;
    const { tmdb } = client(() => Response.json(noOrigin));
    expect((await tmdb.getMovieFacts(129)).originCountries).toEqual(['JP']);
  });

  it('reports 401 and 429 without the token', async () => {
    const denied = client(() => new Response(`bad token ${TOKEN}`, { status: 401 }));
    const e401 = (await denied.tmdb.getMovieFacts(129).then(() => null, (e: unknown) => e)) as Error & { status: number };
    expect(e401.message).toBe('tmdb: HTTP 401');
    const limited = client(() => new Response('slow down', { status: 429 }));
    const e429 = (await limited.tmdb.getShowFacts(1).then(() => null, (e: unknown) => e)) as Error & { status: number };
    expect(e429.status).toBe(429);
    expect(e429.message).not.toContain(TOKEN);
  });
});

describe('TmdbClient.tvdbFor (phase 6b)', () => {
  it('tvdbFor reads external_ids', async () => {
    const urls: string[] = [];
    const t = new TmdbClient({ token: 't', fetchImpl: (async (u: string) => { urls.push(String(u)); return Response.json({ tvdb_id: 353546 }); }) as unknown as typeof fetch });
    expect(await t.tvdbFor(82728)).toBe(353546);
    expect(urls[0]).toContain('/tv/82728/external_ids');
  });
});
