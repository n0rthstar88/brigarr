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
