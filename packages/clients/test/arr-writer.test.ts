import { describe, expect, it, vi } from 'vitest';
import { ArrWriter } from '../src/arr-writer';
import sonarrRoots from './fixtures/sonarr-rootfolder.json';
import radarrRoots from './fixtures/radarr-rootfolder.json';
import sonarrFs from './fixtures/sonarr-filesystem.json';
import radarrFs from './fixtures/radarr-filesystem.json';
import sonarrBackups from './fixtures/sonarr-system-backup.json';
import radarrBackups from './fixtures/radarr-system-backup.json';
import sonarrProfiles from './fixtures/sonarr-qualityprofile.json';
import sonarrProfileSchema from './fixtures/sonarr-qualityprofile-schema.json';
import sonarrBackupCmd from './fixtures/sonarr-command-backup-completed.json';
import radarrBackupCmd from './fixtures/radarr-command-backup-completed.json';
import sonarrQueue from './fixtures/phase4/sonarr-queue-importpending-files-moved.json';
import radarrQueue from './fixtures/phase4/radarr-queue-three-held.json';
import sonarrHeld from './fixtures/phase4/sonarr-manualimport-get-held-folder.json';
import radarrHeld from './fixtures/phase4/radarr-manualimport-get-held-folder.json';
import sonarrImportBody from './fixtures/phase4/sonarr-manualimport-command-body.json';
import radarrImportBody from './fixtures/phase4/radarr-manualimport-command-body.json';
import sonarrUntracked from './fixtures/phase4/sonarr-manualimport-command-body-untracked.json';
import radarrImportResult from './fixtures/phase4/radarr-manualimport-command-result.json';

const KEY = 'writer-test-key';
const HOSTS = new Set(['arr.test']);

interface Call { method: string; path: string; body: unknown }
type Handler = (c: Call) => unknown;

function setup(app: 'sonarr' | 'radarr', handler: Handler, allowedHosts: ReadonlySet<string> = HOSTS) {
  const calls: Call[] = [];
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(url));
    const call: Call = {
      method: init?.method ?? 'GET',
      path: u.pathname + u.search,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const out = handler(call);
    if (out instanceof Response) return out;
    return out === null ? new Response('', { status: 200 }) : Response.json(out);
  }) as unknown as typeof fetch;
  const sleeps: number[] = [];
  const writer = new ArrWriter(app, {
    baseUrl: 'http://arr.test:8989/',
    apiKey: KEY,
    fetchImpl,
    allowedHosts,
    pollMs: 10,
    sleep: async (ms) => { sleeps.push(ms); },
  });
  return { writer, calls, sleeps };
}

describe('ArrWriter reads', () => {
  it.each([['sonarr', sonarrRoots], ['radarr', radarrRoots]] as const)('%s rootFolders() maps 9 roots with freeSpace', async (app, fx) => {
    const { writer } = setup(app, () => fx);
    const roots = await writer.rootFolders();
    expect(roots).toHaveLength(9);
    for (const r of roots) {
      expect(typeof r.freeSpace).toBe('number');
      expect(Object.keys(r).sort()).toEqual(['accessible', 'freeSpace', 'id', 'path']);
    }
  });

  it('diskSpace maps totalSpace and freeSpace', async () => {
    const { writer, calls } = setup('sonarr', () => [{ path: '/data3', label: '', freeSpace: 180e9, totalSpace: 6e12 }, { path: '/', freeSpace: 5e9, totalSpace: 30e9 }, { path: 'bad' }]);
    expect(await writer.diskSpace()).toEqual([{ path: '/data3', freeSpace: 180e9, totalSpace: 6e12 }, { path: '/', freeSpace: 5e9, totalSpace: 30e9 }]);
    expect(calls[0]).toMatchObject({ method: 'GET', path: '/api/v3/diskspace' });
  });

  it('ping asks system status', async () => {
    const { writer, calls } = setup('radarr', () => ({ version: '6.4.4' }));
    await writer.ping();
    expect(calls[0]).toMatchObject({ method: 'GET', path: '/api/v3/system/status' });
  });

  it('folderExists() asks for the parent with a trailing slash and matches directories', async () => {
    const { writer, calls } = setup('sonarr', () => sonarrFs);
    expect(await writer.folderExists('/data/Media-Server/Anime')).toBe(true);
    expect(await writer.folderExists('/data/Media-Server/Anime Shows')).toBe(false);
    expect(calls[0]).toMatchObject({ method: 'GET' });
    expect(calls[0]?.path).toBe(
      `/api/v3/filesystem?path=${encodeURIComponent('/data/Media-Server/')}&includeFiles=false&allowFoldersWithoutTrailingSlashes=true`,
    );
    const radarr = setup('radarr', () => radarrFs);
    expect(await radarr.writer.folderExists('/data/Media-Server/Kids')).toBe(true);
  });

  it('folderExists() says false when the app answers 4xx for a missing parent, and still throws on 5xx', async () => {
    const missing = setup('sonarr', () => new Response('{"message":"upstream text"}', { status: 400 }));
    expect(await missing.writer.folderExists('/data4/Media-Server')).toBe(false);
    const notFound = setup('sonarr', () => new Response('', { status: 404 }));
    expect(await notFound.writer.folderExists('/data4/Media-Server')).toBe(false);
    const broken = setup('sonarr', () => new Response('', { status: 500 }));
    await expect(broken.writer.folderExists('/data4/Media-Server')).rejects.toThrow('sonarr: HTTP 500');
  });

  it('titleTags() and titleProfiles() read the title list and skip records without an id', async () => {
    const list = [{ id: 1, tags: [2, 3], qualityProfileId: 4 }, { tags: [9], qualityProfileId: 1 }, { id: 5, qualityProfileId: 6 }];
    const s = setup('sonarr', () => list);
    expect([...(await s.writer.titleTags())]).toEqual([[1, [2, 3]], [5, []]]);
    expect([...(await s.writer.titleProfiles())]).toEqual([[1, 4], [5, 6]]);
    expect(s.calls[0]?.path).toBe('/api/v3/series');
    const r = setup('radarr', () => list);
    await r.writer.titleTags();
    expect(r.calls[0]?.path).toBe('/api/v3/movie');
  });

  it('titlePaths() maps ids to paths and skips records without both', async () => {
    const s = setup('radarr', () => [{ id: 1, path: '/data/a/X' }, { id: 2 }, { path: '/p' }]);
    expect([...(await s.writer.titlePaths())]).toEqual([[1, '/data/a/X']]);
    expect(s.calls[0]?.path).toBe('/api/v3/movie');
  });

  it('titlePath() returns the path', async () => {
    const s = setup('sonarr', () => ({ id: 7, path: '/data/x/Title A' }));
    expect(await s.writer.titlePath(7)).toBe('/data/x/Title A');
    expect(s.calls[0]?.path).toBe('/api/v3/series/7');
    const r = setup('radarr', () => ({ id: 7, path: '/data/m/Title A' }));
    await r.writer.titlePath(7);
    expect(r.calls[0]?.path).toBe('/api/v3/movie/7');
  });
});

describe('ArrWriter.edit', () => {
  it('sonarr sends seriesIds to series/editor, passing moveFiles through', async () => {
    const { writer, calls } = setup('sonarr', () => null);
    await writer.edit({ ids: [1, 2], rootFolderPath: '/data/a', moveFiles: true });
    expect(calls[0]).toEqual({ method: 'PUT', path: '/api/v3/series/editor', body: { seriesIds: [1, 2], rootFolderPath: '/data/a', moveFiles: true } });
  });

  it('radarr sends movieIds to movie/editor with tags', async () => {
    const { writer, calls } = setup('radarr', () => null);
    await writer.edit({ ids: [3], tags: [1], applyTags: 'add' });
    expect(calls[0]).toEqual({ method: 'PUT', path: '/api/v3/movie/editor', body: { movieIds: [3], tags: [1], applyTags: 'add' } });
  });

  it('501 ids throws before fetch', async () => {
    const { writer, calls } = setup('sonarr', () => null);
    await expect(writer.edit({ ids: Array.from({ length: 501 }, (_, i) => i + 1) })).rejects.toThrow('sonarr: too many titles in one call');
    expect(calls).toHaveLength(0);
  });
});

describe('ArrWriter.backup', () => {
  function backupHandler(app: 'sonarr' | 'radarr', states: string[]): Handler {
    const cmd = app === 'sonarr' ? sonarrBackupCmd : radarrBackupCmd;
    const backups = app === 'sonarr' ? sonarrBackups : radarrBackups;
    let i = 0;
    return (c) => {
      if (c.method === 'POST') return { ...cmd, status: 'queued', id: 1234 };
      if (c.path === '/api/v3/command/1234') return { ...cmd, status: states[Math.min(i++, states.length - 1)] };
      if (c.path === '/api/v3/system/backup') return backups;
      throw new Error(`unexpected ${c.method} ${c.path}`);
    };
  }

  it.each(['sonarr', 'radarr'] as const)('%s posts Backup, polls started then completed, returns the newest backup', async (app) => {
    const { writer, calls, sleeps } = setup(app, backupHandler(app, ['started', 'completed']));
    expect(await writer.backup()).toEqual({ name: 'brigarr_backup_newer.zip' });
    expect(calls[0]).toEqual({ method: 'POST', path: '/api/v3/command', body: { name: 'Backup' } });
    expect(calls.filter((c) => c.path === '/api/v3/command/1234')).toHaveLength(2);
    expect(sleeps.length).toBeGreaterThanOrEqual(1);
    expect(sleeps[0]).toBe(10);
  });

  it('failed throws backup failed', async () => {
    const { writer } = setup('sonarr', backupHandler('sonarr', ['started', 'failed']));
    await expect(writer.backup()).rejects.toThrow('sonarr: backup failed');
  });

  it('never completing throws after the timeout', async () => {
    const { writer } = setup('sonarr', backupHandler('sonarr', ['started']));
    await expect(writer.backup(50)).rejects.toThrow('sonarr: backup failed');
  });

  // 8c: Brigarr makes a manual backup before every change; keep only the newest 10 of those.
  const listed = (manual: number, scheduled: number) => [
    ...Array.from({ length: manual }, (_, i) => ({ id: 100 + i, name: `m${i}.zip`, type: 'manual', time: new Date(Date.UTC(2026, 10, 1 + i)).toISOString() })),
    ...Array.from({ length: scheduled }, (_, i) => ({ id: 500 + i, name: `s${i}.zip`, type: 'scheduled', time: new Date(Date.UTC(2026, 9, 1 + i)).toISOString() })),
  ];
  function trimHandler(list: { id: number }[], failDelete = false): Handler {
    return (c) => {
      if (c.method === 'POST') return { ...sonarrBackupCmd, status: 'queued', id: 1234 };
      if (c.path === '/api/v3/command/1234') return { ...sonarrBackupCmd, status: 'completed' };
      if (c.path === '/api/v3/system/backup') return list;
      if (c.method === 'DELETE' && c.path.startsWith('/api/v3/system/backup/')) return failDelete ? new Response('nope', { status: 500 }) : null;
      throw new Error(`unexpected ${c.method} ${c.path}`);
    };
  }

  it('backups beyond the newest 10 manual ones are deleted, scheduled ones never', async () => {
    const { writer, calls } = setup('sonarr', trimHandler(listed(13, 5)));
    expect(await writer.backup()).toEqual({ name: 'm12.zip' });
    const deleted = calls.filter((c) => c.method === 'DELETE').map((c) => c.path);
    expect(deleted).toEqual(['/api/v3/system/backup/100', '/api/v3/system/backup/101', '/api/v3/system/backup/102']);
  });

  it('10 or fewer manual backups: nothing deleted', async () => {
    const { writer, calls } = setup('sonarr', trimHandler(listed(10, 30)));
    await writer.backup();
    expect(calls.filter((c) => c.method === 'DELETE')).toEqual([]);
  });

  it('a failed delete never fails the backup', async () => {
    const { writer } = setup('sonarr', trimHandler(listed(12, 0), true));
    expect(await writer.backup()).toEqual({ name: 'm11.zip' });
  });
});

describe('ArrWriter.waitForMoves', () => {
  const mk = (name: string, queued: string, status: string, id = 1) => ({ id, name, queued, status });
  const since = new Date('2026-11-22T12:00:00Z');

  it('ignores moves queued before since and resolves when the new one completes', async () => {
    let n = 0;
    const { writer, calls } = setup('sonarr', () => {
      n++;
      return [
        mk('BulkMoveSeries', '2026-11-22T11:00:00Z', 'failed', 1),
        mk('Backup', '2026-11-22T12:01:00Z', 'started', 2),
        mk('BulkMoveSeries', '2026-11-22T12:01:00Z', n < 3 ? 'started' : 'completed', 3),
      ];
    });
    await writer.waitForMoves(since);
    expect(n).toBe(3);
    expect(calls.every((c) => c.method === 'GET' && c.path === '/api/v3/command')).toBe(true);
  });

  it('radarr failed throws move failed', async () => {
    const { writer } = setup('radarr', () => [mk('MoveMovie', '2026-11-22T12:00:05Z', 'failed')]);
    await expect(writer.waitForMoves(since)).rejects.toThrow('radarr: move failed');
  });

  it('does not treat the other app\'s move names as moves', async () => {
    const { writer } = setup('radarr', () => [mk('MoveSeries', '2026-11-22T12:00:05Z', 'failed')]);
    await expect(writer.waitForMoves(since, 1_000, { appearMs: 50 })).rejects.toThrow('radarr: move not seen');
  });

  it('an empty command list for the whole appear window throws move not seen', async () => {
    const { writer } = setup('sonarr', () => []);
    await expect(writer.waitForMoves(since, 1_000, { appearMs: 50 })).rejects.toThrow('sonarr: move not seen');
  });

  it('a move queued 10 s before since is ignored', async () => {
    const { writer } = setup('sonarr', () => [mk('MoveSeries', '2026-11-22T11:59:50Z', 'completed')]);
    await expect(writer.waitForMoves(since, 1_000, { appearMs: 50 })).rejects.toThrow('sonarr: move not seen');
  });

  it('a move appearing late, queued 3 s before since (clock skew), is waited for', async () => {
    let n = 0;
    const { writer } = setup('sonarr', () => {
      n++;
      return n < 3 ? [] : [mk('MoveSeries', '2026-11-22T11:59:57Z', n < 5 ? 'started' : 'completed')];
    });
    await writer.waitForMoves(since);
    expect(n).toBe(5);
  });

  it('never finishing throws move timed out', async () => {
    const { writer } = setup('sonarr', () => [mk('MoveSeries', '2026-11-22T12:00:05Z', 'started')]);
    await expect(writer.waitForMoves(since, 50)).rejects.toThrow('sonarr: move timed out');
  });
});

describe('ArrWriter quality', () => {
  it('reads profiles, schema and custom formats', async () => {
    const s = setup('sonarr', (c) => (c.path.includes('schema') ? sonarrProfileSchema : sonarrProfiles));
    expect((await s.writer.qualityProfiles()).length).toBeGreaterThan(0);
    await s.writer.qualityProfileSchema();
    expect(s.calls.map((c) => c.path)).toEqual(['/api/v3/qualityprofile', '/api/v3/qualityprofile/schema']);
    const cf = setup('radarr', () => []);
    await cf.writer.customFormats();
    expect(cf.calls[0]?.path).toBe('/api/v3/customformat');
    const sc = setup('radarr', () => [{ implementation: 'LanguageSpecification' }]);
    expect(await sc.writer.customFormatSchema()).toHaveLength(1);
    expect(sc.calls[0]?.path).toBe('/api/v3/customformat/schema');
  });

  it('save POSTs without id and PUTs with id, returning the saved object', async () => {
    const s = setup('sonarr', (c) => ({ ...(c.body as object), id: 9 }));
    const created = await s.writer.saveQualityProfile({ name: 'X' } as never);
    expect(created.id).toBe(9);
    await s.writer.saveQualityProfile({ id: 9, name: 'X' } as never);
    await s.writer.saveCustomFormat({ name: 'F' } as never);
    await s.writer.saveCustomFormat({ id: 3, name: 'F' } as never);
    expect(s.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /api/v3/qualityprofile', 'PUT /api/v3/qualityprofile/9', 'POST /api/v3/customformat', 'PUT /api/v3/customformat/3',
    ]);
  });
});

describe('ArrWriter write allow-list', () => {
  const ALLOWED = new Set([
    'POST /api/v3/rootfolder', 'DELETE /api/v3/rootfolder/{id}', 'POST /api/v3/tag',
    'PUT /api/v3/series/editor', 'PUT /api/v3/movie/editor', 'POST /api/v3/command',
    'POST /api/v3/qualityprofile', 'PUT /api/v3/qualityprofile/{id}',
    'POST /api/v3/customformat', 'PUT /api/v3/customformat/{id}',
  ]);

  function handler(c: Call): unknown {
    if (c.method === 'POST' && c.path === '/api/v3/command') return { id: 5, name: 'Backup', status: 'completed' };
    if (c.path === '/api/v3/command/5') return { id: 5, status: 'completed' };
    if (c.path === '/api/v3/command') return [{ id: 6, name: 'BulkMoveSeries', queued: new Date().toISOString(), status: 'completed' }, { id: 7, name: 'BulkMoveMovie', queued: new Date().toISOString(), status: 'completed' }];
    if (c.path === '/api/v3/system/backup') return sonarrBackups;
    if (c.path.startsWith('/api/v3/filesystem')) return sonarrFs;
    if (c.path === '/api/v3/qualityprofile/schema') return sonarrProfileSchema;
    if (c.path.endsWith('/editor') || c.method === 'DELETE') return null;
    if (c.method === 'GET' && /\/(series|movie)\/\d+$/.test(c.path)) return { id: 1, path: '/p' };
    if (c.method === 'GET') return [];
    return { id: 1, ...(c.body as object) };
  }

  async function runAll(writer: ArrWriter): Promise<void> {
    await writer.rootFolders();
    await writer.folderExists('/data/x');
    await writer.addRootFolder('/data/x');
    await writer.removeRootFolder(4);
    await writer.tags();
    await writer.createTag('t');
    await writer.titleTags();
    await writer.titleProfiles();
    await writer.titlePaths();
    await writer.edit({ ids: [1], qualityProfileId: 2 });
    await writer.titlePath(1);
    await writer.backup();
    await writer.waitForMoves(new Date());
    await writer.qualityProfiles();
    await writer.qualityProfileSchema();
    await writer.customFormats();
    await writer.customFormatSchema();
    await writer.saveQualityProfile({ name: 'p' } as never);
    await writer.saveQualityProfile({ id: 2, name: 'p' } as never);
    await writer.saveCustomFormat({ name: 'f' } as never);
    await writer.saveCustomFormat({ id: 2, name: 'f' } as never);
  }

  it.each(['sonarr', 'radarr'] as const)('%s only makes allow-listed writes', async (app) => {
    const { writer, calls } = setup(app, handler);
    await runAll(writer);
    const writes = calls.filter((c) => c.method !== 'GET');
    expect(writes.length).toBeGreaterThan(8);
    for (const w of writes) {
      const key = `${w.method} ${w.path.replace(/\/\d+$/, '/{id}')}`;
      expect(ALLOWED.has(key), key).toBe(true);
      if (w.path === '/api/v3/command') expect(w.body).toEqual({ name: 'Backup' });
    }
    expect(writes.some((w) => /\/(series|movie|episodefile|moviefile)(\/|$)/.test(w.path) && w.method === 'DELETE')).toBe(false);
  });

  it('an empty allowedHosts makes zero non-GET calls and throws writes are off', async () => {
    const { writer, calls } = setup('sonarr', handler, new Set());
    await expect(writer.addRootFolder('/x')).rejects.toThrow('sonarr: writes are off');
    await expect(writer.edit({ ids: [1] })).rejects.toThrow('writes are off');
    await expect(writer.backup()).rejects.toThrow('writes are off');
    expect(calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
  });
});

describe('ArrWriter queue', () => {
  it('queue maps an importPending item with messages', async () => {
    const s = setup('sonarr', () => sonarrQueue);
    const items = await s.writer.queue();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      downloadId: expect.any(String), titleId: 125, episodeIds: [10929], state: 'importPending', status: 'warning',
    });
    expect(items[0]?.messages[0]).toContain('No files found are eligible for import');
    expect(items[0]?.outputPath).toContain('/complete/shows/');
    expect(s.calls[0]?.path).toBe('/api/v3/queue?page=1&pageSize=100&includeUnknownSeriesItems=false');
    const r = setup('radarr', () => radarrQueue);
    const movies = await r.writer.queue();
    expect(movies.map((m) => m.titleId).sort()).toEqual([576, 803, 944]);
    expect(movies).toHaveLength(3);
    expect(movies.every((m) => m.episodeIds.length === 0 && m.state === 'importPending')).toBe(true);
    expect(r.calls[0]?.path).toBe('/api/v3/queue?page=1&pageSize=100&includeUnknownMovieItems=false');
  });

  it('queue pages through every page and groups Sonarr episode records of one download', async () => {
    const rec = (id: number, ep: number, dl: string) => ({ id, seriesId: 1, episodeId: ep, downloadId: dl, title: 't', trackedDownloadState: 'downloading', trackedDownloadStatus: 'ok', statusMessages: [], outputPath: '/o' });
    const s = setup('sonarr', (c) => c.path.includes('page=1')
      ? { totalRecords: 3, records: [rec(1, 10, 'A'), rec(2, 11, 'A')] }
      : { totalRecords: 3, records: [rec(3, 20, 'B')] });
    const items = await s.writer.queue();
    expect(s.calls.map((c) => c.path.match(/page=\d/)?.[0])).toEqual(['page=1', 'page=2']);
    expect(items.map((i) => [i.id, i.downloadId, i.episodeIds])).toEqual([[1, 'A', [10, 11]], [3, 'B', [20]]]);
  });

  it('removeFromQueue with blocklist and search sets skipRedownload=false', async () => {
    const s = setup('radarr', () => null);
    await s.writer.removeFromQueue(7, { blocklist: true, search: true });
    await s.writer.removeFromQueue(8, { blocklist: true, search: false });
    await s.writer.removeFromQueue(9, { blocklist: false, search: false });
    expect(s.calls.map((c) => [c.method, c.path])).toEqual([
      ['DELETE', '/api/v3/queue/7?removeFromClient=true&blocklist=true&skipRedownload=false'],
      ['DELETE', '/api/v3/queue/8?removeFromClient=true&blocklist=true&skipRedownload=true'],
      ['DELETE', '/api/v3/queue/9?removeFromClient=true&blocklist=false&skipRedownload=true'],
    ]);
  });

  it('removeFromQueue treats a 404 as already gone (the app dropped it after a failed download)', async () => {
    const s = setup('sonarr', () => new Response('', { status: 404 }));
    await expect(s.writer.removeFromQueue(1077928865, { blocklist: false, search: false })).resolves.toBe(false);
    const ok = setup('sonarr', () => null);
    await expect(ok.writer.removeFromQueue(7, { blocklist: false, search: false })).resolves.toBe(true);
    const broken = setup('sonarr', () => new Response('', { status: 500 }));
    await expect(broken.writer.removeFromQueue(7, { blocklist: false, search: false })).rejects.toThrow('HTTP 500');
  });
});

describe('ArrWriter manual import', () => {
  it('manualImportCandidates asks by folder only and maps candidates', async () => {
    const s = setup('sonarr', () => sonarrHeld);
    const c = await s.writer.manualImportCandidates({ folder: '/data3/SABNZBD/held/x y' });
    expect(s.calls[0]?.path).toBe(`/api/v3/manualimport?folder=${encodeURIComponent('/data3/SABNZBD/held/x y')}&filterExistingFiles=false`);
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ titleId: 125, episodeIds: [10929], releaseGroup: 'BRIGTEST', rejections: [] });
    expect(c[0]?.quality).toEqual((sonarrHeld[0] as { quality: unknown }).quality);
    const r = setup('radarr', () => radarrHeld);
    expect((await r.writer.manualImportCandidates({ folder: '/f' }))[0]).toMatchObject({ titleId: 501, episodeIds: [] });
  });

  it('manualImportCandidates asks against a named title when given one (R49)', async () => {
    const s = setup('sonarr', () => sonarrHeld);
    await s.writer.manualImportCandidates({ folder: '/f', titleId: 125, season: 1 });
    await s.writer.manualImportCandidates({ folder: '/f', titleId: 125 });
    expect(s.calls.map((c) => c.path)).toEqual([
      '/api/v3/manualimport?folder=%2Ff&seriesId=125&seasonNumber=1&filterExistingFiles=false',
      '/api/v3/manualimport?folder=%2Ff&seriesId=125&filterExistingFiles=false',
    ]);
    const r = setup('radarr', () => radarrHeld);
    await r.writer.manualImportCandidates({ folder: '/f', titleId: 501, season: 3 });
    expect(r.calls[0]?.path).toBe('/api/v3/manualimport?folder=%2Ff&movieId=501&filterExistingFiles=false');
  });

  it('manualImport posts the P4 body for sonarr and radarr, then waits for the command', async () => {
    for (const [app, body] of [['sonarr', sonarrImportBody], ['radarr', radarrImportBody]] as const) {
      const f = body.files[0] as Record<string, unknown>;
      const states = ['started', 'completed'];
      const s = setup(app, (c) => (c.method === 'POST' ? { id: 5, status: 'queued' } : { id: 5, status: states.shift(), result: 'successful' }));
      await s.writer.manualImport([{
        path: f.path as string,
        titleId: (f.seriesId ?? f.movieId) as number,
        episodeIds: f.episodeIds as number[] | undefined,
        quality: f.quality, languages: f.languages, releaseGroup: f.releaseGroup as string, downloadId: f.downloadId as string,
      }]);
      expect(s.calls[0]).toEqual({ method: 'POST', path: '/api/v3/command', body });
      expect(s.calls.slice(1).map((c) => c.path)).toEqual(['/api/v3/command/5', '/api/v3/command/5']);
    }
    expect(radarrImportResult.status).toBe('completed');
  });

  it('manualImport leaves downloadId out for an untracked import', async () => {
    const f = sonarrUntracked.files[0] as Record<string, unknown>;
    const s = setup('sonarr', (c) => (c.method === 'POST' ? { id: 1 } : { status: 'completed', result: 'successful' }));
    await s.writer.manualImport([{ path: f.path as string, titleId: 125, episodeIds: [10930], quality: f.quality, languages: f.languages, releaseGroup: 'BRIGTEST' }]);
    expect(s.calls[0]?.body).toEqual(sonarrUntracked);
  });

  it('manualImport fails with a plain error when the command fails', async () => {
    const s = setup('radarr', (c) => (c.method === 'POST' ? { id: 1 } : { status: 'failed', message: 'secret upstream text' }));
    const err = await s.writer.manualImport([{ path: '/p', titleId: 1, quality: {}, languages: [], releaseGroup: '' }]).catch((e: Error) => e);
    expect((err as Error).message).toBe('radarr: import failed');
  });
});

describe('ArrWriter lookup and add', () => {
  it('lookup maps results and keeps the raw record', async () => {
    const s = setup('sonarr', () => [{ title: 'Show', year: 2001, tvdbId: 5, titleSlug: 'show', images: [] }, { noTitle: true }]);
    const r = await s.writer.lookup('show & co');
    expect(s.calls[0]?.path).toBe('/api/v3/series/lookup?term=show%20%26%20co');
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ title: 'Show', year: 2001, tvdbId: 5, tmdbId: null });
    const m = setup('radarr', () => [{ title: 'Movie', year: 0, tmdbId: 9 }]);
    expect((await m.writer.lookup('movie'))[0]).toMatchObject({ year: null, tmdbId: 9 });
    expect(m.calls[0]?.path).toBe('/api/v3/movie/lookup?term=movie');
  });

  it('addTitle sends searchForMissingEpisodes false / searchForMovie false', async () => {
    const o = { rootFolderPath: '/data/tv', qualityProfileId: 7 };
    const s = setup('sonarr', () => ({ id: 31 }));
    expect(await s.writer.addTitle({ title: 'Show', year: 2001, tvdbId: 5, tmdbId: null, raw: { title: 'Show', tvdbId: 5, titleSlug: 'show' } }, o)).toBe(31);
    expect(s.calls[0]).toMatchObject({ method: 'POST', path: '/api/v3/series' });
    expect(s.calls[0]?.body).toMatchObject({
      title: 'Show', tvdbId: 5, qualityProfileId: 7, rootFolderPath: '/data/tv', monitored: true,
      addOptions: { monitor: 'none', searchForMissingEpisodes: false },
    });
    const m = setup('radarr', () => ({ id: 32 }));
    expect(await m.writer.addTitle({ title: 'Movie', year: 2001, tvdbId: null, tmdbId: 9, raw: { title: 'Movie', tmdbId: 9 } }, o)).toBe(32);
    expect(m.calls[0]).toMatchObject({ method: 'POST', path: '/api/v3/movie' });
    expect(m.calls[0]?.body).toMatchObject({ monitored: true, qualityProfileId: 7, addOptions: { searchForMovie: false } });
  });

  it('episodes maps season, episode and absolute number', async () => {
    const s = setup('sonarr', () => [{ id: 1, seasonNumber: 1, episodeNumber: 2, absoluteEpisodeNumber: 14, title: 'Trigger Warning', runtime: 57 }, { id: 2, seasonNumber: 0, episodeNumber: 1, runtime: 0 }]);
    expect(await s.writer.episodes(125)).toEqual([
      { id: 1, season: 1, episode: 2, absolute: 14, title: 'Trigger Warning', runtimeMin: 57 }, { id: 2, season: 0, episode: 1, absolute: null, title: null, runtimeMin: null },
    ]);
    expect(s.calls[0]?.path).toBe('/api/v3/episode?seriesId=125');
  });

  it('title returns runtime and the original language name', async () => {
    const s = setup('radarr', () => ({ id: 1, runtime: 0, originalLanguage: { id: 8, name: 'Japanese' } }));
    expect(await s.writer.title(1)).toEqual({ runtimeMin: 0, originalLanguage: 'Japanese' });
    const n = setup('sonarr', () => ({ id: 1 }));
    expect(await n.writer.title(1)).toEqual({ runtimeMin: null, originalLanguage: null });
    expect(n.calls[0]?.path).toBe('/api/v3/series/1');
  });
});

describe('ArrWriter phase 4 writes allow-list', () => {
  it('writes refused when not allow-listed', async () => {
    const { writer, calls } = setup('radarr', () => ({ id: 1 }), new Set());
    await expect(writer.removeFromQueue(1, { blocklist: false, search: false })).rejects.toThrow('writes are off');
    await expect(writer.manualImport([{ path: '/p', titleId: 1, quality: {}, languages: [], releaseGroup: '' }])).rejects.toThrow('writes are off');
    await expect(writer.addTitle({ title: 'x', year: null, tvdbId: null, tmdbId: 1, raw: {} }, { rootFolderPath: '/r', qualityProfileId: 1 })).rejects.toThrow('writes are off');
    expect(calls).toHaveLength(0);
  });
});

// Release resources as Sonarr/Radarr v3 document them (GET /api/v3/release). Not yet captured from the copies: they
// have no indexer until the fake indexer is added (Task 13 checks these fields against the real answers).
const releaseResource = (over: Record<string, unknown> = {}) => ({
  guid: 'http://fake-indexer:8000/details/abc', indexerId: 3, indexer: 'brigarr-fake-indexer', title: 'Lo.2009.1080p.WEB-DL.AAC2.0.H.264-BRIGTEST',
  age: 3, ageHours: 75.2, ageMinutes: 4512, size: 2_254_857_830,
  quality: { quality: { id: 3, name: 'WEBDL-1080p', source: 'webdl', resolution: 1080 }, revision: { version: 1 } },
  qualityWeight: 1601,
  languages: [{ id: 1, name: 'English' }],
  customFormatScore: 1000, customFormats: [{ id: 2, name: 'Brigarr English 1080p' }],
  releaseGroup: 'BRIGTEST', rejected: false, rejections: [], downloadAllowed: true,
  downloadUrl: 'http://fake-indexer:8000/nzb/Lo.nzb?apikey=secret-url-key', magnetUrl: 'magnet:?xt=urn:btih:x', infoUrl: 'http://fake-indexer:8000/info',
  protocol: 'usenet',
  ...over,
});

describe('ArrWriter releases', () => {
  it('a Sonarr release names its show and episodes the way the copies answer (mappedSeriesId / mappedEpisodeInfo, Task 13 live)', async () => {
    const { writer: w } = setup('sonarr', () => [{
      guid: 'g', indexerId: 4, indexer: 'fake', title: 'X', age: 800, size: 1, quality: { quality: { name: 'HDTV-1080p' } }, qualityWeight: 701,
      languages: [{ name: 'Japanese' }], customFormatScore: 10, customFormats: [], releaseGroup: null, rejected: false, rejections: [], downloadAllowed: true,
      seriesId: null, episodeIds: null, mappedSeriesId: 191, mappedEpisodeInfo: [{ id: 16395, seasonNumber: 1, episodeNumber: 1 }],
    }]);
    const [r] = await w.releases({ titleId: 191, episodeId: 16395 });
    expect(r).toMatchObject({ seriesId: 191, episodeIds: [16395] });
  });

  it('releases maps age, quality, languages, score, rejections (sonarr episode and radarr movie)', async () => {
    const r = setup('radarr', () => [
      releaseResource(),
      releaseResource({
        guid: 'g2', indexerId: 4, indexer: 'other', title: 'Lo.2009.JAPANESE.720p.WEB-DL-GRP', age: 40, size: 1_000_000_000,
        quality: { quality: { name: 'WEBDL-720p', resolution: 720 } }, qualityWeight: undefined,
        languages: [{ id: 8, name: 'Japanese' }, { id: 1, name: 'English' }], customFormatScore: -10000,
        customFormats: [{ name: 'Not English' }, { name: 'x' }], releaseGroup: '', rejected: true,
        rejections: ['Not English', { reason: 'Size too small', type: 'permanent' }], downloadAllowed: true,
      }),
      releaseResource({ guid: 'g3', downloadAllowed: false }),
      { title: 'no guid' },
    ]);
    const out = await r.writer.releases({ titleId: 420 });
    expect(r.calls.map((c) => [c.method, c.path])).toEqual([['GET', '/api/v3/release?movieId=420']]);
    expect(out).toEqual([
      {
        guid: 'http://fake-indexer:8000/details/abc', indexerId: 3, indexer: 'brigarr-fake-indexer', title: 'Lo.2009.1080p.WEB-DL.AAC2.0.H.264-BRIGTEST',
        ageDays: 3, sizeBytes: 2_254_857_830, quality: 'WEBDL-1080p', languages: ['English'], score: 1000, formats: ['Brigarr English 1080p'],
        releaseGroup: 'BRIGTEST', allowed: true, rejections: [], qualityWeight: 1601, seriesId: null, episodeIds: [],
      },
      {
        guid: 'g2', indexerId: 4, indexer: 'other', title: 'Lo.2009.JAPANESE.720p.WEB-DL-GRP', ageDays: 40, sizeBytes: 1_000_000_000,
        quality: 'WEBDL-720p', languages: ['Japanese', 'English'], score: -10000, formats: ['Not English', 'x'], releaseGroup: null,
        allowed: false, rejections: ['Not English', 'Size too small'], qualityWeight: null, seriesId: null, episodeIds: [],
      },
      expect.objectContaining({ guid: 'g3', allowed: false }),
    ]);
    // Download links (and anything carrying an indexer key) never leave the client.
    expect(JSON.stringify(out)).not.toMatch(/downloadUrl|magnet|secret-url-key|infoUrl/);

    const s = setup('sonarr', () => [releaseResource({ title: 'Hellsing.Ultimate.Abridged.S01E01.1080p.WEB-DL-BRIGTEST', seriesId: 125, episodeIds: [9001, 'x'] })]);
    expect(await s.writer.releases({ titleId: 125, episodeId: 9001 })).toMatchObject([{ seriesId: 125, episodeIds: [9001] }]);
    expect(await s.writer.releases({ titleId: 125, season: 1 })).toHaveLength(1);
    await expect(s.writer.releases({ titleId: 125 })).rejects.toThrow('a season or an episode is needed');
    expect(s.calls.map((c) => c.path)).toEqual(['/api/v3/release?episodeId=9001', '/api/v3/release?seriesId=125&seasonNumber=1']);
  });

  it('releases refuses a non-list answer with a fixed error', async () => {
    const r = setup('radarr', () => ({ message: 'upstream text' }));
    await expect(r.writer.releases({ titleId: 1 })).rejects.toThrow(/^radarr: invalid JSON$/);
  });

  it('grab posts guid + indexerId and is refused when not allow-listed', async () => {
    const r = setup('radarr', () => ({ guid: 'g1' }));
    await r.writer.grab({ guid: 'g1', indexerId: 3 });
    expect(r.calls).toEqual([{ method: 'POST', path: '/api/v3/release', body: { guid: 'g1', indexerId: 3 } }]);
    const off = setup('sonarr', () => ({}), new Set());
    await expect(off.writer.grab({ guid: 'g1', indexerId: 3 })).rejects.toThrow('writes are off');
    expect(off.calls).toHaveLength(0);
  });
});

// Phase 5 shapes as the copies answered them on 2026-11-25 (proofs Q1–Q4 in the phase 5 execution record).
describe('ArrWriter phase 5 (problems)', () => {
  it('files lists episode files and movie files with path and size', async () => {
    const s = setup('sonarr', () => [{ id: 1809, path: '/data/x/S01E01.mkv', size: 1097781931, seriesId: 48 }]);
    expect(await s.writer.files(48)).toEqual([{ id: 1809, path: '/data/x/S01E01.mkv', bytes: 1097781931 }]);
    expect(s.calls[0]!.path).toBe('/api/v3/episodefile?seriesId=48');
    const r = setup('radarr', () => [{ id: 1408, path: '/data/m/a.mkv', size: 3403077327 }]);
    expect(await r.writer.files(3)).toEqual([{ id: 1408, path: '/data/m/a.mkv', bytes: 3403077327 }]);
    expect(r.calls[0]!.path).toBe('/api/v3/moviefile?movieId=3');
  });

  it('deleteFiles uses each app bulk call', async () => {
    const s = setup('sonarr', () => ({}));
    await s.writer.deleteFiles([1812, 1811]);
    expect(s.calls).toEqual([{ method: 'DELETE', path: '/api/v3/episodefile/bulk', body: { episodeFileIds: [1812, 1811] } }]);
    const r = setup('radarr', () => ({}));
    await r.writer.deleteFiles([1408]);
    expect(r.calls).toEqual([{ method: 'DELETE', path: '/api/v3/moviefile/bulk', body: { movieFileIds: [1408] } }]);
  });

  it('deleteFiles with no ids does nothing', async () => {
    const s = setup('sonarr', () => ({}));
    await s.writer.deleteFiles([]);
    expect(s.calls).toHaveLength(0);
  });

  it('removeTitle sends deleteFiles=false and the exclusion flag', async () => {
    const s = setup('sonarr', () => null);
    await s.writer.removeTitle(48, { exclude: true });
    expect(s.calls).toEqual([{ method: 'DELETE', path: '/api/v3/series/48?deleteFiles=false&addImportListExclusion=true', body: undefined }]);
    const r = setup('radarr', () => null);
    await r.writer.removeTitle(3, { exclude: false });
    expect(r.calls).toEqual([{ method: 'DELETE', path: '/api/v3/movie/3?deleteFiles=false&addImportExclusion=false', body: undefined }]);
    expect([...s.calls, ...r.calls].some((c) => c.path.includes('deleteFiles=true'))).toBe(false);
  });

  it('repoint puts the whole title back with the new path and moveFiles=false', async () => {
    const s = setup('sonarr', (c) => (c.method === 'GET' ? { id: 48, title: 'Man vs. Baby', path: '/data/old', monitored: true } : { id: 48 }));
    await s.writer.repoint(48, '/data3/new');
    expect(s.calls[1]).toEqual({ method: 'PUT', path: '/api/v3/series/48?moveFiles=false', body: { id: 48, title: 'Man vs. Baby', path: '/data3/new', monitored: true } });
  });

  it('rescan asks the app and waits for the command', async () => {
    let polls = 0;
    const r = setup('radarr', (c) => {
      if (c.method === 'POST') return { id: 9 };
      polls++;
      return { id: 9, status: polls < 2 ? 'started' : 'completed' };
    });
    await r.writer.rescan(3);
    expect(r.calls[0]).toEqual({ method: 'POST', path: '/api/v3/command', body: { name: 'RescanMovie', movieId: 3 } });
    expect(r.calls.at(-1)!.path).toBe('/api/v3/command/9');
    const s = setup('sonarr', (c) => (c.method === 'POST' ? { id: 2 } : { id: 2, status: 'completed' }));
    await s.writer.rescan(48);
    expect(s.calls[0]!.body).toEqual({ name: 'RescanSeries', seriesId: 48 });
  });

  it('phase 5 writes refused when not allow-listed', async () => {
    const { writer, calls } = setup('sonarr', () => ({ id: 1 }), new Set());
    await expect(writer.removeTitle(1, { exclude: true })).rejects.toThrow('writes are off');
    await expect(writer.deleteFiles([1])).rejects.toThrow('writes are off');
    await expect(writer.rescan(1)).rejects.toThrow('writes are off');
    expect(calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
  });
});

describe('ArrWriter.addTitleAt (phase 5)', () => {
  it('adds a looked-up title at an exact folder, without a search', async () => {
    const r = setup('radarr', () => ({ id: 77 }));
    const id = await r.writer.addTitleAt({ title: 'Akira', year: 1988, tvdbId: null, tmdbId: 149, raw: { title: 'Akira', tmdbId: 149, folder: 'Akira (1988)' } }, { path: '/data/Media-Server/Anime/Akira (1988)', qualityProfileId: 9 });
    expect(id).toBe(77);
    expect(r.calls[0]).toEqual({
      method: 'POST', path: '/api/v3/movie',
      body: { title: 'Akira', tmdbId: 149, folder: 'Akira (1988)', qualityProfileId: 9, path: '/data/Media-Server/Anime/Akira (1988)', rootFolderPath: '/data/Media-Server/Anime', monitored: true, addOptions: { monitor: 'movieOnly', searchForMovie: false } },
    });
  });
});

describe('ArrWriter phase 6b (requests)', () => {
  const lookupShow = { title: 'Bluey', year: 2018, tvdbId: 353546, tmdbId: 82728, raw: { title: 'Bluey', tvdbId: 353546, seasons: [{ seasonNumber: 0, monitored: true }, { seasonNumber: 1, monitored: true }, { seasonNumber: 2, monitored: true }, { seasonNumber: 3, monitored: true }] } };

  it('addRequested turns search on and monitors only the requested seasons', async () => {
    const s = setup('sonarr', () => ({ id: 9 }));
    expect(await s.writer.addRequested(lookupShow, { rootFolderPath: '/data3/Media-Server/Kids/Shows', qualityProfileId: 4, seasons: [2] })).toBe(9);
    const b = s.calls[0]!.body as Record<string, unknown>;
    expect(b.seasons).toEqual([{ seasonNumber: 0, monitored: false }, { seasonNumber: 1, monitored: false }, { seasonNumber: 2, monitored: true }, { seasonNumber: 3, monitored: false }]);
    // 'none' would unmonitor every season after the add (Sonarr v4); 'skip' keeps the season flags we send.
    expect(b.addOptions).toEqual({ monitor: 'skip', searchForMissingEpisodes: true, searchForCutoffUnmetEpisodes: false });
    expect(b.monitorNewItems).toBe('none');
    expect(b.seasonFolder).toBe(true);
    expect(b.monitored).toBe(true);
  });

  it("'all' monitors every season but specials, and new seasons", async () => {
    const s = setup('sonarr', () => ({ id: 9 }));
    await s.writer.addRequested(lookupShow, { rootFolderPath: '/r', qualityProfileId: 4, seasons: 'all' });
    const b = s.calls[0]!.body as Record<string, unknown>;
    expect((b.seasons as { monitored: boolean }[]).map((x) => x.monitored)).toEqual([false, true, true, true]);
    expect(b.monitorNewItems).toBe('all');
  });

  it('addRequested for a movie searches on add', async () => {
    const r = setup('radarr', () => ({ id: 5 }));
    await r.writer.addRequested({ title: 'Lo', year: 2009, tvdbId: null, tmdbId: 1, raw: { title: 'Lo' } }, { rootFolderPath: '/r', qualityProfileId: 7 });
    expect((r.calls[0]!.body as Record<string, unknown>).addOptions).toEqual({ monitor: 'movieOnly', searchForMovie: true });
  });

  it('monitorSeasons never unmonitors', async () => {
    const s = setup('sonarr', (c) => (c.method === 'GET' ? { id: 3, monitored: false, monitorNewItems: 'none', seasons: [{ seasonNumber: 1, monitored: true }, { seasonNumber: 2, monitored: false }, { seasonNumber: 3, monitored: false }] } : { id: 3 }));
    await s.writer.monitorSeasons(3, [2]);
    expect(s.calls[1]).toMatchObject({ method: 'PUT', path: '/api/v3/series/3?moveFiles=false' });
    const b = s.calls[1]!.body as Record<string, unknown>;
    expect((b.seasons as { monitored: boolean }[]).map((x) => x.monitored)).toEqual([true, true, false]);
    expect(b.monitored).toBe(true);
  });

  it('searchTitle sends SeasonSearch per season, MoviesSearch for movies', async () => {
    const s = setup('sonarr', () => ({ id: 1 }));
    await s.writer.searchTitle(3, [1, 2]);
    expect(s.calls.map((c) => c.body)).toEqual([{ name: 'SeasonSearch', seriesId: 3, seasonNumber: 1 }, { name: 'SeasonSearch', seriesId: 3, seasonNumber: 2 }]);
    const s2 = setup('sonarr', () => ({ id: 1 }));
    await s2.writer.searchTitle(3);
    expect(s2.calls[0]!.body).toEqual({ name: 'SeriesSearch', seriesId: 3 });
    const r = setup('radarr', () => ({ id: 1 }));
    await r.writer.searchTitle(5);
    expect(r.calls[0]!.body).toEqual({ name: 'MoviesSearch', movieIds: [5] });
  });

  it('seasonsOf reads aired and on-disk counts', async () => {
    const s = setup('sonarr', () => ({ id: 3, seasons: [{ seasonNumber: 1, monitored: true, statistics: { episodeCount: 10, episodeFileCount: 4, totalEpisodeCount: 12 } }] }));
    expect(await s.writer.seasonsOf(3)).toEqual([{ season: 1, monitored: true, aired: 10, onDisk: 4 }]);
  });

  it('phase 6b writes refused without WRITE_HOSTS', async () => {
    const { writer, calls } = setup('sonarr', () => ({ id: 1 }), new Set());
    await expect(writer.addRequested(lookupShow, { rootFolderPath: '/r', qualityProfileId: 1, seasons: 'all' })).rejects.toThrow('writes are off');
    await expect(writer.searchTitle(1)).rejects.toThrow('writes are off');
    expect(calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
  });
});

describe('ArrWriter phase 6b tracking', () => {
  it('queue items carry size, bytes left and time left', async () => {
    const s = setup('radarr', () => ({ totalRecords: 1, records: [{ id: 1, movieId: 5, downloadId: 'D', title: 'Lo', trackedDownloadState: 'downloading', trackedDownloadStatus: 'ok', size: 1000, sizeleft: 250, timeleft: '1.02:03:04' }] }));
    const [q] = await s.writer.queue();
    expect(q).toMatchObject({ sizeBytes: 1000, leftBytes: 250, etaSec: 93784 });
    const t = setup('radarr', () => ({ totalRecords: 1, records: [{ id: 1, movieId: 5, title: 'Lo', size: 0, sizeleft: 0, timeleft: '00:00:00' }] }));
    expect((await t.writer.queue())[0]).toMatchObject({ sizeBytes: 0, leftBytes: 0, etaSec: null });
  });

  it('released tells whether a movie is out', async () => {
    expect(await setup('radarr', () => ({ id: 5, status: 'released' })).writer.released(5)).toBe(true);
    expect(await setup('radarr', () => ({ id: 5, status: 'announced' })).writer.released(5)).toBe(false);
    expect(await setup('radarr', () => ({ id: 5, status: 'inCinemas', isAvailable: true })).writer.released(5)).toBe(true);
  });
});

describe('ArrWriter download client (wizard)', () => {
  const schema = [{ implementation: 'Sabnzbd', configContract: 'SabnzbdSettings', protocol: 'usenet', fields: [
    { name: 'host', value: 'localhost' }, { name: 'port', value: 8080 }, { name: 'useSsl', value: false }, { name: 'urlBase', value: '' },
    { name: 'apiKey', value: '' }, { name: 'username', value: '' }, { name: 'password', value: '' }, { name: 'tvCategory', value: 'tv' },
    { name: 'recentTvPriority', value: 0 }, { name: 'olderTvPriority', value: 0 },
  ] }, { implementation: 'NzbGet', fields: [] }];

  it('addSabClient fills the SABnzbd schema and posts it', async () => {
    const { writer, calls } = setup('sonarr', (c) => {
      if (c.path === '/api/v3/downloadclient/schema') return schema;
      if (c.method === 'POST' && c.path === '/api/v3/downloadclient') return { id: 4 };
      throw new Error(`unexpected ${c.method} ${c.path}`);
    });
    expect(await writer.addSabClient({ host: 'sabnzbd', port: 8080, apiKey: 'sab-key-999', category: 'shows' })).toEqual({ id: 4 });
    const body = calls.find((c) => c.method === 'POST')!.body as { name: string; enable: boolean; removeCompletedDownloads: boolean; fields: { name: string; value: unknown }[] };
    const f = Object.fromEntries(body.fields.map((x) => [x.name, x.value]));
    expect(f).toMatchObject({ host: 'sabnzbd', port: 8080, apiKey: 'sab-key-999', tvCategory: 'shows', recentTvPriority: -100, olderTvPriority: -100 });
    expect(body).toMatchObject({ name: 'SABnzbd', enable: true, removeCompletedDownloads: true, removeFailedDownloads: true });
  });

  it('addSabClient never puts the key in an error message', async () => {
    const { writer } = setup('radarr', (c) => {
      if (c.path === '/api/v3/downloadclient/schema') return [{ ...schema[0], fields: [...schema[0]!.fields.filter((x) => !x.name.includes('Tv')), { name: 'movieCategory', value: '' }] }];
      return new Response('bad key sab-key-999', { status: 400 });
    });
    await expect(writer.addSabClient({ host: 'sabnzbd', port: 8080, apiKey: 'sab-key-999', category: 'movies' })).rejects.toThrow();
    await writer.addSabClient({ host: 'sabnzbd', port: 8080, apiKey: 'sab-key-999', category: 'movies' }).catch((e: Error) => expect(e.message).not.toContain('sab-key-999'));
  });

  const mbSchema = (events: string[]) => [{ implementation: 'MediaBrowser', configContract: 'MediaBrowserSettings', ...Object.fromEntries(events.map((e) => [e, false])), fields: [
    { name: 'host' }, { name: 'port', value: 8096 }, { name: 'useSsl', value: false }, { name: 'urlBase' }, { name: 'apiKey' },
    { name: 'notify', value: false }, { name: 'updateLibrary', value: true }, { name: 'mapFrom' }, { name: 'mapTo' },
  ] }, { implementation: 'Discord', fields: [] }];

  it('addJellyfinConnect fills the MediaBrowser schema: library update on imports, renames and deletes the app offers', async () => {
    const { writer, calls } = setup('radarr', (c) => {
      if (c.path === '/api/v3/notification/schema') return mbSchema(['onGrab', 'onDownload', 'onUpgrade', 'onRename', 'onMovieAdded', 'onMovieDelete', 'onMovieFileDelete', 'onMovieFileDeleteForUpgrade', 'onHealthIssue']);
      if (c.method === 'POST' && c.path === '/api/v3/notification') return { id: 7 };
      throw new Error(`unexpected ${c.method} ${c.path}`);
    });
    expect(await writer.addJellyfinConnect({ host: 'jellyfin', port: 8096, apiKey: 'jf-key-777' })).toEqual({ id: 7 });
    const body = calls.find((c) => c.method === 'POST')!.body as Record<string, unknown> & { fields: { name: string; value: unknown }[] };
    expect(Object.fromEntries(body.fields.map((x) => [x.name, x.value]))).toMatchObject({ host: 'jellyfin', port: 8096, useSsl: false, apiKey: 'jf-key-777', notify: false, updateLibrary: true });
    expect(body).toMatchObject({ name: 'Jellyfin', implementation: 'MediaBrowser', onDownload: true, onUpgrade: true, onRename: true, onMovieDelete: true, onMovieFileDelete: true, onMovieFileDeleteForUpgrade: true, onGrab: false, onMovieAdded: false, onHealthIssue: false });
    expect(body).not.toHaveProperty('onSeriesDelete'); // only events this app's schema has
  });

  it('addJellyfinConnect (Sonarr) also updates on a finished import; the key never shows in an error', async () => {
    const { writer, calls } = setup('sonarr', (c) => {
      if (c.path === '/api/v3/notification/schema') return mbSchema(['onDownload', 'onUpgrade', 'onImportComplete', 'onRename', 'onSeriesDelete', 'onEpisodeFileDelete', 'onEpisodeFileDeleteForUpgrade']);
      return new Response('bad key jf-key-777', { status: 400 });
    });
    const e = await writer.addJellyfinConnect({ host: 'jellyfin', port: 8096, apiKey: 'jf-key-777' }).catch((x: Error) => x);
    expect(e).toBeInstanceOf(Error);
    expect((e as Error).message).not.toContain('jf-key-777');
    expect(calls.find((c) => c.method === 'POST')!.body).toMatchObject({ onImportComplete: true, onSeriesDelete: true, onEpisodeFileDelete: true });
  });

  it('jellyfinConnects lists the MediaBrowser connections (host) and nothing else', async () => {
    const { writer } = setup('sonarr', (c) => {
      if (c.path === '/api/v3/notification') return [
        { id: 1, name: 'Jellyfin', implementation: 'MediaBrowser', fields: [{ name: 'host', value: 'jellyfin' }] },
        { id: 2, name: 'Discord', implementation: 'Discord', fields: [] },
      ];
      throw new Error(`unexpected ${c.method} ${c.path}`);
    });
    expect(await writer.jellyfinConnects()).toEqual([{ id: 1, host: 'jellyfin' }]);
  });

  it('downloadClients lists name, host and port; completed handling turns on', async () => {
    const { writer, calls } = setup('sonarr', (c) => {
      if (c.path === '/api/v3/downloadclient') return [{ id: 2, name: 'SABnzbd', fields: [{ name: 'host', value: 'sabnzbd' }, { name: 'port', value: 8080 }] }];
      if (c.method === 'GET' && c.path === '/api/v3/config/downloadclient') return { id: 1, enableCompletedDownloadHandling: false, autoRedownloadFailed: false };
      if (c.method === 'PUT') return {};
      throw new Error(`unexpected ${c.method} ${c.path}`);
    });
    expect(await writer.downloadClients()).toEqual([{ id: 2, name: 'SABnzbd', host: 'sabnzbd', port: 8080 }]);
    await writer.setCompletedDownloadHandling(true);
    expect(calls.find((c) => c.method === 'PUT')).toMatchObject({ path: '/api/v3/config/downloadclient/1', body: { id: 1, enableCompletedDownloadHandling: true, autoRedownloadFailed: true } });
  });
});

describe('ArrWriter show page reads', () => {
  const ginger = {
    id: 243, title: 'As Told By Ginger', year: 2000, status: 'ended', network: 'Nickelodeon', runtime: 25, certification: 'TV-Y7',
    overview: 'Ginger…', path: '/data2/Kids/As Told By Ginger', qualityProfileId: 7, monitored: true,
    statistics: { sizeOnDisk: 20e9 },
    images: [{ coverType: 'banner', remoteUrl: 'https://img/b.jpg' }, { coverType: 'poster', remoteUrl: 'https://img/p.jpg' }],
    seasons: [
      { seasonNumber: 0, monitored: false, statistics: { episodeCount: 0, episodeFileCount: 1, totalEpisodeCount: 1, sizeOnDisk: 1e8 } },
      { seasonNumber: 1, monitored: true, statistics: { episodeCount: 20, episodeFileCount: 20, totalEpisodeCount: 20, sizeOnDisk: 4e9 } },
    ],
  };

  it('series maps the header and seasons', async () => {
    const s = setup('sonarr', () => ginger);
    expect(await s.writer.series(243)).toEqual({
      id: 243, title: 'As Told By Ginger', year: 2000, status: 'ended', network: 'Nickelodeon', runtimeMin: 25, certification: 'TV-Y7',
      overview: 'Ginger…', path: '/data2/Kids/As Told By Ginger', qualityProfileId: 7, monitored: true, sizeBytes: 20e9,
      posterRemoteUrl: 'https://img/p.jpg',
      seasons: [
        { season: 0, monitored: false, aired: 0, onDisk: 1, total: 1, sizeBytes: 1e8 },
        { season: 1, monitored: true, aired: 20, onDisk: 20, total: 20, sizeBytes: 4e9 },
      ],
    });
    expect(s.calls[0]).toMatchObject({ method: 'GET', path: '/api/v3/series/243' });
  });

  it('series is null when Sonarr answers 404', async () => {
    const s = setup('sonarr', () => new Response('{"message":"NotFound"}', { status: 404 }));
    expect(await s.writer.series(9)).toBeNull();
  });

  it('episodeList turns episodeFileId 0 into null', async () => {
    const s = setup('sonarr', () => [
      { id: 1, seasonNumber: 1, episodeNumber: 1, title: 'Ginger the Juvey', airDateUtc: '2000-10-25T00:00:00Z', monitored: true, hasFile: true, episodeFileId: 5, overview: 'o' },
      { id: 2, seasonNumber: 1, episodeNumber: 2, monitored: false, hasFile: false, episodeFileId: 0 },
    ]);
    expect(await s.writer.episodeList(243)).toEqual([
      { id: 1, season: 1, episode: 1, title: 'Ginger the Juvey', airDateUtc: '2000-10-25T00:00:00Z', monitored: true, hasFile: true, episodeFileId: 5, overview: 'o' },
      { id: 2, season: 1, episode: 2, title: null, airDateUtc: null, monitored: false, hasFile: false, episodeFileId: null, overview: null },
    ]);
    expect(s.calls[0]!.path).toBe('/api/v3/episode?seriesId=243');
  });

  it('episodeFiles maps quality and media info', async () => {
    const s = setup('sonarr', () => [{
      id: 13044, relativePath: 'Season 1/x.mp4', path: '/d/Season 1/x.mp4', size: 6e8, releaseGroup: 'AndreMor',
      quality: { quality: { name: 'WEBDL-480p' } },
      mediaInfo: { resolution: '768x576', videoCodec: 'x264', audioLanguages: 'English/Spanish', subtitles: 'English' },
    }]);
    expect(await s.writer.episodeFiles(243)).toEqual([{
      id: 13044, relativePath: 'Season 1/x.mp4', path: '/d/Season 1/x.mp4', sizeBytes: 6e8, quality: 'WEBDL-480p', resolution: '768x576',
      videoCodec: 'x264', audio: ['English', 'Spanish'], subtitles: ['English'], releaseGroup: 'AndreMor', episodeIds: [],
    }]);
    expect(s.calls[0]!.path).toBe('/api/v3/episodefile?seriesId=243');
  });

  it('episodeHistory maps a failed download with its reason', async () => {
    const s = setup('sonarr', () => ({ records: [
      { date: '2026-12-09T07:33:00Z', eventType: 'downloadFailed', sourceTitle: 'As.Told.By.Ginger.S01…', quality: { quality: { name: 'HDTV-1080p' } }, data: { message: 'Repair failed, not enough repair blocks (14 short)' } },
      { date: '2026-12-09T07:24:00Z', eventType: 'downloadFolderImported', sourceTitle: 'x', data: {} },
      { date: '2026-12-09T07:20:00Z', eventType: 'seriesFolderImported', data: {} },
    ] }));
    expect(await s.writer.episodeHistory(18657)).toEqual([
      { at: '2026-12-09T07:33:00Z', kind: 'failed', sourceTitle: 'As.Told.By.Ginger.S01…', quality: 'HDTV-1080p', message: 'Repair failed, not enough repair blocks (14 short)' },
      { at: '2026-12-09T07:24:00Z', kind: 'imported', sourceTitle: 'x', quality: null, message: null },
      { at: '2026-12-09T07:20:00Z', kind: 'other', sourceTitle: null, quality: null, message: null },
    ]);
    expect(s.calls[0]!.path).toBe('/api/v3/history?episodeId=18657&pageSize=50&sortKey=date&sortDirection=descending');
  });

  it('commandState maps Sonarr states', async () => {
    const st = (status: string, message?: string) => setup('sonarr', () => ({ id: 5, status, ...(message ? { message } : {}) }));
    expect(await st('queued').writer.commandState(5)).toEqual({ id: 5, state: 'queued', message: null });
    expect(await st('started').writer.commandState(5)).toEqual({ id: 5, state: 'running', message: null });
    expect(await st('completed', 'Completed').writer.commandState(5)).toEqual({ id: 5, state: 'done', message: 'Completed' });
    expect(await st('aborted', 'Stopped').writer.commandState(5)).toEqual({ id: 5, state: 'failed', message: 'Stopped' });
  });

  it('every show read is Sonarr-only', async () => {
    const r = setup('radarr', () => ({}));
    await expect(r.writer.series(1)).rejects.toThrow('shows are a Sonarr call');
    await expect(r.writer.episodeList(1)).rejects.toThrow('shows are a Sonarr call');
    await expect(r.writer.episodeFiles(1)).rejects.toThrow('shows are a Sonarr call');
    await expect(r.writer.episodeHistory(1)).rejects.toThrow('shows are a Sonarr call');
    expect(r.calls).toHaveLength(0);
  });
});

describe('ArrWriter show page writes', () => {
  const series = { id: 3, monitored: true, seasons: [{ seasonNumber: 1, monitored: true }, { seasonNumber: 2, monitored: true }] };

  it('setSeasonMonitored flips only that season', async () => {
    const s = setup('sonarr', (c) => (c.method === 'GET' ? series : { id: 3 }));
    await s.writer.setSeasonMonitored(3, 2, false);
    expect(s.calls[1]).toMatchObject({ method: 'PUT', path: '/api/v3/series/3?moveFiles=false' });
    const b = s.calls[1]!.body as { monitored: boolean; seasons: { monitored: boolean }[] };
    expect(b.seasons.map((x) => x.monitored)).toEqual([true, false]);
    expect(b.monitored).toBe(true);
  });

  it('setSeriesMonitored flips only the series', async () => {
    const s = setup('sonarr', (c) => (c.method === 'GET' ? series : { id: 3 }));
    await s.writer.setSeriesMonitored(3, false);
    const b = s.calls[1]!.body as { monitored: boolean; seasons: { monitored: boolean }[] };
    expect(b.monitored).toBe(false);
    expect(b.seasons.map((x) => x.monitored)).toEqual([true, true]);
  });

  it('setEpisodesMonitored sends the ids; more than 500 throws before any call', async () => {
    const s = setup('sonarr', () => null);
    await s.writer.setEpisodesMonitored([1, 2], true);
    expect(s.calls[0]).toEqual({ method: 'PUT', path: '/api/v3/episode/monitor', body: { episodeIds: [1, 2], monitored: true } });
    const t = setup('sonarr', () => null);
    await expect(t.writer.setEpisodesMonitored(Array.from({ length: 501 }, (_, i) => i + 1), true)).rejects.toThrow();
    expect(t.calls).toHaveLength(0);
  });

  it('startCommand returns the command id and throws without one', async () => {
    const s = setup('sonarr', () => ({ id: 77 }));
    expect(await s.writer.startCommand({ name: 'EpisodeSearch', episodeIds: [4] })).toBe(77);
    expect(s.calls[0]).toEqual({ method: 'POST', path: '/api/v3/command', body: { name: 'EpisodeSearch', episodeIds: [4] } });
    const t = setup('sonarr', () => ({}));
    await expect(t.writer.startCommand({ name: 'RefreshSeries', seriesId: 3 })).rejects.toThrow('command not accepted');
  });

  it('show writes are Sonarr-only and refused when writes are off', async () => {
    const r = setup('radarr', () => ({ id: 1 }));
    await expect(r.writer.startCommand({ name: 'RefreshSeries', seriesId: 1 })).rejects.toThrow('shows are a Sonarr call');
    const off = setup('sonarr', (c) => (c.method === 'GET' ? series : { id: 1 }), new Set());
    await expect(off.writer.setSeriesMonitored(3, false)).rejects.toThrow('writes are off');
    await expect(off.writer.setSeasonMonitored(3, 1, false)).rejects.toThrow('writes are off');
    await expect(off.writer.setEpisodesMonitored([1], false)).rejects.toThrow('writes are off');
    await expect(off.writer.startCommand({ name: 'SeriesSearch', seriesId: 3 })).rejects.toThrow('writes are off');
    expect(off.calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
  });
});

describe('ArrWriter movie page', () => {
  const lo = {
    id: 5, title: 'Lo', year: 2019, status: 'released', studio: 'A24', runtime: 101, certification: 'PG-13', overview: 'o',
    path: '/data3/Movies/Lo (2019)', qualityProfileId: 4, monitored: true, sizeOnDisk: 2e9, isAvailable: true,
    images: [{ coverType: 'poster', remoteUrl: 'https://img/p.jpg' }],
    movieFile: {
      id: 77, relativePath: 'Lo.mkv', path: '/data3/Movies/Lo (2019)/Lo.mkv', size: 2e9, releaseGroup: 'BRIGTEST',
      quality: { quality: { name: 'WEBDL-1080p' } }, mediaInfo: { resolution: '1920x1080', videoCodec: 'x265', audioLanguages: 'English / French', subtitles: 'English' },
    },
  };

  it('movie maps the header and the embedded file', async () => {
    const s = setup('radarr', () => lo);
    expect(await s.writer.movie(5)).toEqual({
      id: 5, title: 'Lo', year: 2019, status: 'released', studio: 'A24', runtimeMin: 101, certification: 'PG-13', overview: 'o',
      path: '/data3/Movies/Lo (2019)', qualityProfileId: 4, monitored: true, sizeBytes: 2e9, isAvailable: true, posterRemoteUrl: 'https://img/p.jpg',
      file: {
        id: 77, relativePath: 'Lo.mkv', path: '/data3/Movies/Lo (2019)/Lo.mkv', sizeBytes: 2e9, quality: 'WEBDL-1080p', resolution: '1920x1080',
        videoCodec: 'x265', audio: ['English', 'French'], subtitles: ['English'], releaseGroup: 'BRIGTEST',
      },
    });
    expect(s.calls[0]).toMatchObject({ method: 'GET', path: '/api/v3/movie/5' });
  });

  it('movie without a file has file null; 404 is null', async () => {
    const s = setup('radarr', () => ({ ...lo, movieFile: undefined, sizeOnDisk: 0 }));
    expect((await s.writer.movie(5))?.file).toBeNull();
    const g = setup('radarr', () => new Response('{"message":"NotFound"}', { status: 404 }));
    expect(await g.writer.movie(9)).toBeNull();
  });

  it('movieHistory maps Radarr events', async () => {
    const s = setup('radarr', () => [
      { date: '2026-12-09T07:00:00Z', eventType: 'downloadFailed', sourceTitle: 'Lo.2019', quality: { quality: { name: 'WEBDL-1080p' } }, data: { message: 'Repair failed' } },
      { date: '2026-12-08T07:00:00Z', eventType: 'movieFileDeleted', sourceTitle: 'Lo.old', data: { reason: 'Upgrade' } },
    ]);
    expect(await s.writer.movieHistory(5)).toEqual([
      { at: '2026-12-09T07:00:00Z', kind: 'failed', sourceTitle: 'Lo.2019', quality: 'WEBDL-1080p', message: 'Repair failed' },
      { at: '2026-12-08T07:00:00Z', kind: 'deleted', sourceTitle: 'Lo.old', quality: null, message: 'Upgrade' },
    ]);
    expect(s.calls[0]!.path).toBe('/api/v3/history/movie?movieId=5');
  });

  it('setMovieMonitored changes only monitored; commands return their id; commandState works on Radarr', async () => {
    const s = setup('radarr', (c) => (c.method === 'GET' && c.path === '/api/v3/movie/5' ? lo
      : c.method === 'POST' ? { id: 91 } : c.method === 'GET' ? { status: 'completed', message: 'Completed' } : {}));
    await s.writer.setMovieMonitored(5, false);
    const put = s.calls.find((c) => c.method === 'PUT')!;
    expect(put.path).toBe('/api/v3/movie/5?moveFiles=false');
    expect(put.body).toMatchObject({ id: 5, monitored: false, qualityProfileId: 4 });
    expect(await s.writer.startMovieCommand({ name: 'MoviesSearch', movieIds: [5] })).toBe(91);
    expect(s.calls.at(-1)).toMatchObject({ method: 'POST', path: '/api/v3/command', body: { name: 'MoviesSearch', movieIds: [5] } });
    expect(await s.writer.commandState(91)).toEqual({ id: 91, state: 'done', message: 'Completed' });
  });

  it('movie calls refuse Sonarr', async () => {
    const s = setup('sonarr', () => ({}));
    await expect(s.writer.movie(5)).rejects.toThrow('movies are a Radarr call');
    await expect(s.writer.setMovieMonitored(5, true)).rejects.toThrow('movies are a Radarr call');
    expect(s.calls).toEqual([]);
  });
});

describe('ArrWriter show page step 2', () => {
  const series = { id: 243, title: 'Ginger', path: '/d/G', monitored: true, monitorNewItems: 'all', qualityProfileId: 7, seriesType: 'standard', seasonFolder: true, tags: [3], seasons: [] };

  it('renamePreview maps what Sonarr would rename', async () => {
    const s = setup('sonarr', () => [{ seriesId: 243, seasonNumber: 1, episodeNumbers: [14, 15, 16], episodeFileId: 60, existingPath: 'Season 1/old.mp4', newPath: 'Season 1/New S01E14-E16.mp4' }]);
    expect(await s.writer.renamePreview(243)).toEqual([{ fileId: 60, season: 1, episodes: [14, 15, 16], existing: 'Season 1/old.mp4', renamed: 'Season 1/New S01E14-E16.mp4' }]);
    expect(s.calls[0]!.path).toBe('/api/v3/rename?seriesId=243');
  });

  it('deleteEpisodeFiles sends the bulk delete; more than 500 throws first', async () => {
    const s = setup('sonarr', () => ({}));
    await s.writer.deleteEpisodeFiles([60, 61]);
    expect(s.calls[0]).toMatchObject({ method: 'DELETE', path: '/api/v3/episodefile/bulk', body: { episodeFileIds: [60, 61] } });
    await expect(s.writer.deleteEpisodeFiles(Array.from({ length: 501 }, (_, i) => i + 1))).rejects.toThrow();
    expect(s.calls).toHaveLength(1);
  });

  it('seriesEdit reads the edit fields; editSeries changes only those', async () => {
    const s = setup('sonarr', (c) => (c.method === 'GET' ? series : {}));
    expect(await s.writer.seriesEdit(243)).toEqual({ monitored: true, monitorNewItems: 'all', qualityProfileId: 7, seriesType: 'standard', seasonFolder: true, tags: [3] });
    await s.writer.editSeries(243, { monitored: false, monitorNewItems: 'none', qualityProfileId: 8, seriesType: 'anime', seasonFolder: false, tags: [] });
    const put = s.calls.find((c) => c.method === 'PUT')!;
    expect(put.path).toBe('/api/v3/series/243?moveFiles=false');
    expect(put.body).toEqual({ ...series, monitored: false, monitorNewItems: 'none', qualityProfileId: 8, seriesType: 'anime', seasonFolder: false, tags: [] });
  });

  it('deleteSeries passes both choices; RenameFiles is a command', async () => {
    const s = setup('sonarr', (c) => (c.method === 'POST' ? { id: 5 } : {}));
    await s.writer.deleteSeries(243, true, false);
    expect(s.calls[0]).toMatchObject({ method: 'DELETE', path: '/api/v3/series/243?deleteFiles=true&addImportListExclusion=false' });
    expect(await s.writer.startCommand({ name: 'RenameFiles', seriesId: 243, files: [60] })).toBe(5);
  });

  it('seriesHistory labels each event with its episode, newest first', async () => {
    const s = setup('sonarr', () => [
      { date: '2026-12-08T07:00:00Z', eventType: 'grabbed', sourceTitle: 'a', episode: { seasonNumber: 1, episodeNumber: 4 } },
      { date: '2026-12-09T07:00:00Z', eventType: 'downloadFolderImported', sourceTitle: 'b', episode: { seasonNumber: 12, episodeNumber: 103 } },
      { date: '2026-12-07T07:00:00Z', eventType: 'seriesFolderImported', sourceTitle: null },
    ]);
    expect((await s.writer.seriesHistory(243)).map((e) => [e.kind, e.episode])).toEqual([['imported', 'S12E103'], ['grabbed', 'S01E04'], ['other', null]]);
    expect(s.calls[0]!.path).toBe('/api/v3/history/series?seriesId=243&includeEpisode=true');
  });

  it('seriesHistory labels by episodeId when Sonarr sends no episode (real Sonarr v4 does not)', async () => {
    const s = setup('sonarr', () => [{ date: '2026-12-09T07:00:00Z', eventType: 'downloadFailed', sourceTitle: 'x', episodeId: 18657, data: { message: 'Repair failed' } }]);
    const labels = new Map([[18657, 'S01E14']]);
    expect(await s.writer.seriesHistory(243, labels)).toEqual([{ at: '2026-12-09T07:00:00Z', kind: 'failed', sourceTitle: 'x', quality: null, message: 'Repair failed', episode: 'S01E14' }]);
  });

  it('step 2 calls refuse Radarr', async () => {
    const r = setup('radarr', () => ({}));
    await expect(r.writer.deleteSeries(1, false, false)).rejects.toThrow('shows are a Sonarr call');
    await expect(r.writer.deleteEpisodeFiles([1])).rejects.toThrow('shows are a Sonarr call');
    expect(r.calls).toEqual([]);
  });
});
