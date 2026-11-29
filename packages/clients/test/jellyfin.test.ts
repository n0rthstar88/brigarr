import { describe, expect, it, vi } from 'vitest';
import { JellyfinUserAudit } from '@brigarr/contracts';
import { JellyfinClient } from '../src/jellyfin';
import users from './fixtures/jellyfin-users.json';
import folders from './fixtures/jellyfin-virtualfolders.json';
import seriesList from './fixtures/jellyfin-series.json';
import itemsAlice from './fixtures/jellyfin-items-user1.json';
import itemsBob from './fixtures/jellyfin-items-user2.json';

const KEY = 'jf-test-key';

function client(status = 200) {
  const fetchImpl = vi.fn(async (url: string) => {
    if (status !== 200) return new Response('no', { status });
    return Response.json(url.endsWith('/Users') ? users : folders);
  });
  return { fetchImpl, jf: new JellyfinClient({ baseUrl: 'http://jellyfin.test:8096', apiKey: KEY, fetchImpl: fetchImpl as unknown as typeof fetch }) };
}

describe('JellyfinClient.auditUsers', () => {
  it('lists admins first, then by name', async () => {
    const audit = await client().jf.auditUsers();
    expect(audit.map((u) => u.name)).toEqual(['James', 'Robin', 'Guest1']);
    for (const u of audit) expect(() => JellyfinUserAudit.parse(u)).not.toThrow();
  });

  it('maps library ids to names and keeps unknown ids', async () => {
    const audit = await client().jf.auditUsers();
    expect(audit.find((u) => u.name === 'Guest1')).toEqual({
      id: 'u-guest1', name: 'Guest1', isAdmin: false, isDisabled: false, isHidden: true,
      allLibraries: false, libraries: ['Movies', 'unknown:dead'], maxParentalRating: null,
      lastActivity: '2026-11-20T18:00:00Z',
    });
    expect(audit.find((u) => u.name === 'Robin')).toMatchObject({ isAdmin: true, maxParentalRating: 14, lastActivity: null });
  });

  it('makes exactly two GETs with the MediaBrowser Authorization header (Jellyfin 12 dropped X-Emby-Token)', async () => {
    const { jf, fetchImpl } = client();
    await jf.auditUsers();
    const calls = fetchImpl.mock.calls as unknown as Array<[string, RequestInit]>;
    expect(calls.map((c) => c[0]).sort()).toEqual(['http://jellyfin.test:8096/Library/VirtualFolders', 'http://jellyfin.test:8096/Users']);
    for (const [, init] of calls) {
      expect(init.method).toBe('GET');
      const headers = init.headers as Record<string, string>;
      expect(headers.Authorization).toBe(`MediaBrowser Token="${KEY}"`);
      expect(headers['X-Emby-Token']).toBeUndefined();
    }
  });

  it('reports a non-admin key as HTTP 401', async () => {
    await expect(client(401).jf.auditUsers()).rejects.toThrow('jellyfin: HTTP 401');
  });
});

describe('JellyfinClient.countWatchHistory', () => {
  const people = [{ Id: 'a1', Name: 'Alice' }, { Id: 'b2', Name: 'Bob' }];
  const known = { movieTmdbIds: new Set([129, 16859, 9502]), showTvdbIds: new Set([71663]) };

  function watchClient() {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method !== 'GET') return new Response('no', { status: 405 });
      const u = new URL(url);
      if (u.pathname === '/Users') return Response.json(people);
      if (u.searchParams.get('IncludeItemTypes') === 'Series') return Response.json(seriesList);
      const all = u.searchParams.get('userId') === 'a1' ? itemsAlice : itemsBob;
      const start = Number(u.searchParams.get('StartIndex'));
      const limit = Number(u.searchParams.get('Limit'));
      return Response.json({ Items: all.Items.slice(start, start + limit), TotalRecordCount: all.TotalRecordCount });
    });
    return { fetchImpl, jf: new JellyfinClient({ baseUrl: 'http://jellyfin.test:8096', apiKey: KEY, fetchImpl: fetchImpl as unknown as typeof fetch }) };
  }

  it('counts watch history and how much of it matches the library', async () => {
    const { jf } = watchClient();
    expect(await jf.countWatchHistory(known)).toEqual({
      users: 2, entries: 6, played: 4, resume: 1, favorites: 1, matched: 3,
      unmatched: { 'not-in-library': 1, 'no-episode-number': 1, 'no-provider-id': 1 },
    });
  });

  it('pages through each user with GETs only', async () => {
    const { jf, fetchImpl } = watchClient();
    await jf.countWatchHistory(known, 2);
    const urls = fetchImpl.mock.calls.map((c) => new URL(String(c[0])));
    const alice = urls.filter((u) => u.searchParams.get('userId') === 'a1').map((u) => u.searchParams.get('StartIndex'));
    expect(alice).toEqual(['0', '2', '4']);
    for (const c of fetchImpl.mock.calls) expect((c[1] as RequestInit).method).toBe('GET');
    const first = urls.find((u) => u.searchParams.get('userId') === 'a1')!;
    expect(first.pathname).toBe('/Items');
    expect(first.searchParams.get('IncludeItemTypes')).toBe('Movie,Episode');
    expect(first.searchParams.get('EnableUserData')).toBe('true');
  });

  // Like the real Jellyfin 12.4.0: a movie inside a collection is left out unless CollapseBoxSetItems=false.
  it('counts watched movies that sit inside a collection', async () => {
    const inBoxSet = { Id: 'm-alice', Type: 'Movie', ProviderIds: { Tmdb: '12092' }, UserData: { Played: true, PlayCount: 1 } };
    const fetchImpl = vi.fn(async (url: string) => {
      const u = new URL(url);
      if (u.pathname === '/Users') return Response.json([people[0]]);
      if (u.searchParams.get('IncludeItemTypes') === 'Series') return Response.json({ Items: [], TotalRecordCount: 0 });
      const items = u.searchParams.get('CollapseBoxSetItems') === 'false' ? [inBoxSet] : [];
      return Response.json({ Items: items, TotalRecordCount: items.length });
    });
    const jf = new JellyfinClient({ baseUrl: 'http://jellyfin.test:8096', apiKey: KEY, fetchImpl: fetchImpl as unknown as typeof fetch });
    const count = await jf.countWatchHistory({ movieTmdbIds: new Set([12092]), showTvdbIds: new Set() });
    expect(count).toMatchObject({ entries: 1, played: 1, matched: 1 });
  });
});

describe('JellyfinClient.ping', () => {
  it('asks /System/Info and throws when Jellyfin does not answer', async () => {
    const { jf, fetchImpl } = client();
    await jf.ping();
    expect(String(fetchImpl.mock.calls[0]![0])).toBe('http://jellyfin.test:8096/System/Info');
    await expect(client(503).jf.ping()).rejects.toThrow();
  });
});
