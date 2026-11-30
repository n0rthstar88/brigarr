import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { rename as fsRename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EpisodeInfo, QueueItem } from '@brigarr/clients';
import type { ProbeFile, ProbeStream } from '@brigarr/contracts';
import { openDb } from '../src/server/db';
import { createDownloadsDb } from '../src/server/downloads-db';
import { createHookService } from '../src/server/hook-service';
import { PathError, type SabRoots } from '../src/server/probe';

const NZO = '7379aba1-3001-4093-b308-a9d2a561e3ea';
const NZO2 = '48e4e4f0-5faa-4ebe-a06a-4ad0731f97cc';
const MB = 1_000_000;

let tmp: string;
let roots: SabRoots;
beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'brigarr-hook-')));
  mkdirSync(join(tmp, 'complete/shows'), { recursive: true });
  mkdirSync(join(tmp, 'held'));
  roots = { complete: [join(tmp, 'complete')], held: { [join(tmp, 'complete')]: join(tmp, 'held') } };
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

function job(name: string, files: string[]): string {
  const dir = join(tmp, 'complete/shows', name);
  mkdirSync(dir, { recursive: true });
  for (const f of files) writeFileSync(join(dir, f), 'x');
  return dir;
}

const video: ProbeStream = { index: 0, type: 'video', codec: 'h264', language: null, title: null, forced: false, width: 1920, height: 1080 };
const audio = (language: string): ProbeStream => ({ index: 1, type: 'audio', codec: 'aac', language, title: null, forced: false, width: null, height: null });
const sub = (language: string): ProbeStream => ({ index: 2, type: 'subtitle', codec: 'subrip', language, title: null, forced: false, width: null, height: null });

/** File names decide the tracks: "jpn" in the name = Japanese audio + English subtitles; otherwise English. */
const defaultProbe = async (path: string): Promise<ProbeFile> => {
  const name = path.split('/').pop()!;
  if (name.includes('broken')) throw new Error(`ffprobe failed: ${path}`);
  const streams = name.includes('jpn') ? [video, audio('jpn'), sub('eng')] : [video, audio('eng')];
  return { path, name, bytes: 400 * MB, durationSec: 24 * 60, streams };
};
const probe = vi.fn(defaultProbe);
beforeEach(() => {
  probe.mockReset();
  probe.mockImplementation(defaultProbe);
});

function queueItem(app: 'sonarr' | 'radarr', downloadId: string): QueueItem {
  return { id: 7, downloadId, title: 'Show.S01E02.1080p-GRP', titleId: 42, episodeIds: [1002], state: 'downloading', status: 'ok', messages: [], outputPath: null };
}

function setup(opts: { sonarrQueue?: QueueItem[]; radarrQueue?: QueueItem[]; sonarrDown?: boolean; titleDown?: boolean; rename?: (a: string, b: string) => Promise<void>; episodes?: EpisodeInfo[] | 'down' } = {}) {
  const sleep = vi.fn(async (_ms: number) => {});
  const db = createDownloadsDb(openDb(':memory:'));
  const title = vi.fn(async () => {
    if (opts.titleDown) throw new Error('sonarr: HTTP 503');
    return { runtimeMin: 24, originalLanguage: 'Japanese' };
  });
  const rename = vi.fn(opts.rename ?? ((a: string, b: string) => fsRename(a, b)));
  const arr = {
    sonarr: {
      queue: async () => { if (opts.sonarrDown) throw new Error('sonarr: connect ECONNREFUSED'); return opts.sonarrQueue ?? []; },
      title,
      ...(opts.episodes === undefined ? {} : {
        episodes: async (_id: number) => { if (opts.episodes === 'down') throw new Error('sonarr: HTTP 503'); return opts.episodes as EpisodeInfo[]; },
      }),
    },
    radarr: { queue: async () => opts.radarrQueue ?? [], title: async () => ({ runtimeMin: 100, originalLanguage: 'English' }) },
  };
  const hook = createHookService({ db, probe, arr, roots, rename, sleep, now: () => new Date('2026-11-25T10:00:00Z') });
  return { db, hook, rename, title, sleep };
}

const req = (dir: string, over: Partial<{ nzoId: string; ppStatus: number; category: string }> = {}) => ({
  nzoId: NZO, name: dir.split('/').pop()!, category: 'shows', dir, ppStatus: 0, ...over,
});

describe('hook service', () => {
  it('tracked eng job passes and nothing moves', async () => {
    const dir = job('Show.S01E02.1080p-GRP', ['Show.S01E02.mkv', 'Show.S01E02.nfo']);
    const { db, hook, rename } = setup({ sonarrQueue: [queueItem('sonarr', NZO.toUpperCase())] });
    expect(await hook.handle(req(dir))).toEqual({ decision: 'pass' });
    expect(rename).not.toHaveBeenCalled();
    expect(existsSync(dir)).toBe(true);
    expect(db.listHeld()).toEqual([]);
  });

  it('tracked subbed job is renamed to held/<nzo>/<name> and a row is written', async () => {
    const dir = job('Show.S01E02.1080p-GRP', ['Show.S01E02.jpn.mkv']);
    const { db, hook } = setup({ sonarrQueue: [queueItem('sonarr', NZO)] });
    const target = join(tmp, 'held', NZO, 'Show.S01E02.1080p-GRP');
    expect(await hook.handle(req(dir))).toEqual({ decision: 'held', reason: 'subbed', heldPath: target });
    expect(existsSync(dir)).toBe(false);
    expect(readdirSync(target)).toEqual(['Show.S01E02.jpn.mkv']);
    const rows = db.listHeld();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      nzoId: NZO, app: 'sonarr', downloadId: NZO, queueId: 7, title: 'Show.S01E02.1080p-GRP', reason: 'subbed', status: 'waiting',
      path: target, heldAt: '2026-11-25T10:00:00.000Z', approvedAt: null, wouldAutoDelete: false,
    });
    expect(rows[0]!.files).toHaveLength(1);
    expect(rows[0]!.files[0]).toMatchObject({ name: 'Show.S01E02.jpn.mkv', verdict: 'subbed', language: 'subbed', decision: 'none', path: join(target, 'Show.S01E02.jpn.mkv') });
    expect(db.getByNzo(NZO)?.id).toBe(rows[0]!.id);
  });

  it('second call for the same nzo id is a no-op', async () => {
    const dir = job('Show.S01E02.1080p-GRP', ['Show.S01E02.jpn.mkv']);
    const { db, hook, rename } = setup({ sonarrQueue: [queueItem('sonarr', NZO)] });
    const first = await hook.handle(req(dir));
    probe.mockClear();
    const second = await hook.handle(req(dir));
    expect(second).toEqual(first);
    expect(rename).toHaveBeenCalledTimes(1);
    expect(probe).not.toHaveBeenCalled();
    expect(db.listHeld()).toHaveLength(1);
  });

  it('a shows/movies job no app lists yet is held unchecked, for the worker to check once the app has polled (Task 13 live run)', async () => {
    const dir = job('Mystery.2020.1080p', ['Mystery.2020.mkv']);
    const { db, hook } = setup();
    const res = await hook.handle(req(dir, { category: 'movies' }));
    expect(res).toMatchObject({ decision: 'held', reason: 'unchecked' });
    expect(db.getByNzo(NZO)).toMatchObject({ reason: 'unchecked', status: 'waiting', app: null });
  });

  it('untracked manual job without a manual entry is held unknown-title', async () => {
    const dir = job('Mystery.2020.1080p', ['Mystery.2020.mkv']);
    const { db, hook } = setup();
    const res = await hook.handle(req(dir, { category: 'manual' }));
    expect(res).toMatchObject({ decision: 'held', reason: 'unknown-title' });
    expect(probe).not.toHaveBeenCalled();
    expect(db.getByNzo(NZO)).toMatchObject({ reason: 'unknown-title', status: 'waiting', app: null, downloadId: null, queueId: null, files: [] });
  });

  it('manual job with intended title that passes is held ready', async () => {
    const dir = job('Show.S01E02.1080p-GRP', ['Show.S01E02.mkv']);
    const { db, hook, title } = setup();
    db.putManual({ nzoId: NZO, name: 'Show.S01E02.1080p-GRP', intended: { app: 'sonarr', id: 42, files: [] }, addedAt: '2026-11-25T09:00:00Z' });
    const res = await hook.handle(req(dir));
    expect(res).toEqual({ decision: 'held', reason: 'passed', heldPath: join(tmp, 'held', NZO, 'Show.S01E02.1080p-GRP') });
    expect(title).toHaveBeenCalledWith(42);
    expect(db.getByNzo(NZO)).toMatchObject({ status: 'ready', reason: 'passed', app: 'sonarr', files: [{ verdict: 'pass' }] });
  });

  it('manual job with intended title that is subbed is held waiting with the reason', async () => {
    const dir = job('Show.S01E02.1080p-GRP', ['Show.S01E02.jpn.mkv']);
    const { db, hook } = setup();
    db.putManual({ nzoId: NZO, name: 'x', intended: { app: 'sonarr', id: 42, files: [] }, addedAt: '2026-11-25T09:00:00Z' });
    expect(await hook.handle(req(dir))).toMatchObject({ decision: 'held', reason: 'subbed' });
    expect(db.getByNzo(NZO)).toMatchObject({ status: 'waiting', reason: 'subbed' });
  });

  it('ppStatus 2 passes without probing', async () => {
    const dir = job('Show.S01E02.1080p-GRP', ['Show.S01E02.jpn.mkv']);
    const { db, hook, rename } = setup({ sonarrQueue: [queueItem('sonarr', NZO)] });
    expect(await hook.handle(req(dir, { ppStatus: 2 }))).toEqual({ decision: 'pass' });
    expect(probe).not.toHaveBeenCalled();
    expect(rename).not.toHaveBeenCalled();
    expect(db.listHeld()).toEqual([]);
  });

  it('dir outside roots → PathError', async () => {
    const outside = join(tmp, 'elsewhere/Show');
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, 'a.mkv'), 'x');
    mkdirSync(join(tmp, 'complete/shows/link-parent'));
    const { hook, rename } = setup({ sonarrQueue: [queueItem('sonarr', NZO)] });
    await expect(hook.handle(req(outside))).rejects.toBeInstanceOf(PathError);
    await expect(hook.handle(req(join(tmp, 'complete/shows/../../elsewhere/Show')))).rejects.toBeInstanceOf(PathError);
    // The complete root itself is not a job folder.
    await expect(hook.handle(req(join(tmp, 'complete')))).rejects.toBeInstanceOf(PathError);
    await expect(hook.handle(req(join(tmp, 'complete/shows/missing')))).rejects.toBeInstanceOf(PathError);
    expect(rename).not.toHaveBeenCalled();
    expect(existsSync(outside)).toBe(true);
  });

  it('a file ffprobe cannot read is held not-verified, never passed', async () => {
    const dir = job('Show.S01E02.1080p-GRP', ['Show.S01E02.broken.mkv']);
    const { db, hook } = setup({ sonarrQueue: [queueItem('sonarr', NZO)] });
    expect(await hook.handle(req(dir))).toMatchObject({ decision: 'held', reason: 'not-verified' });
    const f = db.getByNzo(NZO)!.files[0]!;
    expect(f).toMatchObject({ verdict: 'not-verified', language: 'not-verified' });
    expect(f.notes.join(' ')).toMatch(/could not be read/i);
    expect(f.notes.join(' ')).not.toContain(tmp);
  });

  it('non-video files are not probed; a job with no video is held bad', async () => {
    const dir = job('Show.S01E02.1080p-GRP', ['readme.nfo']);
    const { db, hook } = setup({ sonarrQueue: [queueItem('sonarr', NZO)] });
    expect(await hook.handle(req(dir))).toMatchObject({ decision: 'held', reason: 'bad' });
    expect(probe).not.toHaveBeenCalled();
    expect(db.getByNzo(NZO)).toMatchObject({ wouldAutoDelete: true });
  });

  it('app unreachable and not found in the other queue → held unchecked', async () => {
    const dir = job('Show.S01E02.1080p-GRP', ['Show.S01E02.mkv']);
    const { db, hook } = setup({ sonarrDown: true });
    expect(await hook.handle(req(dir))).toMatchObject({ decision: 'held', reason: 'unchecked' });
    expect(db.getByNzo(NZO)).toMatchObject({ reason: 'unchecked', status: 'waiting', wouldAutoDelete: false });
  });

  it('found in a reachable queue while the other app is down → checked normally', async () => {
    const dir = job('Movie.2020.1080p', ['Movie.2020.mkv']);
    const { hook } = setup({ sonarrDown: true, radarrQueue: [{ ...queueItem('radarr', NZO), episodeIds: [] }] });
    probe.mockImplementationOnce(async (path: string) => ({ path, name: 'Movie.2020.mkv', bytes: 2000 * MB, durationSec: 100 * 60, streams: [video, audio('eng')] }));
    expect(await hook.handle(req(dir))).toEqual({ decision: 'pass' });
  });

  it('title lookup failing for a tracked job → held unchecked', async () => {
    const dir = job('Show.S01E02.1080p-GRP', ['Show.S01E02.mkv']);
    const { db, hook } = setup({ sonarrQueue: [queueItem('sonarr', NZO)], titleDown: true });
    expect(await hook.handle(req(dir))).toMatchObject({ decision: 'held', reason: 'unchecked' });
    expect(db.getByNzo(NZO)).toMatchObject({ app: 'sonarr', queueId: 7 });
  });

  it('a failed rename throws, writes no row and leaves the folder', async () => {
    const dir = job('Show.S01E02.1080p-GRP', ['Show.S01E02.jpn.mkv']);
    const exdev = Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' });
    const { db, hook } = setup({ sonarrQueue: [queueItem('sonarr', NZO)], rename: async () => { throw exdev; } });
    await expect(hook.handle(req(dir))).rejects.toBe(exdev);
    expect(db.listHeld()).toEqual([]);
    expect(existsSync(dir)).toBe(true);
  });

  // Live 2026-11-28 (Home Alone): over the CIFS share SABnzbd on 103 still had the job folder open → EACCES.
  it('a rename refused by the share is tried again and then works', async () => {
    const dir = job('Show.S01E02.1080p-GRP', ['Show.S01E02.jpn.mkv']);
    let tries = 0;
    const eacces = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    const { db, hook, sleep } = setup({
      sonarrQueue: [queueItem('sonarr', NZO)],
      rename: async (a, b) => { if (++tries < 3) throw eacces; await fsRename(a, b); },
    });
    const target = join(tmp, 'held', NZO, 'Show.S01E02.1080p-GRP');
    expect(await hook.handle(req(dir))).toEqual({ decision: 'held', reason: 'subbed', heldPath: target });
    expect(tries).toBe(3);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(db.getByNzo(NZO)?.path).toBe(target);
  });

  it('a rename the share keeps refusing leaves the move to the hook: held answer, no row, folder untouched', async () => {
    const dir = job('Show.S01E02.1080p-GRP', ['Show.S01E02.jpn.mkv']);
    const ebusy = Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' });
    const { db, hook, rename } = setup({ sonarrQueue: [queueItem('sonarr', NZO)], rename: async () => { throw ebusy; } });
    expect(await hook.handle(req(dir))).toEqual({ decision: 'held', reason: 'subbed' });
    expect(rename).toHaveBeenCalledTimes(5);
    expect(db.listHeld()).toEqual([]);
    expect(existsSync(dir)).toBe(true);
  });

  it('season pack: every file is checked with its own episode count; one subbed file holds the job', async () => {
    const dir = job('Show.S01.1080p-GRP', ['Show.S01E01.mkv', 'Show.S01E02E03.mkv', 'Show.S01E04.jpn.mkv']);
    probe.mockImplementation(async (path: string) => {
      const name = path.split('/').pop()!;
      const double = name.includes('E02E03');
      const streams = name.includes('jpn') ? [video, audio('jpn'), sub('eng')] : [video, audio('eng')];
      return { path, name, bytes: 800 * MB, durationSec: (double ? 48 : 24) * 60, streams };
    });
    const { db, hook } = setup({ sonarrQueue: [queueItem('sonarr', NZO)] });
    expect(await hook.handle(req(dir))).toMatchObject({ decision: 'held', reason: 'subbed' });
    const files = db.getByNzo(NZO)!.files;
    expect(files.map((f) => [f.name, f.verdict]).sort()).toEqual([
      ['Show.S01E01.mkv', 'pass'], ['Show.S01E02E03.mkv', 'pass'], ['Show.S01E04.jpn.mkv', 'subbed'],
    ]);
  });

  // Live 2026-11-29: a finale longer than the series runtime was held for length and grabbed again.
  const LONG_FINALE: EpisodeInfo[] = [{ id: 1002, season: 1, episode: 2, absolute: null, runtimeMin: 28 }];
  const finaleProbe = async (path: string): Promise<ProbeFile> =>
    ({ path, name: path.split('/').pop()!, bytes: 400 * MB, durationSec: 28.5 * 60, streams: [video, audio('eng')] });

  it("a long finale passes against Sonarr's own episode runtime", async () => {
    const dir = job('Show.S01E02.1080p-GRP', ['Show.S01E02.1080p-GRP.mkv']);
    probe.mockImplementation(finaleProbe);
    const { hook } = setup({ sonarrQueue: [queueItem('sonarr', NZO)], episodes: LONG_FINALE });
    const ev = await hook.evaluate(req(dir));
    expect(ev.verdict).toBe('pass');
    expect(ev.files[0]).toMatchObject({ expectedMin: 28, reasons: [] });
  });

  it('episodes Sonarr cannot list fall back to the series runtime (held for length, as before)', async () => {
    for (const [i, episodes] of (['down', []] as const).entries()) {
      const dir = job(`Show.S01E02.1080p-GRP${i}`, ['Show.S01E02.1080p-GRP.mkv']);
      probe.mockImplementation(finaleProbe);
      const { hook } = setup({ sonarrQueue: [queueItem('sonarr', NZO)], episodes: episodes === 'down' ? 'down' : [] });
      const ev = await hook.evaluate(req(dir));
      expect(ev.files[0]).toMatchObject({ expectedMin: 24, reasons: ['length'] });
    }
  });

  it('a .mpg episode beside a passing .mkv is probed and checked', async () => {
    const dir = job('Show.S01.1080p-GRP', ['Show.S01E01.mkv', 'Show.S01E02.jpn.mpg']);
    const { db, hook } = setup({ sonarrQueue: [queueItem('sonarr', NZO)] });
    expect(await hook.handle(req(dir))).toMatchObject({ decision: 'held', reason: 'subbed' });
    expect(probe.mock.calls.map((c) => c[0].split('/').pop()).sort()).toEqual(['Show.S01E01.mkv', 'Show.S01E02.jpn.mpg']);
    expect(db.getByNzo(NZO)!.files.find((f) => f.name.endsWith('.mpg'))).toMatchObject({ verdict: 'subbed' });
  });

  it("an .iso the probe can't read is not-verified, not bad", async () => {
    const dir = job('Movie.2020.DVD-GRP', ['Movie.2020.broken.iso']);
    const { db, hook } = setup({ sonarrQueue: [queueItem('sonarr', NZO)] });
    expect(await hook.handle(req(dir))).toMatchObject({ decision: 'held', reason: 'not-verified' });
    expect(db.getByNzo(NZO)).toMatchObject({ wouldAutoDelete: false, files: [{ verdict: 'not-verified', reasons: [] }] });
  });

  it('a .wmv with a video stream counts as video for jobVerdict', async () => {
    const dir = job('Show.S01E02.1080p-GRP', ['Show.S01E02.wmv', 'info.nfo']);
    const { hook } = setup({ sonarrQueue: [queueItem('sonarr', NZO)] });
    expect(await hook.handle(req(dir))).toEqual({ decision: 'pass' });
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('an unknown extension with no video stream is not-verified', async () => {
    const dir = job('Show.S01E02.1080p-GRP', ['Show.S01E02.mkv', 'bonus.xyz']);
    probe.mockImplementation(async (path: string) => {
      const name = path.split('/').pop()!;
      if (name === 'bonus.xyz') return { path, name, bytes: 10 * MB, durationSec: 60, streams: [audio('eng')] };
      return defaultProbe(path);
    });
    const { db, hook } = setup({ sonarrQueue: [queueItem('sonarr', NZO)] });
    expect(await hook.handle(req(dir))).toMatchObject({ decision: 'held', reason: 'not-verified' });
    expect(db.getByNzo(NZO)!.files.find((f) => f.name === 'bonus.xyz')).toMatchObject({ verdict: 'not-verified', reasons: [] });
  });

  it('a symlink inside a job makes the job held not-verified', async () => {
    const dir = job('Show.S01E02.1080p-GRP', ['Show.S01E02.mkv']);
    symlinkSync('/etc/passwd', join(dir, 'extra.mkv'));
    const { db, hook } = setup({ sonarrQueue: [queueItem('sonarr', NZO)] });
    expect(await hook.handle(req(dir))).toMatchObject({ decision: 'held', reason: 'not-verified' });
    expect(probe).toHaveBeenCalledTimes(1);
    const link = db.getByNzo(NZO)!.files.find((f) => f.name === 'extra.mkv')!;
    expect(link).toMatchObject({ verdict: 'not-verified', language: 'not-verified', notes: ['link or special file not checked'] });
  });

  it('a category folder is not a job folder (must be complete/<cat>/<job>)', async () => {
    const { hook, rename } = setup({ sonarrQueue: [queueItem('sonarr', NZO)] });
    writeFileSync(join(tmp, 'complete/shows/a.mkv'), 'x');
    await expect(hook.handle(req(join(tmp, 'complete/shows')))).rejects.toBeInstanceOf(PathError);
    writeFileSync(join(tmp, 'complete/loose.mkv'), 'x');
    await expect(hook.handle(req(join(tmp, 'complete/loose.mkv')))).rejects.toBeInstanceOf(PathError);
    expect(rename).not.toHaveBeenCalled();
  });

  it('mp3 with cover art beside a passing mkv: job passes or is not-verified, never bad', async () => {
    const dir = job('Show.S01E02.1080p-GRP', ['Show.S01E02.mkv', 'theme.mp3']);
    probe.mockImplementation(async (path: string) => {
      const name = path.split('/').pop()!;
      // As if the cover art came through as a plain video stream: still never bad.
      if (name === 'theme.mp3') return { path, name, bytes: 8 * MB, durationSec: 240, streams: [{ ...video, width: 600, height: 600 }, audio('eng')] };
      return defaultProbe(path);
    });
    const { db, hook } = setup({ sonarrQueue: [queueItem('sonarr', NZO)] });
    const res = await hook.handle(req(dir));
    expect(res.decision === 'pass' || res.reason === 'not-verified').toBe(true);
    expect(db.getByNzo(NZO)?.wouldAutoDelete ?? false).toBe(false);
  });

  it('a big .webp poster is not-verified, not bad resolution', async () => {
    const dir = job('Show.S01E02.1080p-GRP', ['Show.S01E02.mkv', 'poster.webp']);
    probe.mockImplementation(async (path: string) => {
      const name = path.split('/').pop()!;
      if (name === 'poster.webp') return { path, name, bytes: 2 * MB, durationSec: null, streams: [{ ...video, width: 2000, height: 3000 }] };
      return defaultProbe(path);
    });
    const { db, hook } = setup({ sonarrQueue: [queueItem('sonarr', NZO)] });
    expect(await hook.handle(req(dir))).toMatchObject({ decision: 'held', reason: 'not-verified' });
    expect(db.getByNzo(NZO)).toMatchObject({ wouldAutoDelete: false });
    expect(db.getByNzo(NZO)!.files.find((f) => f.name === 'poster.webp')).toMatchObject({ verdict: 'not-verified' });
  });

  it('a single-file job is probed and can pass', async () => {
    const single = join(tmp, 'complete/shows/Show.S01E02.mkv');
    writeFileSync(single, 'x');
    const { hook, rename } = setup({ sonarrQueue: [queueItem('sonarr', NZO)] });
    expect(await hook.handle(req(single))).toEqual({ decision: 'pass' });
    expect(probe).toHaveBeenCalledWith(single);
    expect(rename).not.toHaveBeenCalled();
  });

  it('a single-file job that is subbed is held as that file', async () => {
    const single = join(tmp, 'complete/shows/Show.S01E02.jpn.mkv');
    writeFileSync(single, 'x');
    const { db, hook } = setup({ sonarrQueue: [queueItem('sonarr', NZO)] });
    const target = join(tmp, 'held', NZO, 'Show.S01E02.jpn.mkv');
    expect(await hook.handle(req(single))).toEqual({ decision: 'held', reason: 'subbed', heldPath: target });
    expect(existsSync(target)).toBe(true);
    expect(db.getByNzo(NZO)!.files[0]).toMatchObject({ path: target, verdict: 'subbed' });
  });

  it('a link at the job path is held not-verified and the link itself is moved', async () => {
    const real = job('Real.Job', ['Show.S01E02.mkv']);
    const link = join(tmp, 'complete/shows/Show.S01E02.1080p-GRP');
    symlinkSync(real, link);
    const { db, hook } = setup({ sonarrQueue: [queueItem('sonarr', NZO)] });
    expect(await hook.handle(req(link))).toMatchObject({ decision: 'held', reason: 'not-verified' });
    expect(probe).not.toHaveBeenCalled();
    expect(existsSync(real)).toBe(true);
    expect(lstatSync(join(tmp, 'held', NZO, 'Show.S01E02.1080p-GRP')).isSymbolicLink()).toBe(true);
    expect(db.getByNzo(NZO)!.files).toMatchObject([{ verdict: 'not-verified', notes: ['link or special file not checked'] }]);
  });

  it('a symlinked complete root still accepts jobs', async () => {
    const realRoot = join(tmp, 'complete');
    const linkRoot = join(tmp, 'complete-link');
    symlinkSync(realRoot, linkRoot);
    roots = { complete: [linkRoot], held: { [linkRoot]: join(tmp, 'held') } };
    const dir = job('Show.S01E02.1080p-GRP', ['Show.S01E02.jpn.mkv']);
    const { hook } = setup({ sonarrQueue: [queueItem('sonarr', NZO)] });
    expect(await hook.handle(req(join(linkRoot, 'shows/Show.S01E02.1080p-GRP')))).toMatchObject({ decision: 'held', reason: 'subbed' });
    expect(existsSync(dir)).toBe(false);
    await expect(hook.handle({ ...req(join(linkRoot, 'shows')), nzoId: NZO2 })).rejects.toBeInstanceOf(PathError);
  });

  it('evaluate alone neither renames nor writes', async () => {
    const dir = job('Show.S01E02.1080p-GRP', ['Show.S01E02.jpn.mkv']);
    const { db, hook, rename } = setup({ sonarrQueue: [queueItem('sonarr', NZO2)] });
    const ev = await hook.evaluate({ nzoId: NZO2, name: 'x', category: 'shows', dir });
    expect(ev).toMatchObject({ verdict: 'held', reason: 'subbed', app: 'sonarr', queueItem: { id: 7 } });
    expect(rename).not.toHaveBeenCalled();
    expect(db.listHeld()).toEqual([]);
  });
});

describe('downloads db', () => {
  it('stores held jobs and manual entries', () => {
    const db = createDownloadsDb(openDb(':memory:'));
    const row = db.insertHeld({
      nzoId: NZO, name: 'n', category: 'shows', app: null, downloadId: null, queueId: null, title: null, reason: 'unchecked',
      status: 'waiting', path: '/held/x', files: [], heldAt: '2026-11-25T10:00:00.000Z', approvedAt: null, wouldAutoDelete: false,
    });
    expect(row.id).toBeGreaterThan(0);
    db.updateHeld({ ...row, status: 'ready' });
    expect(db.listHeld('ready')).toEqual([{ ...row, status: 'ready' }]);
    expect(db.listHeld('waiting')).toEqual([]);
    expect(db.getByNzo(NZO2)).toBeNull();
    expect(db.getManual(NZO)).toBeNull();
    db.putManual({ nzoId: NZO, name: 'n', intended: null, addedAt: 't' });
    expect(db.getManual(NZO)).toEqual({ nzoId: NZO, name: 'n', intended: null, addedAt: 't' });
  });
});
