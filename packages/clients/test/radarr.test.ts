import { describe, expect, it, vi } from 'vitest';
import { LibraryItem } from '@brigarr/contracts';
import { RadarrClient } from '../src/radarr';
import movies from './fixtures/radarr-movies.json';

const KEY = 'radarr-test-key';

function client(body: unknown = movies) {
  const fetchImpl = vi.fn(async () => Response.json(body));
  return { fetchImpl, radarr: new RadarrClient({ baseUrl: 'http://radarr.test:7878', apiKey: KEY, fetchImpl }) };
}

describe('RadarrClient.getMovies', () => {
  it('maps every movie to a valid LibraryItem', async () => {
    const items = (await client().radarr.getMovies()).items;
    expect(items).toHaveLength(4);
    for (const item of items) expect(() => LibraryItem.parse(item)).not.toThrow();
  });

  it('maps sections and drives from the root folder', async () => {
    const items = (await client().radarr.getMovies()).items;
    const by = (id: number) => items.find((i) => i.sourceId === id);
    expect(by(1)).toMatchObject({ key: 'radarr:1', kind: 'movie', section: 'anime', drive: 'data', certification: 'PG', tvdbId: null });
    expect(by(2)).toMatchObject({ section: 'kids-movies', drive: 'data3', rootFolder: '/data3/Media-Server/Kids/Movies' });
    expect(by(3)).toMatchObject({ section: 'movies', posterUrl: '/api/poster/radarr:3' });
  });

  it('handles an announced movie with no file, rating or poster', async () => {
    const items = (await client().radarr.getMovies()).items;
    expect(items.find((i) => i.sourceId === 4)).toMatchObject({
      hasFiles: false, certification: null, posterUrl: null, tmdbId: null, sizeOnDisk: 0, sortTitle: 'future movie',
    });
  });

  it('makes one GET to /api/v3/movie with the key in a header', async () => {
    const { radarr, fetchImpl } = client();
    await radarr.getMovies();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://radarr.test:7878/api/v3/movie');
    expect((init.headers as Record<string, string>)['X-Api-Key']).toBe(KEY);
  });

  it("reads posters from Radarr's own cache", async () => {
    const fetchImpl = vi.fn(async () => new Response(new Uint8Array([9]), { headers: { 'content-type': 'image/jpeg' } }));
    const radarr = new RadarrClient({ baseUrl: 'http://radarr.test:7878', apiKey: KEY, fetchImpl });
    await radarr.getPoster(3);
    expect((fetchImpl.mock.calls[0] as unknown as [string])[0]).toBe('http://radarr.test:7878/api/v3/mediacover/3/poster-500.jpg');
  });

  it('reads keywords, runtime and the file audio languages', async () => {
    const items = (await client().radarr.getMovies()).items;
    const by = (id: number) => items.find((i) => i.sourceId === id)!;
    expect(by(1)).toMatchObject({ keywords: ['anime', 'witch', 'bathhouse'], runtime: 125, audioLanguages: ['Japanese', 'English'] });
    expect(by(1)).toMatchObject({ seriesType: null, network: null, episodeCount: null });
    expect(by(2).audioLanguages).toEqual(['English']);
    expect(by(3).audioLanguages).toBeNull();
    expect(by(4)).toMatchObject({ keywords: [], runtime: null, audioLanguages: null });
  });

  it('skips a bad record and keeps the rest', async () => {
    const res = await client([...movies, { id: 99, title: null, path: '/data/x' }, { id: 0, title: 'No id', path: '/data/y' }]).radarr.getMovies();
    expect(res.items).toHaveLength(4);
    expect(res.skipped).toBe(2);
  });

  it('refuses a response that is not a list', async () => {
    await expect(client({ oops: true }).radarr.getMovies()).rejects.toThrow('radarr: invalid JSON');
  });

  it('drops genre and keyword values that are not text', async () => {
    const res = await client([{ ...movies[0], genres: ['Animation', null, 7, ' '], keywords: ['anime', null] }]).radarr.getMovies();
    expect(res.items[0]).toMatchObject({ genres: ['Animation'], keywords: ['anime'] });
  });
});
