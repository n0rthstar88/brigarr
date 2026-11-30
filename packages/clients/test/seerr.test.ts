import { describe, expect, it, vi } from 'vitest';
import { SeerrWriter } from '../src/seerr';

const SONARR = [
  { id: 0, name: 'Sonarr', is4k: false, activeDirectory: '/data3/Media-Server/Shows/Shows', activeAnimeDirectory: '/data3/Media-Server/Anime', apiKey: 'sonarr-secret', hostname: '192.0.2.55', port: 8989, tags: [1] },
];

function fake() {
  const calls: { method: string; url: string; body: unknown; key: string | undefined }[] = [];
  const f = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ method: init.method ?? 'GET', url, body: init.body ? JSON.parse(String(init.body)) : undefined, key: (init.headers as Record<string, string>)['X-Api-Key'] });
    if ((init.method ?? 'GET') === 'GET') return new Response(JSON.stringify(SONARR));
    // Like the real Seerr: its OpenAPI check refuses `id` (read-only) in a request body.
    if ('id' in (JSON.parse(String(init.body)) as object)) return new Response('{"message":"request/body/id is read-only"}', { status: 400 });
    return new Response(String(init.body));
  });
  return { f, calls };
}

const opts = (f: unknown, allowed = ['192.0.2.55:5055']) => ({ baseUrl: 'http://192.0.2.55:5055', apiKey: 'seerr-key', allowedHosts: new Set(allowed), fetchImpl: f as typeof fetch });

describe('SeerrWriter (phase 8b)', () => {
  it('servers() reads the app settings with the key header', async () => {
    const { f, calls } = fake();
    const s = await new SeerrWriter(opts(f)).servers('sonarr');
    expect(s).toEqual([{ id: 0, name: 'Sonarr', is4k: false, activeDirectory: '/data3/Media-Server/Shows/Shows', activeAnimeDirectory: '/data3/Media-Server/Anime' }]);
    expect(calls[0]).toMatchObject({ method: 'GET', url: 'http://192.0.2.55:5055/api/v1/settings/sonarr', key: 'seerr-key' });
  });

  it('setFolders reads, then PUTs the same object (minus the read-only id) with only the folder fields changed', async () => {
    const { f, calls } = fake();
    await new SeerrWriter(opts(f)).setFolders('sonarr', 0, { activeDirectory: '/data3/Media-Server/Shows/Shows', activeAnimeDirectory: '/data3/Media-Server/Anime Shows' });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['GET http://192.0.2.55:5055/api/v1/settings/sonarr', 'PUT http://192.0.2.55:5055/api/v1/settings/sonarr/0']);
    const { id: _id, ...rest } = SONARR[0]!;
    expect(calls[1]!.body).toEqual({ ...rest, activeAnimeDirectory: '/data3/Media-Server/Anime Shows' });
  });

  it('refuses when 192.0.2.55:5055 is not allowed, before the PUT', async () => {
    const { f, calls } = fake();
    await expect(new SeerrWriter(opts(f, ['192.0.2.55:8989'])).setFolders('sonarr', 0, { activeDirectory: '/x' })).rejects.toThrow('seerr: writes not allowed to this host');
    expect(calls.filter((c) => c.method === 'PUT')).toEqual([]);
  });

  it('an unknown server id is an error, nothing sent', async () => {
    const { f, calls } = fake();
    await expect(new SeerrWriter(opts(f)).setFolders('sonarr', 9, { activeDirectory: '/x' })).rejects.toThrow('seerr: server 9 not found');
    expect(calls.filter((c) => c.method === 'PUT')).toEqual([]);
  });
});

describe('SeerrWriter reading requests (phase 9)', () => {
  const reqObj = (id: number) => ({
    id, type: id % 2 ? 'movie' : 'tv', status: 5, createdAt: '2026-10-01T10:00:00.000Z', is4k: false, seasons: id % 2 ? [] : [{ seasonNumber: 1, status: 5 }],
    media: { tmdbId: 1000 + id, tvdbId: id % 2 ? null : 2000 + id, status: 5, externalServiceId: 30 + id, serviceUrl: 'x' },
    requestedBy: { jellyfinUserId: 'a'.repeat(32), displayName: 'Emily', email: 'e@x' },
  });
  it('requests() pages until fewer than 100 come back', async () => {
    const urls: string[] = [];
    const f = vi.fn(async (url: string) => {
      urls.push(url);
      const skip = Number(new URL(url).searchParams.get('skip'));
      const n = skip === 0 ? 100 : 3;
      return new Response(JSON.stringify({ pageInfo: { results: 103 }, results: Array.from({ length: n }, (_, i) => reqObj(skip + i + 1)) }));
    });
    const all = await new SeerrWriter(opts(f)).requests();
    expect(all).toHaveLength(103);
    expect(urls.map((u) => new URL(u).searchParams.get('skip'))).toEqual(['0', '100']);
    expect(new URL(urls[0]!).searchParams.get('filter')).toBe('all');
    expect(all[1]).toEqual({
      id: 2, type: 'tv', status: 5, createdAt: '2026-10-01T10:00:00.000Z', seasons: [1],
      media: { tmdbId: 1002, tvdbId: 2002, status: 5, externalServiceId: 32 }, requestedBy: { jellyfinUserId: 'a'.repeat(32), displayName: 'Emily' },
    });
  });

  it('titleOf reads title and year from releaseDate/firstAirDate', async () => {
    const f = vi.fn(async (url: string) => new Response(JSON.stringify(url.includes('/movie/') ? { title: 'Plan 9', releaseDate: '1957-07-22' } : { name: 'Lost', firstAirDate: '2004-09-22' })));
    const s = new SeerrWriter(opts(f));
    expect(await s.titleOf('movie', 10)).toEqual({ title: 'Plan 9', year: 1957 });
    expect(await s.titleOf('tv', 11)).toEqual({ title: 'Lost', year: 2004 });
    const missing = new SeerrWriter(opts(vi.fn(async () => new Response('{}', { status: 404 }))));
    expect(await missing.titleOf('movie', 12)).toBeNull();
  });
});
