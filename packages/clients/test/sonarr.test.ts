import { describe, expect, it, vi } from 'vitest';
import { LibraryItem } from '@brigarr/contracts';
import { SonarrClient } from '../src/sonarr';
import series from './fixtures/sonarr-series.json';
import episodeFiles from './fixtures/sonarr-episodefiles.json';

const KEY = 'sonarr-test-key';

function client(body: unknown = series) {
  const fetchImpl = vi.fn(async () => Response.json(body));
  return { fetchImpl, sonarr: new SonarrClient({ baseUrl: 'http://sonarr.test:8989/', apiKey: KEY, fetchImpl }) };
}

describe('SonarrClient.getSeries', () => {
  it('maps every series to a valid LibraryItem', async () => {
    const { sonarr } = client();
    const items = (await sonarr.getSeries()).items;
    expect(items).toHaveLength(4);
    for (const item of items) expect(() => LibraryItem.parse(item)).not.toThrow();
  });

  it("maps Bob's Burgers to Shows on data2 with its rating", async () => {
    const items = (await client().sonarr.getSeries()).items;
    expect(items.find((i) => i.sourceId === 12)).toMatchObject({
      key: 'sonarr:12',
      kind: 'show',
      drive: 'data2',
      section: 'shows',
      rootFolder: '/data2/Media-Server/Shows/Shows',
      certification: 'TV-14',
      hasFiles: true,
      posterUrl: '/api/poster/sonarr:12',
    });
  });

  it('maps the shared Anime folder and the original language', async () => {
    const items = (await client().sonarr.getSeries()).items;
    expect(items.find((i) => i.sourceId === 197)).toMatchObject({
      section: 'anime',
      drive: 'data3',
      originalLanguage: 'Japanese',
    });
  });

  it('turns missing or empty data into nulls', async () => {
    const items = (await client().sonarr.getSeries()).items;
    expect(items.find((i) => i.sourceId === 300)).toMatchObject({
      year: null,
      tmdbId: null,
      certification: null,
      originalLanguage: null,
      posterUrl: null,
      hasFiles: false,
      sortTitle: 'mystery show',
    });
  });

  it('makes exactly one GET with the key in a header, not the URL', async () => {
    const { sonarr, fetchImpl } = client();
    (await sonarr.getSeries()).items;
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://sonarr.test:8989/api/v3/series');
    expect(url).not.toContain(KEY);
    expect(init.method).toBe('GET');
    expect((init.headers as Record<string, string>)['X-Api-Key']).toBe(KEY);
  });
});

describe('SonarrClient.getPoster', () => {
  it("reads the poster from Sonarr's own cache", async () => {
    const fetchImpl = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/jpeg' } }));
    const sonarr = new SonarrClient({ baseUrl: 'http://sonarr.test:8989', apiKey: KEY, fetchImpl });
    const poster = await sonarr.getPoster(12);
    expect(poster.contentType).toBe('image/jpeg');
    expect(Array.from(poster.body)).toEqual([1, 2, 3]);
    expect((fetchImpl.mock.calls[0] as unknown as [string])[0]).toBe('http://sonarr.test:8989/api/v3/mediacover/12/poster-500.jpg');
  });

  it('reads series type, network, runtime and episode count', async () => {
    const items = (await client().sonarr.getSeries()).items;
    const gits = items.find((i) => i.sourceId === 197)!;
    expect(gits).toMatchObject({ seriesType: 'anime', network: 'Fuji TV', runtime: 24, episodeCount: 12, keywords: [], audioLanguages: null });
    expect(items.find((i) => i.sourceId === 300)).toMatchObject({ network: null, runtime: null, episodeCount: 8 });
  });

  it('drops an unknown series type', async () => {
    const res = await client([{ ...series[0], seriesType: 'something' }]).sonarr.getSeries();
    expect(res.items[0]!.seriesType).toBeNull();
  });

  it('skips a series with no path and keeps the rest', async () => {
    const { path: _p, ...noPath } = series[0]!;
    const res = await client([...series, { ...noPath, id: 77 }]).sonarr.getSeries();
    expect(res.items).toHaveLength(4);
    expect(res.skipped).toBe(1);
  });
});

describe('SonarrClient.getEpisodeFileLanguages', () => {
  it('returns each file\'s languages without Unknown, from one GET', async () => {
    const { sonarr, fetchImpl } = client(episodeFiles);
    expect(await sonarr.getEpisodeFileLanguages(197)).toEqual([['Japanese', 'English'], ['Japanese']]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://sonarr.test:8989/api/v3/episodefile?seriesId=197');
    expect(init.method).toBe('GET');
  });
});
