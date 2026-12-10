import { describe, expect, it, vi } from 'vitest';
import { isBrigarrTag } from '@brigarr/contracts';
import { JellyfinWriter } from '../src/jellyfin-writer';
import openapi from './fixtures/jellyfin-openapi-paths.json';
import tasks from './fixtures/jellyfin-scheduledtasks.json';
import itemFull from './fixtures/jellyfin-item-full.json';
import userdataItems from './fixtures/jellyfin-userdata-items.json';
import seriesList from './fixtures/jellyfin-series-writer.json';

const KEY = 'jfw-test-key';
const HOSTS = new Set(['jf.test']);

interface Call { method: string; path: string; query: URLSearchParams; body: unknown; auth: string | null }
type Handler = (c: Call) => unknown;

function setup(handler: Handler, allowedHosts: ReadonlySet<string> = HOSTS) {
  const calls: Call[] = [];
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(url));
    const call: Call = {
      method: init?.method ?? 'GET',
      path: u.pathname,
      query: u.searchParams,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      auth: new Headers(init?.headers).get('Authorization'),
    };
    calls.push(call);
    const out = handler(call);
    return out === null ? new Response('', { status: 200 }) : Response.json(out);
  }) as unknown as typeof fetch;
  const sleeps: number[] = [];
  const writer = new JellyfinWriter({
    baseUrl: 'http://jf.test:8096/',
    apiKey: KEY,
    fetchImpl,
    allowedHosts,
    pollMs: 10,
    sleep: async (ms) => { sleeps.push(ms); },
  });
  return { writer, calls, sleeps };
}

const task = (state: string, status = 'Completed', end = '2026-11-23T02:11:16Z') => [
  { ...tasks[0], State: state, LastExecutionResult: { ...tasks[0]?.LastExecutionResult, Status: status, EndTimeUtc: end } },
  { Key: 'Other', State: 'Running' },
];

describe('JellyfinWriter reads', () => {
  it('libraries() maps virtual folders and sends the MediaBrowser header', async () => {
    const { writer, calls } = setup(() => [{ Name: 'Movies', ItemId: 'f1', CollectionType: 'movies', Locations: ['/m'] }, { Name: 'Mixed', ItemId: 'f2', Locations: [] }]);
    expect(await writer.libraries()).toEqual([
      { name: 'Movies', itemId: 'f1', collectionType: 'movies', paths: ['/m'] },
      { name: 'Mixed', itemId: 'f2', collectionType: null, paths: [] },
    ]);
    expect(calls[0]!.auth).toBe(`MediaBrowser Token="${KEY}"`);
  });

  it('itemCount() reads TotalRecordCount', async () => {
    const { writer, calls } = setup(() => ({ Items: [], TotalRecordCount: 7 }));
    expect(await writer.itemCount('f1')).toBe(7);
    expect(calls[0]!.query.get('ParentId')).toBe('f1');
    expect(calls[0]!.query.get('Limit')).toBe('0');
  });

  it('users() maps id and name', async () => {
    const { writer } = setup(() => [{ Id: 'u1', Name: 'User A', Policy: {} }]);
    expect(await writer.users()).toEqual([{ id: 'u1', name: 'User A' }]);
  });

  it('itemsByProvider() maps TMDB movies and TVDB series', async () => {
    const { writer } = setup(() => seriesList);
    const r = await writer.itemsByProvider();
    expect([...r.movies]).toEqual([[1001, 'm1']]);
    expect([...r.series]).toEqual([[2010, 's1'], [2011, 's2']]);
  });
});

describe('JellyfinWriter libraries', () => {
  it('addLibrary and addLibraryPath post the documented shapes without refreshing', async () => {
    const { writer, calls } = setup(() => null);
    await writer.addLibrary('Test Movies', 'movies', ['/a', '/b']);
    await writer.addLibraryPath('Test Movies', '/c');
    expect(calls[0]).toMatchObject({ method: 'POST', path: '/Library/VirtualFolders', body: { LibraryOptions: { PathInfos: [{ Path: '/a' }, { Path: '/b' }], MetadataSavers: [], SaveLocalMetadata: false } } });
    expect(calls[0]!.query.get('name')).toBe('Test Movies');
    expect(calls[0]!.query.get('collectionType')).toBe('movies');
    expect(calls[0]!.query.get('refreshLibrary')).toBe('false');
    expect(calls[1]).toMatchObject({ method: 'POST', path: '/Library/VirtualFolders/Paths', body: { Name: 'Test Movies', PathInfo: { Path: '/c' } } });
    expect(calls[1]!.query.get('refreshLibrary')).toBe('false');
  });

  const LIBS = [{ Name: 'Test Movies', ItemId: 'f1', CollectionType: 'movies', Locations: [] }];
  const removeHandler = (count: unknown) => (c: Call): unknown => {
    if (c.path === '/Library/VirtualFolders' && c.method === 'GET') return LIBS;
    if (c.method === 'GET') return count;
    return null;
  };

  it('removeLibrary refuses a library with items and sends no DELETE', async () => {
    const { writer, calls } = setup(removeHandler({ Items: [], TotalRecordCount: 3 }));
    await expect(writer.removeLibrary('Test Movies', 'f1')).rejects.toThrow('jellyfin: library is not empty');
    expect(calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
  });

  it.each([[{ Items: [] }], [{ Items: [], TotalRecordCount: null }], [{ error: 'x' }]])('removeLibrary refuses when the count is missing (%j)', async (body) => {
    const { writer, calls } = setup(removeHandler(body));
    await expect(writer.removeLibrary('Test Movies', 'f1')).rejects.toThrow('jellyfin: invalid JSON');
    expect(calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
  });

  it('removeLibrary refuses a name and item id that are not the same library', async () => {
    const { writer, calls } = setup(removeHandler({ Items: [], TotalRecordCount: 0 }));
    await expect(writer.removeLibrary('Test Movies', 'other')).rejects.toThrow('jellyfin: library not found');
    await expect(writer.removeLibrary('Other', 'f1')).rejects.toThrow('jellyfin: library not found');
    expect(calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
  });

  it('removeLibrary deletes an empty, matching library', async () => {
    const { writer, calls } = setup(removeHandler({ Items: [], TotalRecordCount: 0 }));
    await writer.removeLibrary('Test Movies', 'f1');
    const del = calls.find((c) => c.method === 'DELETE')!;
    expect(del.path).toBe('/Library/VirtualFolders');
    expect(del.query.get('name')).toBe('Test Movies');
    expect(del.query.get('refreshLibrary')).toBe('false');
  });
});

describe('JellyfinWriter.scan', () => {
  function scanner(states: unknown[][]) {
    let i = 0;
    return setup((c) => {
      if (c.method === 'POST') return null;
      const s = states[Math.min(i++, states.length - 1)];
      return s;
    });
  }

  it('resolves after Running then Idle', async () => {
    const { writer, calls } = scanner([task('Idle'), task('Idle'), task('Running'), task('Idle', 'Completed', '2026-11-23T03:00:00Z')]);
    await writer.scan();
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.path)).toEqual(['/Library/Refresh']);
    expect(calls.find((c) => c.path === '/ScheduledTasks')!.query.get('isHidden')).toBe('false');
  });

  it('resolves when the last run ended after the call without ever seeing Running', async () => {
    const { writer } = scanner([task('Idle'), task('Idle'), task('Idle', 'Completed', '2026-11-23T03:00:00Z')]);
    await writer.scan();
  });

  it('throws when the scan failed', async () => {
    const { writer } = scanner([task('Idle'), task('Running'), task('Idle', 'Failed', '2026-11-23T03:00:00Z')]);
    await expect(writer.scan()).rejects.toThrow('jellyfin: library scan failed');
  });

  it('throws after the timeout using the fake sleep', async () => {
    const { writer, sleeps } = scanner([task('Idle'), task('Running')]);
    await expect(writer.scan(100)).rejects.toThrow('jellyfin: library scan timed out');
    expect(sleeps.length).toBeGreaterThan(0);
    expect(sleeps.length).toBeLessThanOrEqual(11);
  });
});

describe('JellyfinWriter.watchEntries', () => {
  const filter = { movieTmdbIds: new Set([1001, 1003]), showTvdbIds: new Set([2010]) };
  const handler = (c: Call): unknown => ((c.query.get('IncludeItemTypes') ?? '').includes('Series') ? seriesList : userdataItems);

  it('drops items with no watch data and items outside the filter; maps episodes', async () => {
    const { writer, calls } = setup(handler);
    const entries = await writer.watchEntries('u1', filter);
    expect(entries.map((e) => e.itemId)).toEqual(['m1', 'm3', 'e1']);
    expect(entries[0]).toEqual({
      userId: 'u1', itemId: 'm1', type: 'Movie', tmdbId: 1001, tvdbSeriesId: null, season: null, episode: null,
      path: '/media/movies/Title A (2000)/Title A (2000).mkv', played: true, playCount: 2, positionTicks: 0, favorite: true,
      lastPlayed: '2026-11-01T20:00:00.0000000Z',
    });
    expect(entries[1]).toMatchObject({ played: false, positionTicks: 90000000, lastPlayed: null });
    expect(entries[2]).toMatchObject({ type: 'Episode', tmdbId: null, tvdbSeriesId: 2010, season: 2, episode: 5 });
    const page = calls.find((c) => c.query.get('userId') === 'u1')!;
    expect(page.query.get('Fields')).toBe('ProviderIds,Path');
    expect(page.query.get('EnableUserData')).toBe('true');
    expect(page.query.get('Limit')).toBe('500');
  });

  it('pages until TotalRecordCount is reached', async () => {
    const { writer, calls } = setup((c) => {
      if ((c.query.get('IncludeItemTypes') ?? '').includes('Series')) return seriesList;
      const start = Number(c.query.get('StartIndex'));
      return { Items: [userdataItems.Items[0]], TotalRecordCount: start === 0 ? 501 : 501 };
    });
    expect(await writer.watchEntries('u1', filter)).toHaveLength(2);
    expect(calls.filter((c) => c.query.has('StartIndex')).map((c) => c.query.get('StartIndex'))).toEqual(['0', '500']);
  });
});

describe('JellyfinWriter.findItems', () => {
  const filter = { movieTmdbIds: new Set([1001, 1002]), showTvdbIds: new Set([2010]) };
  const handler = (c: Call): unknown => ((c.query.get('IncludeItemTypes') ?? '').includes('Series') ? seriesList : userdataItems);

  it('lists movies and episodes in the filter, watched or not, with ids and path (GET only, no user)', async () => {
    const { writer, calls } = setup(handler);
    const items = await writer.findItems(filter);
    expect(items.map((i) => i.itemId)).toEqual(['m1', 'm2', 'e1']);
    expect(items[0]).toEqual({
      itemId: 'm1', type: 'Movie', tmdbId: 1001, tvdbSeriesId: null, season: null, episode: null,
      path: '/media/movies/Title A (2000)/Title A (2000).mkv',
    });
    expect(items[2]).toMatchObject({ type: 'Episode', tmdbId: null, tvdbSeriesId: 2010, season: 2, episode: 5 });
    expect(calls.every((c) => c.method === 'GET')).toBe(true);
    const page = calls.find((c) => c.query.has('StartIndex'))!;
    expect(page.query.get('Fields')).toBe('ProviderIds,Path');
    expect(page.query.get('Limit')).toBe('500');
    expect(page.query.has('userId')).toBe(false);
  });

  it('pages until TotalRecordCount is reached', async () => {
    const { writer, calls } = setup((c) => {
      if ((c.query.get('IncludeItemTypes') ?? '').includes('Series')) return seriesList;
      return { Items: [userdataItems.Items[0]], TotalRecordCount: 501 };
    });
    expect(await writer.findItems(filter)).toHaveLength(2);
    expect(calls.filter((c) => c.query.has('StartIndex')).map((c) => c.query.get('StartIndex'))).toEqual(['0', '500']);
  });
});

describe('JellyfinWriter.setUserData', () => {
  it('posts the user data body for the user', async () => {
    const { writer, calls } = setup(() => null);
    await writer.setUserData('u1', 'm1', { played: true, playCount: 2, positionTicks: 5, favorite: true, lastPlayed: '2026-11-01T20:00:00Z' });
    expect(calls[0]).toMatchObject({
      method: 'POST', path: '/UserItems/m1/UserData',
      body: { Played: true, PlayCount: 2, PlaybackPositionTicks: 5, IsFavorite: true, LastPlayedDate: '2026-11-01T20:00:00Z' },
    });
    expect(calls[0]!.query.get('userId')).toBe('u1');
  });
});

describe('JellyfinWriter.setTags', () => {
  const keepNonBrigarr = (t: string) => !isBrigarrTag(t);
  const handler = (c: Call): unknown => {
    if (c.path === '/Users') return [{ Id: 'u1', Name: 'User A' }];
    if (c.method === 'GET') return itemFull;
    return null;
  };

  it('replaces Brigarr tags, keeps the rest, and leaves the DTO untouched', async () => {
    const { writer, calls } = setup(handler);
    expect(await writer.setTags('item1', keepNonBrigarr, ['kids', 'pg'])).toBe(true);
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.path).toBe('/Items/item1');
    expect(post.body).toEqual({ ...itemFull, Tags: ['keep', 'kids', 'pg'] });
    const get = calls.find((c) => c.path === '/Items/item1' && c.method === 'GET')!;
    expect(get.query.get('userId')).toBe('u1');
  });

  it('returns false and posts nothing when the tags already match', async () => {
    const same = { ...itemFull, Tags: ['keep', 'kids', 'pg'] };
    const { writer, calls } = setup((c) => (c.path === '/Users' ? [{ Id: 'u1', Name: 'User A' }] : same));
    expect(await writer.setTags('item1', keepNonBrigarr, ['pg', 'kids'])).toBe(false);
    expect(calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
  });
});

describe('JellyfinWriter write allow-list', () => {
  const ALLOWED = new Set([
    'POST /Library/VirtualFolders', 'DELETE /Library/VirtualFolders', 'POST /Library/VirtualFolders/Paths',
    'POST /Library/Refresh', 'POST /UserItems/{id}/UserData', 'POST /Items/{id}',
  ]);
  const handler = (c: Call): unknown => {
    if (c.path === '/ScheduledTasks') return task('Idle', 'Completed', new Date().toISOString());
    if (c.path === '/Library/VirtualFolders' && c.method === 'GET') return [{ Name: 'T', ItemId: 'f1', Locations: [] }];
    if (c.path === '/Users') return [{ Id: 'u1', Name: 'User A' }];
    if ((c.query.get('IncludeItemTypes') ?? '').includes('Series')) return seriesList;
    if (c.path === '/Items/item1' && c.method === 'GET') return itemFull;
    if (c.path === '/Items') return c.query.get('Limit') === '0' ? { Items: [], TotalRecordCount: 0 } : userdataItems;
    if (c.method === 'GET') return [];
    return null;
  };

  async function runAll(w: JellyfinWriter): Promise<void> {
    await w.libraries();
    await w.itemCount('f1');
    await w.addLibrary('T', 'tvshows', ['/x']);
    await w.addLibraryPath('T', '/y');
    await w.removeLibrary('T', 'f1');
    await w.users();
    await w.watchEntries('u1', { movieTmdbIds: new Set([1001]), showTvdbIds: new Set([2010]) });
    await w.findItems({ movieTmdbIds: new Set([1001]), showTvdbIds: new Set([2010]) });
    await w.setUserData('u1', 'm1', { played: true, playCount: 1, positionTicks: 0, favorite: false, lastPlayed: null });
    await w.setTags('item1', () => false, ['x']);
    await w.itemsByProvider();
    await w.scan();
  }

  it('only makes allow-listed writes, never DELETE /Items', async () => {
    const { writer, calls } = setup(handler);
    await runAll(writer);
    const writes = calls.filter((c) => c.method !== 'GET');
    expect(writes.length).toBeGreaterThanOrEqual(6);
    for (const w of writes) {
      const key = `${w.method} ${w.path.replace(/^\/UserItems\/[^/]+/, '/UserItems/{id}').replace(/^\/Items\/[^/]+$/, '/Items/{id}')}`;
      expect(ALLOWED.has(key), key).toBe(true);
    }
    expect(new Set(writes.map((w) => w.method + ' ' + w.path)).size).toBeGreaterThanOrEqual(6);
  });

  it('every call (method, path template, query names) exists in the 12.4.0 OpenAPI paths', async () => {
    const { writer, calls } = setup(handler);
    await runAll(writer);
    const spec = openapi as Record<string, Record<string, { parameters: string[]; requestBody?: string }>>;
    const lower = (s: string) => s.toLowerCase();
    for (const c of calls) {
      const tpl = c.path.replace(/^\/UserItems\/[^/]+/, '/UserItems/{itemId}').replace(/^\/Items\/[^/]+$/, '/Items/{itemId}');
      const op = spec[tpl]?.[lower(c.method)];
      expect(op, `${c.method} ${tpl}`).toBeDefined();
      const known = new Set(op!.parameters.map(lower));
      for (const name of c.query.keys()) expect(known.has(lower(name)), `${c.method} ${tpl} ?${name}`).toBe(true);
      if (c.body !== undefined) expect(op!.requestBody, `${c.method} ${tpl} body`).toBeDefined();
    }
  });

  it('an empty allowedHosts makes zero non-GET calls and throws writes are off', async () => {
    const { writer, calls } = setup(handler, new Set());
    await expect(writer.addLibrary('T', 'movies', [])).rejects.toThrow('jellyfin: writes are off');
    await expect(writer.scan()).rejects.toThrow('writes are off');
    await expect(writer.setUserData('u1', 'm1', { played: true, playCount: 1, positionTicks: 0, favorite: false, lastPlayed: null })).rejects.toThrow('writes are off');
    expect(calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
  });

  it('a host outside allowedHosts is refused before any non-GET', async () => {
    const { writer, calls } = setup(handler, new Set(['other.test']));
    await expect(writer.addLibraryPath('T', '/y')).rejects.toThrow('jellyfin: writes not allowed to this host');
    await expect(writer.setTags('item1', () => false, ['x'])).rejects.toThrow('writes not allowed to this host');
    expect(calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
  });
});

// Phase 5: shapes from jellyfin-test 12.4.0 on 2026-11-25 (proof Q5).
describe('JellyfinWriter phase 5 (problems)', () => {
  it('items asks CollapseBoxSetItems=false and maps provider ids', async () => {
    const { writer, calls } = setup(() => ({
      Items: [
        { Id: 'm1', Type: 'Movie', Name: '(500) Days of Summer', Path: '/data2/Media-Server/Movies/Movies/(500) Days of Summer (2009)/a.mkv', ProviderIds: { Tmdb: '19913' } },
        { Id: 's1', Type: 'Series', Name: 'Bluey', Path: '/data/Media-Server/Kids/Shows/Bluey', ProviderIds: { Tvdb: '353546', Tmdb: '82728' } },
        { Id: 'x', Type: 'Movie', Name: 'No ids', ProviderIds: {} },
      ],
      TotalRecordCount: 3,
    }));
    expect(await writer.items()).toEqual([
      { id: 'm1', type: 'Movie', name: '(500) Days of Summer', path: '/data2/Media-Server/Movies/Movies/(500) Days of Summer (2009)/a.mkv', tmdbId: 19913, tvdbId: null },
      { id: 's1', type: 'Series', name: 'Bluey', path: '/data/Media-Server/Kids/Shows/Bluey', tmdbId: 82728, tvdbId: 353546 },
      { id: 'x', type: 'Movie', name: 'No ids', path: null, tmdbId: null, tvdbId: null },
    ]);
    expect(calls[0]!.path).toBe('/Items');
    expect(calls[0]!.query.get('CollapseBoxSetItems')).toBe('false');
    expect(calls[0]!.query.get('IncludeItemTypes')).toBe('Movie,Series');
    expect(calls[0]!.query.get('Fields')).toContain('Path');
  });

  it('refreshItem asks a full metadata refresh', async () => {
    const { writer, calls } = setup(() => null);
    await writer.refreshItem('m1');
    expect(calls[0]!.method).toBe('POST');
    expect(calls[0]!.path).toBe('/Items/m1/Refresh');
    expect(calls[0]!.query.get('metadataRefreshMode')).toBe('FullRefresh');
    expect(calls[0]!.query.get('replaceAllMetadata')).toBe('true');
  });

  it('reidentify searches by provider id and applies that hit, images included', async () => {
    const { writer, calls } = setup((c) => (c.path.startsWith('/Items/RemoteSearch/Movie') ? [{ Name: 'The Wind Rises', ProviderIds: { Tmdb: '149870' } }] : null));
    await writer.reidentify('m1', 'Movie', { tmdb: 149870 });
    expect(calls[0]).toMatchObject({ method: 'POST', path: '/Items/RemoteSearch/Movie', body: { ItemId: 'm1', SearchInfo: { ProviderIds: { Tmdb: '149870' } } } });
    expect(calls[1]).toMatchObject({ method: 'POST', path: '/Items/RemoteSearch/Apply/m1', body: { Name: 'The Wind Rises', ProviderIds: { Tmdb: '149870' } } });
    expect(calls[1]!.query.get('replaceAllImages')).toBe('true');
  });

  it('reidentify applies the hit with the wanted id, not merely the first (2026-12-04)', async () => {
    const { writer, calls } = setup((c) => (c.path.startsWith('/Items/RemoteSearch/Series')
      ? [{ Name: 'ONE PIECE (2023)', ProviderIds: { Tvdb: '392276' } }, { Name: 'One Piece', ProviderIds: { Tvdb: '81797', Tmdb: '37854' } }] : null));
    await writer.reidentify('s1', 'Series', { tvdb: 81797 });
    expect(calls[1]).toMatchObject({ path: '/Items/RemoteSearch/Apply/s1', body: { Name: 'One Piece' } });
  });

  it('reidentify with hits but none carrying the wanted id applies nothing', async () => {
    const { writer, calls } = setup((c) => (c.path.startsWith('/Items/RemoteSearch/Movie') ? [{ Name: 'Talk to Me', ProviderIds: { Tmdb: '1118584' } }] : null));
    await expect(writer.reidentify('m1', 'Movie', { tmdb: 1008042 })).rejects.toThrow('found nothing');
    expect(calls).toHaveLength(1);
  });

  it('reidentify with no hit fails and applies nothing', async () => {
    const { writer, calls } = setup(() => []);
    await expect(writer.reidentify('s1', 'Series', { tvdb: 1 })).rejects.toThrow();
    expect(calls).toHaveLength(1);
  });

  it('phase 5 writes refused when not allow-listed', async () => {
    const { writer, calls } = setup(() => null, new Set());
    await expect(writer.refreshItem('m1')).rejects.toThrow('writes are off');
    await expect(writer.reidentify('m1', 'Movie', { tmdb: 1 })).rejects.toThrow('writes are off');
    expect(calls).toHaveLength(0);
  });
});

describe('JellyfinWriter sees movies inside collections (live batch 2, 2026-11-27)', () => {
  // Like the real Jellyfin: a movie that sits in a box set is left out of item lists unless CollapseBoxSetItems=false.
  const inBoxSet = { Id: 'alice', Type: 'Movie', Name: 'Alice in Wonderland', Path: '/data/Media-Server/Kids/Movies/Alice in Wonderland (2010)/a.mkv',
    ProviderIds: { Tmdb: '12155' }, UserData: { Played: false, PlayCount: 1, PlaybackPositionTicks: 0, IsFavorite: false, LastPlayedDate: '2026-05-23T21:05:54Z' } };
  const handler = (c: Call): unknown => {
    if (c.path !== '/Items') return null;
    if (c.query.get('IncludeItemTypes') === 'Series') return { Items: [], TotalRecordCount: 0 };
    const items = c.query.get('CollapseBoxSetItems') === 'false' ? [inBoxSet] : [];
    return { Items: items, TotalRecordCount: items.length };
  };
  const filter = { movieTmdbIds: new Set([12155]), showTvdbIds: new Set<number>() };

  it('findItems (watch restore) finds it', async () => {
    const { writer } = setup(handler);
    expect((await writer.findItems(filter)).map((i) => i.itemId)).toEqual(['alice']);
  });

  it('watchEntries (watch save and verify) finds it', async () => {
    const { writer } = setup(handler);
    expect((await writer.watchEntries('u1', filter)).map((e) => e.itemId)).toEqual(['alice']);
  });

  it('itemsByProvider (labels) finds it', async () => {
    const { writer } = setup(handler);
    expect((await writer.itemsByProvider()).movies.get(12155)).toBe('alice');
  });

  it('itemCount (the empty-library check) counts it', async () => {
    const { writer } = setup(handler);
    expect(await writer.itemCount('lib1')).toBe(1);
  });
});
