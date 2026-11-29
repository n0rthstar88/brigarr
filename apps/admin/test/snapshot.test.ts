import { describe, expect, it } from 'vitest';
import { problemRoots, takeSnapshot, type SnapshotDeps } from '../src/server/snapshot';
import { makeItem } from './helpers';

const now = () => new Date('2026-11-25T04:00:00Z');

function deps(over: Partial<SnapshotDeps> = {}): SnapshotDeps {
  return {
    items: async () => ({ items: [makeItem({ title: 'Lo' })], failed: [] }),
    classifications: () => new Map(),
    quality: async () => ({ sonarr: { differences: [] }, radarr: { differences: ['score changed'] } }),
    jellyfin: { items: async () => [{ id: 'a', type: 'Movie', name: 'Lo', path: '/data/x/lo.mkv', tmdbId: 100, tvdbId: null }] },
    scan: async () => ({ folders: [{ path: '/data/Media-Server/Movies/Movies/Lo (2009)', root: '/data/Media-Server/Movies/Movies', files: [] }], errors: [] }),
    roots: () => ['/data/Media-Server/Movies/Movies'],
    prowlarr: { indexers: async () => [], health: async () => [] },
    now,
    ...over,
  };
}

describe('takeSnapshot', () => {
  it('gathers every source', async () => {
    const s = await takeSnapshot(deps());
    expect(s.takenAt).toBe('2026-11-25T04:00:00.000Z');
    expect(s.items).toHaveLength(1);
    expect(s.disk).toHaveLength(1);
    expect(s.jellyfin).toHaveLength(1);
    expect(s.quality?.radarr.differences).toEqual(['score changed']);
    expect(s.failed).toEqual([]);
  });

  it('snapshot records a Jellyfin failure in failed and keeps the rest', async () => {
    const s = await takeSnapshot(deps({ jellyfin: { items: async () => { throw new Error('jellyfin: down'); } } }));
    expect(s.jellyfin).toBeNull();
    expect(s.failed).toEqual([{ source: 'jellyfin', why: "Jellyfin couldn't be read" }]);
    expect(s.disk).toHaveLength(1);
    expect(s.quality).not.toBeNull();
  });

  it('no managed Jellyfin, a disk error, a quality error and no titles are each recorded', async () => {
    const s = await takeSnapshot(deps({
      jellyfin: null,
      scan: async () => ({ folders: [], errors: ['cannot read /data2/Media-Server/Anime'] }),
      quality: async () => { throw new Error('x'); },
      items: async () => ({ items: [], failed: [] }),
    }));
    expect(s.failed).toEqual([
      { source: 'arr', why: 'No titles from Sonarr or Radarr yet' },
      { source: 'disk', why: 'cannot read /data2/Media-Server/Anime' },
      { source: 'jellyfin', why: 'No managed Jellyfin is set up' },
      { source: 'quality', why: "Quality settings couldn't be read" },
    ]);
  });
});

describe('takeSnapshot reads the apps fresh', () => {
  it('asks the apps every time and marks arr failed when a refresh failed', async () => {
    let calls = 0;
    const s = await takeSnapshot(deps({ items: async () => { calls++; return { items: [makeItem({ title: 'Lo' })], failed: ['sonarr: timed out'] }; } }));
    await takeSnapshot(deps({ items: async () => { calls++; return { items: [], failed: [] }; } }));
    expect(calls).toBe(2);
    expect(s.failed).toEqual([{ source: 'arr', why: 'sonarr: timed out' }]);
  });
  it('a throwing refresh is an arr failure, not a crash', async () => {
    const s = await takeSnapshot(deps({ items: async () => { throw new Error('x'); } }));
    expect(s.items).toEqual([]);
    expect(s.failed[0]).toEqual({ source: 'arr', why: "Sonarr and Radarr couldn't be read" });
  });
});

describe('problemRoots', () => {
  it('every section folder plus the old Anime folder on every drive', () => {
    expect(problemRoots({ drives: ['data', 'data3'], defaultDrive: 'data3' })).toEqual([
      '/data/Media-Server/Movies/Movies', '/data/Media-Server/Shows/Shows', '/data/Media-Server/Anime Movies', '/data/Media-Server/Anime Shows',
      '/data/Media-Server/Kids/Movies', '/data/Media-Server/Kids/Shows', '/data/Media-Server/Anime',
      '/data3/Media-Server/Movies/Movies', '/data3/Media-Server/Shows/Shows', '/data3/Media-Server/Anime Movies', '/data3/Media-Server/Anime Shows',
      '/data3/Media-Server/Kids/Movies', '/data3/Media-Server/Kids/Shows', '/data3/Media-Server/Anime',
    ]);
  });

  it('leaves out an old Anime folder that no longer exists (retired 2026-11-27), keeps every section folder', () => {
    const exists = (p: string) => p !== '/data/Media-Server/Anime';
    const roots = problemRoots({ drives: ['data', 'data3'], defaultDrive: 'data3' }, exists);
    expect(roots).not.toContain('/data/Media-Server/Anime');
    expect(roots).toContain('/data3/Media-Server/Anime');
    expect(roots).toContain('/data/Media-Server/Anime Movies');
    expect(problemRoots({ drives: ['data'], defaultDrive: 'data' }, () => false)).toContain('/data/Media-Server/Movies/Movies');
  });
});
