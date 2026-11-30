import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ImportCandidate, ManualImportFile, QueueItem } from '@brigarr/clients';
import type { HeldJob, ProbeFile, ProbeStream } from '@brigarr/contracts';
import { createLock } from '../src/server/apply-service';
import { openDb } from '../src/server/db';
import { createDownloadsDb } from '../src/server/downloads-db';
import { createHookService } from '../src/server/hook-service';
import type { SabRoots } from '../src/server/probe';
import { createReleaseWorker } from '../src/server/release-worker';
import { ALL_WRITES_OFF, ALL_WRITES_ON } from '../src/server/writes';
import { writesForKind } from '../src/server/stages';

const NZO = '7379aba1-3001-4093-b308-a9d2a561e3ea';
const NZO2 = '48e4e4f0-5faa-4ebe-a06a-4ad0731f97cc';
const MB = 1_000_000;
const NOW = new Date('2026-11-25T10:00:00Z');
const OLD = new Date(NOW.getTime() - 10 * 60_000);
const MARKER = '.brigarr-unchecked.json';

let tmp: string;
let roots: SabRoots;
beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'brigarr-release-')));
  mkdirSync(join(tmp, 'complete/shows'), { recursive: true });
  mkdirSync(join(tmp, 'held'));
  roots = { complete: [join(tmp, 'complete')], held: { [join(tmp, 'complete')]: join(tmp, 'held') } };
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

/** held/<nzo>/<job>/ with the files (and the script's marker when given), dated `mtime`. */
function heldJob(nzo: string, name: string, files: string[], opts: { marker?: object; mtime?: Date } = {}): string {
  const parent = join(tmp, 'held', nzo);
  const dir = join(parent, name);
  mkdirSync(dir, { recursive: true });
  for (const f of files) writeFileSync(join(dir, f), 'x');
  if (opts.marker) writeFileSync(join(dir, MARKER), JSON.stringify(opts.marker));
  const t = opts.mtime ?? OLD;
  utimesSync(dir, t, t);
  utimesSync(parent, t, t);
  return dir;
}

const video: ProbeStream = { index: 0, type: 'video', codec: 'h264', language: null, title: null, forced: false, width: 1920, height: 1080 };
const audio = (language: string): ProbeStream => ({ index: 1, type: 'audio', codec: 'aac', language, title: null, forced: false, width: null, height: null });
const sub = (language: string): ProbeStream => ({ index: 2, type: 'subtitle', codec: 'subrip', language, title: null, forced: false, width: null, height: null });
const probe = async (path: string): Promise<ProbeFile> => {
  const name = path.split('/').pop()!;
  const streams = name.includes('jpn') ? [video, audio('jpn'), sub('eng')] : [video, audio('eng')];
  return { path, name, bytes: 400 * MB, durationSec: 24 * 60, streams };
};

const queueItem = (downloadId: string): QueueItem => ({
  id: 7, downloadId, title: 'Show.S01E02.1080p-GRP', titleId: 42, episodeIds: [1002], state: 'importPending', status: 'warning', messages: [], outputPath: null,
});

const candidate = (path: string, over: Partial<ImportCandidate> = {}): ImportCandidate => ({
  path, name: path.split('/').pop()!, titleId: 42, episodeIds: [1002], quality: { q: 1 }, languages: [{ id: 1 }], releaseGroup: 'GRP', rejections: [], ...over,
});

interface Opts {
  queue?: QueueItem[];
  queueDown?: boolean;
  candidates?: (folder: string) => ImportCandidate[];
  writesOn?: typeof ALL_WRITES_ON;
  writesOnThrows?: boolean;
  autoDelete?: () => boolean;
}

function setup(opts: Opts = {}) {
  const raw = openDb(':memory:');
  const db = createDownloadsDb(raw);
  const queue = vi.fn(async () => {
    if (opts.queueDown) throw new Error('sonarr: connect ECONNREFUSED');
    return opts.queue ?? [];
  });
  const hookArr = {
    sonarr: { queue, title: async () => ({ runtimeMin: 24, originalLanguage: 'Japanese' }) },
    radarr: { queue: async () => [], title: async () => ({ runtimeMin: 100, originalLanguage: 'English' }) },
  };
  const hook = createHookService({ db, probe, arr: hookArr, roots, now: () => NOW });
  const mk = () => ({
    backup: vi.fn(async () => ({ name: 'backup.zip' })),
    manualImportCandidates: vi.fn(async (q: { folder: string }) => (opts.candidates ? opts.candidates(q.folder) : [])),
    // As the app does in move mode: the files leave the held folder.
    manualImport: vi.fn(async (files: ManualImportFile[]) => { for (const f of files) unlinkSync(f.path); }),
    removeFromQueue: vi.fn(async () => true),
    queue,
  });
  const arr = { sonarr: mk(), radarr: mk() };
  const sab = { deleteHistory: vi.fn(async () => {}) };
  const lock = createLock();
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const worker = createReleaseWorker({
    db: raw, hook, arr, sab, roots, lock, log,
    writesOn: () => {
      if (opts.writesOnThrows) throw new Error('unexpected');
      return opts.writesOn ?? ALL_WRITES_ON;
    },
    autoDelete: opts.autoDelete ?? (() => false),
    now: () => NOW,
  });
  return { raw, db, hook, arr, sab, lock, log, worker };
}

function unchecked(db: ReturnType<typeof createDownloadsDb>, nzoId: string, path: string, over: Partial<HeldJob> = {}): HeldJob {
  return db.insertHeld({
    nzoId, name: path.split('/').pop()!, category: 'shows', app: null, downloadId: null, queueId: null, title: null, reason: 'unchecked',
    status: 'waiting', path, files: [], heldAt: OLD.toISOString(), approvedAt: null, wouldAutoDelete: false, ...over,
  });
}

const logRows = (raw: ReturnType<typeof openDb>) =>
  raw.prepare('SELECT who_sub, who_name, action, target, after_json FROM change_log ORDER BY id').all() as Array<{ who_sub: string; who_name: string; action: string; target: string; after_json: string }>;

describe('release worker', () => {
  it('adopts held folders with no row', async () => {
    const dir = heldJob(NZO, 'Show.S01E02.1080p-GRP', ['Show.S01E02.mkv'], { marker: { nzoId: NZO, name: 'Show.S01E02.1080p-GRP', category: 'shows', why: 'Brigarr unreachable' } });
    // Too new: the hook may still be between its rename and its insert (R30).
    heldJob(NZO2, 'Fresh.Job', ['Fresh.mkv'], { mtime: NOW });
    const { db, worker } = setup({ queueDown: true });
    const res = await worker.runOnce();
    expect(res.adopted).toBe(1);
    const rows = db.listHeld();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ nzoId: NZO, name: 'Show.S01E02.1080p-GRP', category: 'shows', reason: 'unchecked', status: 'waiting', path: dir, app: null });
    // A second run finds the row and adopts nothing.
    expect((await worker.runOnce()).adopted).toBe(0);
    expect(db.listHeld()).toHaveLength(1);
  });

  it('adopts a held folder with no marker, naming it after the job inside', async () => {
    const dir = heldJob(NZO, 'Show.S01E02.1080p-GRP', ['Show.S01E02.mkv']);
    const { db, worker } = setup({ queueDown: true });
    expect((await worker.runOnce()).adopted).toBe(1);
    expect(db.getByNzo(NZO)).toMatchObject({ name: 'Show.S01E02.1080p-GRP', category: '', reason: 'unchecked', path: dir });
  });

  it('adopts an in-place .brigarr-unchecked- job inside a complete root', async () => {
    const withId = join(tmp, 'complete/shows/.brigarr-unchecked-Show.S01E02.1080p-GRP');
    mkdirSync(withId);
    writeFileSync(join(withId, 'Show.S01E02.mkv'), 'x');
    writeFileSync(join(withId, MARKER), JSON.stringify({ nzoId: NZO, name: 'Show.S01E02.1080p-GRP', category: 'shows', why: 'x' }));
    const noId = join(tmp, 'complete/shows/.brigarr-unchecked-Lone.File.mkv');
    writeFileSync(noId, 'x');
    for (const p of [withId, noId]) utimesSync(p, OLD, OLD);
    const { db, worker } = setup({ queueDown: true });
    expect((await worker.runOnce()).adopted).toBe(2);
    expect(db.getByNzo(NZO)).toMatchObject({ path: withId, reason: 'unchecked', name: 'Show.S01E02.1080p-GRP' });
    const synthetic = db.listHeld().find((r) => r.path === noId)!;
    expect(synthetic).toMatchObject({ reason: 'unchecked', status: 'waiting', name: 'Lone.File.mkv', category: 'shows' });
    expect(synthetic.nzoId).toMatch(/^unchecked-[0-9a-f]{16}$/);
    expect((await worker.runOnce()).adopted).toBe(0);
  });

  it('unchecked + pass + tracked becomes ready then done with one manualImport and one backup', async () => {
    const dir = heldJob(NZO, 'Show.S01E02.1080p-GRP', ['Show.S01E02.mkv', 'Show.S01E02.nfo'], { marker: { nzoId: NZO, name: 'Show.S01E02.1080p-GRP', category: 'shows', why: 'x' } });
    const mkv = join(dir, 'Show.S01E02.mkv');
    const { raw, db, arr, sab, worker } = setup({ queue: [queueItem(NZO.toUpperCase())], candidates: () => [candidate(mkv)] });
    unchecked(db, NZO, dir);
    expect(await worker.runOnce()).toEqual({ adopted: 0, rechecked: 1, imported: 1 });
    expect(arr.sonarr.backup).toHaveBeenCalledTimes(1);
    expect(arr.sonarr.manualImportCandidates).toHaveBeenCalledWith({ folder: dir });
    expect(arr.sonarr.manualImport).toHaveBeenCalledTimes(1);
    expect(arr.sonarr.manualImport.mock.calls[0]![0]).toEqual([
      { path: mkv, titleId: 42, episodeIds: [1002], quality: { q: 1 }, languages: [{ id: 1 }], releaseGroup: 'GRP', downloadId: NZO.toUpperCase() },
    ]);
    expect(arr.radarr.manualImport).not.toHaveBeenCalled();
    expect(sab.deleteHistory).not.toHaveBeenCalled();
    expect(db.getByNzo(NZO)).toMatchObject({ status: 'done', reason: 'passed', app: 'sonarr', queueId: 7 });
    expect(logRows(raw)).toMatchObject([{ who_sub: 'brigarr', who_name: 'Brigarr', action: 'downloads.release', target: `held:${NZO}` }]);
    // The nfo is still there, so the held folder stays (never a recursive delete).
    expect(existsSync(join(dir, 'Show.S01E02.nfo'))).toBe(true);
    // Nothing more to do on the next run.
    expect(await worker.runOnce()).toEqual({ adopted: 0, rechecked: 0, imported: 0 });
    expect(arr.sonarr.backup).toHaveBeenCalledTimes(1);
  });

  it('removes the emptied held/<nzo>/ folder after an import', async () => {
    const dir = heldJob(NZO, 'Show.S01E02.1080p-GRP', ['Show.S01E02.mkv'], { marker: { nzoId: NZO, name: 'n', category: 'shows', why: 'x' } });
    const { db, worker } = setup({ queue: [queueItem(NZO)], candidates: () => [candidate(join(dir, 'Show.S01E02.mkv'))] });
    unchecked(db, NZO, dir);
    expect((await worker.runOnce()).imported).toBe(1);
    expect(existsSync(join(tmp, 'held', NZO))).toBe(false);
    expect(existsSync(join(tmp, 'held'))).toBe(true);
  });

  it('stage moves: the worker (given its downloads view) makes no app or SAB call (phase 8b)', async () => {
    const dir = heldJob(NZO, 'Show.S01E02.1080p-GRP', ['Show.S01E02.mkv']);
    const { db, arr, worker } = setup({ queue: [queueItem(NZO)], candidates: () => [candidate(join(dir, 'Show.S01E02.mkv'))], writesOn: writesForKind(ALL_WRITES_ON, 'moves', 'downloads') });
    unchecked(db, NZO, dir);
    await worker.runOnce();
    expect(db.getByNzo(NZO)).toMatchObject({ status: 'ready' });
    expect(arr.sonarr.backup).not.toHaveBeenCalled();
    expect(arr.sonarr.manualImport).not.toHaveBeenCalled();
  });

  it('writes off leaves ready rows untouched', async () => {
    const dir = heldJob(NZO, 'Show.S01E02.1080p-GRP', ['Show.S01E02.mkv']);
    const { db, arr, worker } = setup({ queue: [queueItem(NZO)], candidates: () => [candidate(join(dir, 'Show.S01E02.mkv'))], writesOn: ALL_WRITES_OFF });
    unchecked(db, NZO, dir);
    expect(await worker.runOnce()).toEqual({ adopted: 0, rechecked: 1, imported: 0 });
    expect(db.getByNzo(NZO)).toMatchObject({ status: 'ready', reason: 'passed' });
    expect(arr.sonarr.backup).not.toHaveBeenCalled();
    expect(arr.sonarr.manualImport).not.toHaveBeenCalled();
    expect(existsSync(join(dir, 'Show.S01E02.mkv'))).toBe(true);
  });

  it('busy lock skips this run and imports next run', async () => {
    const dir = heldJob(NZO, 'Show.S01E02.1080p-GRP', ['Show.S01E02.mkv']);
    const { db, arr, lock, worker } = setup({ queue: [queueItem(NZO)], candidates: () => [candidate(join(dir, 'Show.S01E02.mkv'))] });
    unchecked(db, NZO, dir);
    const release = lock.tryAcquire({ kind: 'move', planKind: null, label: 'Moving 3 titles' })!;
    expect((await worker.runOnce()).imported).toBe(0);
    expect(db.getByNzo(NZO)).toMatchObject({ status: 'ready' });
    expect(arr.sonarr.backup).not.toHaveBeenCalled();
    release();
    expect((await worker.runOnce()).imported).toBe(1);
    expect(db.getByNzo(NZO)).toMatchObject({ status: 'done' });
    // The worker gives the lock back.
    expect(lock.holder()).toBeNull();
  });

  it('unchecked + subbed stays held subbed', async () => {
    const dir = heldJob(NZO, 'Show.S01E02.1080p-GRP', ['Show.S01E02.jpn.mkv'], { marker: { nzoId: NZO, name: 'n', category: 'shows', why: 'x' } });
    const { db, arr, worker } = setup({ queue: [queueItem(NZO)] });
    unchecked(db, NZO, dir);
    expect(await worker.runOnce()).toEqual({ adopted: 0, rechecked: 1, imported: 0 });
    const row = db.getByNzo(NZO)!;
    expect(row).toMatchObject({ status: 'waiting', reason: 'subbed', app: 'sonarr', downloadId: NZO, queueId: 7, wouldAutoDelete: false });
    // The script's own marker is not one of the job's files.
    expect(row.files.map((f) => [f.name, f.verdict])).toEqual([['Show.S01E02.jpn.mkv', 'subbed']]);
    expect(arr.sonarr.manualImport).not.toHaveBeenCalled();
  });

  it('an unchecked shows job no app claims after 15 minutes becomes unknown-title (Task 13 live run)', async () => {
    const dir = heldJob(NZO, 'Show.S01E02.1080p-GRP', ['Show.S01E02.mkv']);
    const { db, worker } = setup({ queue: [] });
    unchecked(db, NZO, dir, { heldAt: new Date(NOW.getTime() - 20 * 60_000).toISOString() });
    await worker.runOnce();
    expect(db.getByNzo(NZO)).toMatchObject({ status: 'waiting', reason: 'unknown-title' });
  });

  it('an unchecked shows job no app lists yet stays unchecked for the first 15 minutes', async () => {
    const dir = heldJob(NZO, 'Show.S01E02.1080p-GRP', ['Show.S01E02.mkv']);
    const { db, worker } = setup({ queue: [] });
    unchecked(db, NZO, dir);
    await worker.runOnce();
    expect(db.getByNzo(NZO)).toMatchObject({ status: 'waiting', reason: 'unchecked' });
  });

  it('unchecked stays unchecked while the apps are unreachable', async () => {
    const dir = heldJob(NZO, 'Show.S01E02.1080p-GRP', ['Show.S01E02.mkv']);
    const { db, worker } = setup({ queueDown: true });
    unchecked(db, NZO, dir);
    expect((await worker.runOnce()).rechecked).toBe(0);
    expect(db.getByNzo(NZO)).toMatchObject({ status: 'waiting', reason: 'unchecked' });
  });

  it('a manual job that passed is imported without a downloadId and cleared from SABnzbd history', async () => {
    const dir = join(tmp, 'complete/shows/Show.S01E02.1080p-GRP');
    mkdirSync(dir);
    writeFileSync(join(dir, 'Show.S01E02.mkv'), 'x');
    const { db, hook, arr, sab, worker } = setup({ candidates: (folder) => [candidate(join(folder, 'Show.S01E02.mkv'), { titleId: null, episodeIds: [] })] });
    db.putManual({ nzoId: NZO, name: 'Show.S01E02.1080p-GRP', intended: { app: 'sonarr', id: 42, files: [{ path: 'Show.S01E02.mkv', episodeIds: [1002] }] }, addedAt: OLD.toISOString() });
    await hook.handle({ nzoId: NZO, name: 'Show.S01E02.1080p-GRP', category: 'shows', dir, ppStatus: 0 });
    expect(db.getByNzo(NZO)).toMatchObject({ status: 'ready', reason: 'passed' });
    expect((await worker.runOnce()).imported).toBe(1);
    const held = join(tmp, 'held', NZO, 'Show.S01E02.1080p-GRP');
    expect(arr.sonarr.manualImport.mock.calls[0]![0]).toEqual([
      { path: join(held, 'Show.S01E02.mkv'), titleId: 42, episodeIds: [1002], quality: { q: 1 }, languages: [{ id: 1 }], releaseGroup: 'GRP' },
    ]);
    expect(sab.deleteHistory).toHaveBeenCalledWith(NZO, false);
    expect(db.getByNzo(NZO)).toMatchObject({ status: 'done' });
    expect(existsSync(join(tmp, 'held', NZO))).toBe(false);
  });

  it('a SABnzbd history failure is logged, not fatal; sabnzbd writes off skips it', async () => {
    for (const sabOn of [true, false]) {
      rmSync(join(tmp, 'held'), { recursive: true, force: true });
      mkdirSync(join(tmp, 'held'));
      const dir = heldJob(NZO, 'Show.S01E02.1080p-GRP', ['Show.S01E02.mkv']);
      const { db, sab, log, worker } = setup({ candidates: () => [candidate(join(dir, 'Show.S01E02.mkv'))], writesOn: { ...ALL_WRITES_ON, sabnzbd: sabOn } });
      sab.deleteHistory.mockRejectedValueOnce(new Error('sabnzbd: HTTP 500'));
      // Not in any queue, but James named the title: re-checked as a manual job.
      db.putManual({ nzoId: NZO, name: 'x', intended: { app: 'sonarr', id: 42, files: [] }, addedAt: OLD.toISOString() });
      unchecked(db, NZO, dir);
      expect((await worker.runOnce()).imported).toBe(1);
      expect(db.getByNzo(NZO)).toMatchObject({ status: 'done' });
      expect(sab.deleteHistory).toHaveBeenCalledTimes(sabOn ? 1 : 0);
      if (sabOn) expect(log.warn).toHaveBeenCalled();
    }
  });

  it('a candidate the app rejects stops the whole job: back to waiting not-verified, nothing imported', async () => {
    const dir = heldJob(NZO, 'Show.S01.1080p-GRP', ['Show.S01E01.mkv', 'Show.S01E02.mkv']);
    const { raw, db, arr, worker } = setup({
      queue: [queueItem(NZO)],
      candidates: () => [candidate(join(dir, 'Show.S01E01.mkv')), candidate(join(dir, 'Show.S01E02.mkv'), { rejections: ['Not an upgrade for existing episode file(s)'] })],
    });
    unchecked(db, NZO, dir);
    const res = await worker.runOnce();
    expect(res.imported).toBe(0);
    expect(arr.sonarr.manualImport).not.toHaveBeenCalled();
    const row = db.getByNzo(NZO)!;
    expect(row).toMatchObject({ status: 'waiting', reason: 'not-verified' });
    expect(row.files.find((f) => f.name === 'Show.S01E02.mkv')!.notes.join(' ')).toMatch(/Not an upgrade/);
    expect(logRows(raw)).toMatchObject([{ action: 'downloads.release', target: `held:${NZO}` }]);
    expect(JSON.parse(logRows(raw)[0]!.after_json)).toMatchObject({ status: 'waiting', reason: 'not-verified' });
  });

  it('a checked file with no matching candidate stops the job', async () => {
    const dir = heldJob(NZO, 'Show.S01.1080p-GRP', ['Show.S01E01.mkv', 'Show.S01E02.mkv']);
    const { db, arr, worker } = setup({ queue: [queueItem(NZO)], candidates: () => [candidate(join(dir, 'Show.S01E01.mkv'))] });
    unchecked(db, NZO, dir);
    expect((await worker.runOnce()).imported).toBe(0);
    expect(arr.sonarr.manualImport).not.toHaveBeenCalled();
    expect(db.getByNzo(NZO)).toMatchObject({ status: 'waiting', reason: 'not-verified' });
  });

  it('a ready row with a file that is not a checked pass is never imported', async () => {
    const dir = heldJob(NZO, 'Show.S01E02.1080p-GRP', ['Show.S01E02.mkv']);
    const { db, arr, worker } = setup({ queue: [queueItem(NZO)], candidates: () => [candidate(join(dir, 'Show.S01E02.mkv'))] });
    const ev = await setup({ queue: [queueItem(NZO)] }).hook.evaluate({ nzoId: NZO, name: 'n', category: 'shows', dir });
    const files = ev.files.map((f) => ({ ...f, verdict: 'subbed' as const, decision: 'none' as const }));
    unchecked(db, NZO, dir, { status: 'ready', reason: 'passed', app: 'sonarr', downloadId: NZO, files });
    expect((await worker.runOnce()).imported).toBe(0);
    expect(arr.sonarr.manualImport).not.toHaveBeenCalled();
    expect(db.getByNzo(NZO)).toMatchObject({ status: 'waiting', reason: 'not-verified' });
  });

  describe('fail-closed guards before import', () => {
    const MKV = 'Show.S01E02.mkv';
    /** A ready row with checked-pass files (as a re-check leaves it), then one run with the given app state. */
    async function refusedWith(o: { queue?: QueueItem[]; candidates?: (dir: string) => ImportCandidate[]; downloadId?: string | null; manualApp?: 'sonarr' | 'radarr' }) {
      const dir = heldJob(NZO, 'Show.S01E02.1080p-GRP', [MKV]);
      const ev = await setup({ queue: [queueItem(NZO)] }).hook.evaluate({ nzoId: NZO, name: 'n', category: 'shows', dir });
      expect(ev.verdict).toBe('pass');
      const env = setup({ queue: o.queue ?? [queueItem(NZO)], candidates: () => (o.candidates ? o.candidates(dir) : [candidate(join(dir, MKV))]) });
      const downloadId = o.downloadId === undefined ? NZO : o.downloadId;
      if (o.manualApp) env.db.putManual({ nzoId: NZO, name: 'n', intended: { app: o.manualApp, id: 42, files: [] }, addedAt: OLD.toISOString() });
      unchecked(env.db, NZO, dir, { status: 'ready', reason: 'passed', app: 'sonarr', downloadId, files: ev.files.map((f) => ({ ...f, decision: 'none' as const })) });
      expect((await env.worker.runOnce()).imported).toBe(0);
      expect(env.arr.sonarr.manualImport).not.toHaveBeenCalled();
      // Every guard runs before the backup, so a refused job never costs one.
      expect(env.arr.sonarr.backup).not.toHaveBeenCalled();
      const row = env.db.getByNzo(NZO)!;
      expect(row).toMatchObject({ status: 'waiting', reason: 'not-verified' });
      const notes = row.files.flatMap((f) => f.notes).join(' | ');
      expect(JSON.parse(logRows(env.raw)[0]!.after_json)).toMatchObject({ status: 'waiting', reason: 'not-verified', note: expect.any(String) });
      return notes;
    }

    it('refuses a job when the app offers a candidate we never checked (stray)', async () => {
      const notes = await refusedWith({ candidates: (dir) => [candidate(join(dir, MKV)), candidate(join(dir, 'Extra.S01E03.mkv'))] });
      expect(notes).toMatch(/not checked: Extra\.S01E03\.mkv/);
    });

    it('refuses a tracked job whose queue item vanished', async () => {
      expect(await refusedWith({ queue: [] })).toMatch(/No longer in Sonarr's queue/);
    });

    it('refuses a tracked job whose queue item has no titleId', async () => {
      expect(await refusedWith({ queue: [{ ...queueItem(NZO), titleId: null }] })).toMatch(/No longer in Sonarr's queue/);
    });

    it('refuses a candidate for a different title', async () => {
      expect(await refusedWith({ candidates: (dir) => [candidate(join(dir, MKV), { titleId: 99 })] })).toMatch(/different title/);
    });

    it('refuses a tracked candidate with null titleId', async () => {
      expect(await refusedWith({ candidates: (dir) => [candidate(join(dir, MKV), { titleId: null })] })).toMatch(/could not match it to the title/);
    });

    it('refuses out-of-scope Sonarr episodes', async () => {
      expect(await refusedWith({ candidates: (dir) => [candidate(join(dir, MKV), { episodeIds: [1002, 1003] })] })).toMatch(/episodes this download was not for/);
    });

    it('refuses a manual job whose intended app differs', async () => {
      expect(await refusedWith({ downloadId: null, manualApp: 'radarr' })).toMatch(/No title on record/);
    });
  });

  it('a row left importing after a crash comes back waiting with the partial-import note', async () => {
    const dir = heldJob(NZO, 'Show.S01E02.1080p-GRP', ['Show.S01E02.mkv']);
    const ev = await setup({ queue: [queueItem(NZO)] }).hook.evaluate({ nzoId: NZO, name: 'n', category: 'shows', dir });
    const { raw, db, arr, worker } = setup({ queue: [queueItem(NZO)], candidates: () => [candidate(join(dir, 'Show.S01E02.mkv'))] });
    unchecked(db, NZO, dir, { status: 'importing', reason: 'passed', app: 'sonarr', downloadId: NZO, files: ev.files.map((f) => ({ ...f, decision: 'none' as const })) });
    await worker.runOnce();
    const row = db.getByNzo(NZO)!;
    expect(row).toMatchObject({ status: 'waiting', reason: 'not-verified' });
    expect(row.files[0]!.notes).toContain('Import may be partial — check Sonarr before deciding');
    expect(arr.sonarr.manualImport).not.toHaveBeenCalled();
    expect(logRows(raw)).toMatchObject([{ who_sub: 'brigarr', action: 'downloads.release', target: `held:${NZO}` }]);
    expect(JSON.parse(logRows(raw)[0]!.after_json)).toMatchObject({ status: 'waiting', reason: 'not-verified', note: 'Import may be partial — check Sonarr before deciding' });
    // Only once: a later run leaves it for James.
    await worker.runOnce();
    expect(logRows(raw)).toHaveLength(1);
  });

  it('a failed backup imports nothing and leaves the row ready', async () => {
    const dir = heldJob(NZO, 'Show.S01E02.1080p-GRP', ['Show.S01E02.mkv']);
    const { db, arr, log, worker } = setup({ queue: [queueItem(NZO)], candidates: () => [candidate(join(dir, 'Show.S01E02.mkv'))] });
    arr.sonarr.backup.mockRejectedValueOnce(new Error('sonarr: backup failed'));
    unchecked(db, NZO, dir);
    expect((await worker.runOnce()).imported).toBe(0);
    expect(arr.sonarr.manualImport).not.toHaveBeenCalled();
    expect(db.getByNzo(NZO)).toMatchObject({ status: 'ready' });
    expect(log.error).toHaveBeenCalled();
  });

  it('a failed import marks the job waiting not-verified and logs it', async () => {
    const dir = heldJob(NZO, 'Show.S01E02.1080p-GRP', ['Show.S01E02.mkv']);
    const { raw, db, arr, worker } = setup({ queue: [queueItem(NZO)], candidates: () => [candidate(join(dir, 'Show.S01E02.mkv'))] });
    arr.sonarr.manualImport.mockRejectedValueOnce(new Error('sonarr: import failed'));
    unchecked(db, NZO, dir);
    expect((await worker.runOnce()).imported).toBe(0);
    expect(db.getByNzo(NZO)).toMatchObject({ status: 'waiting', reason: 'not-verified' });
    expect(JSON.parse(logRows(raw)[0]!.after_json)).toMatchObject({ failed: expect.any(String) });
  });

  it('runs never overlap and never throw', async () => {
    const dir = heldJob(NZO, 'Show.S01E02.1080p-GRP', ['Show.S01E02.mkv']);
    const { db, arr, log, worker } = setup({ queue: [queueItem(NZO)], candidates: () => [candidate(join(dir, 'Show.S01E02.mkv'))] });
    unchecked(db, NZO, dir);
    let finish!: () => void;
    arr.sonarr.backup.mockImplementationOnce(() => new Promise((r) => { finish = () => r({ name: 'b' }); }));
    const first = worker.runOnce();
    await vi.waitFor(() => expect(arr.sonarr.backup).toHaveBeenCalled());
    // Work for a second run arrives meanwhile: the overlapping call doesn't touch it.
    const other = heldJob(NZO2, 'Other.S01E01', ['Other.S01E01.mkv']);
    unchecked(db, NZO2, other);
    expect(await worker.runOnce()).toEqual({ adopted: 0, rechecked: 0, imported: 0 });
    expect(db.getByNzo(NZO2)).toMatchObject({ status: 'waiting', reason: 'unchecked' });
    finish();
    expect((await first).imported).toBe(1);
    expect(log.error).not.toHaveBeenCalled();
    // Anything unexpected is logged, not thrown.
    const broken = setup({ queue: [queueItem(NZO2)], writesOnThrows: true });
    unchecked(broken.db, NZO2, heldJob(NZO2, 'Other.S01E01', ['Other.S01E01.mkv']));
    await expect(broken.worker.runOnce()).resolves.toMatchObject({ imported: 0 });
    expect(broken.log.error).toHaveBeenCalled();
  });
});

describe('release worker auto-delete', () => {
  const badFile = (path: string): HeldJob['files'][number] => ({
    path, name: path.split('/').pop()!, verdict: 'bad', reasons: ['resolution'], language: 'english', audio: ['eng'], subtitles: [],
    resolution: '3840x2160', runtimeMin: 24, expectedMin: 24, notes: [], decision: 'none',
  });
  function badRow(db: ReturnType<typeof createDownloadsDb>, nzoId: string, dir: string, names: string[], over: Partial<HeldJob> = {}): HeldJob {
    return db.insertHeld({
      nzoId, name: dir.split('/').pop()!, category: 'shows', app: 'sonarr', downloadId: nzoId, queueId: 7, title: 'Show.S01E02.2160p-GRP',
      reason: 'bad', status: 'waiting', path: dir, files: names.map((n) => badFile(join(dir, n))), heldAt: OLD.toISOString(), approvedAt: null,
      wouldAutoDelete: true, ...over,
    });
  }

  it('auto-delete off never deletes; on deletes a bad job once', async () => {
    const dir = heldJob(NZO, 'Show.S01E02.2160p-GRP', ['Show.S01E02.mkv'], { marker: { nzoId: NZO, name: 'n', category: 'shows', why: 'x' } });
    let on = false;
    const { raw, db, arr, sab, worker } = setup({ autoDelete: () => on });
    badRow(db, NZO, dir, ['Show.S01E02.mkv']);
    await worker.runOnce();
    await worker.runOnce();
    expect(arr.sonarr.removeFromQueue).not.toHaveBeenCalled();
    expect(existsSync(join(dir, 'Show.S01E02.mkv'))).toBe(true);
    expect(db.getByNzo(NZO)).toMatchObject({ status: 'waiting', reason: 'bad', wouldAutoDelete: true });
    expect(logRows(raw)).toEqual([]);

    on = true;
    await worker.runOnce();
    expect(arr.sonarr.removeFromQueue).toHaveBeenCalledTimes(1);
    expect(arr.sonarr.removeFromQueue).toHaveBeenCalledWith(7, { blocklist: true, search: true });
    expect(existsSync(join(tmp, 'held', NZO))).toBe(false);
    expect(existsSync(join(tmp, 'held'))).toBe(true);
    expect(db.getByNzo(NZO)).toMatchObject({ status: 'deleted' });
    expect(sab.deleteHistory).not.toHaveBeenCalled();
    expect(logRows(raw)).toMatchObject([{ who_sub: 'brigarr', action: 'downloads.auto-delete', target: `held:${NZO}` }]);
    // Once only.
    await worker.runOnce();
    expect(arr.sonarr.removeFromQueue).toHaveBeenCalledTimes(1);
    expect(logRows(raw)).toHaveLength(1);
  });

  it('auto-delete leaves jobs that are not bad, and any job while writes are off or the lock is busy', async () => {
    const subbed = heldJob(NZO2, 'Other.S01E01', ['Other.S01E01.mkv']);
    const dir = heldJob(NZO, 'Show.S01E02.2160p-GRP', ['Show.S01E02.mkv']);
    const off = setup({ autoDelete: () => true, writesOn: ALL_WRITES_OFF });
    badRow(off.db, NZO, dir, ['Show.S01E02.mkv']);
    badRow(off.db, NZO2, subbed, ['Other.S01E01.mkv'], { reason: 'subbed', wouldAutoDelete: false });
    await off.worker.runOnce();
    expect(off.arr.sonarr.removeFromQueue).not.toHaveBeenCalled();
    expect(existsSync(join(dir, 'Show.S01E02.mkv'))).toBe(true);

    const busy = setup({ autoDelete: () => true });
    badRow(busy.db, NZO, dir, ['Show.S01E02.mkv']);
    const release = busy.lock.tryAcquire({ kind: 'move', planKind: null, label: 'Moving titles' })!;
    await busy.worker.runOnce();
    expect(busy.arr.sonarr.removeFromQueue).not.toHaveBeenCalled();
    expect(existsSync(join(dir, 'Show.S01E02.mkv'))).toBe(true);
    release();

    const on = setup({ autoDelete: () => true });
    badRow(on.db, NZO, dir, ['Show.S01E02.mkv']);
    badRow(on.db, NZO2, subbed, ['Other.S01E01.mkv'], { reason: 'subbed', wouldAutoDelete: false });
    await on.worker.runOnce();
    expect(on.db.getByNzo(NZO)).toMatchObject({ status: 'deleted' });
    expect(on.db.getByNzo(NZO2)).toMatchObject({ status: 'waiting', reason: 'subbed' });
    expect(existsSync(join(subbed, 'Other.S01E01.mkv'))).toBe(true);
    expect(on.arr.sonarr.removeFromQueue).toHaveBeenCalledTimes(1);
  });

  it('an untracked bad job: files deleted and its SABnzbd history entry removed (files kept there)', async () => {
    const dir = heldJob(NZO, 'Manual.Movie.2160p', ['Manual.Movie.mkv']);
    const { db, arr, sab, worker } = setup({ autoDelete: () => true });
    badRow(db, NZO, dir, ['Manual.Movie.mkv'], { app: 'radarr', downloadId: null, queueId: null, category: 'manual' });
    await worker.runOnce();
    expect(arr.radarr.removeFromQueue).not.toHaveBeenCalled();
    expect(arr.sonarr.removeFromQueue).not.toHaveBeenCalled();
    expect(sab.deleteHistory).toHaveBeenCalledWith(NZO, false);
    expect(existsSync(join(tmp, 'held', NZO))).toBe(false);
    expect(db.getByNzo(NZO)).toMatchObject({ status: 'deleted' });
  });

  it('never follows a link: the link goes, its target stays; nothing outside held/ is touched', async () => {
    const outside = join(tmp, 'outside.mkv');
    writeFileSync(outside, 'keep');
    const dir = heldJob(NZO, 'Show.S01E02.2160p-GRP', ['Show.S01E02.mkv']);
    symlinkSync(outside, join(dir, 'link.mkv'));
    const { db, worker } = setup({ autoDelete: () => true });
    badRow(db, NZO, dir, ['Show.S01E02.mkv', 'link.mkv']);
    // A bad job still in a complete folder (adopted in place) is not deleted.
    const inPlace = join(tmp, 'complete/shows/.brigarr-unchecked-Other');
    mkdirSync(inPlace);
    writeFileSync(join(inPlace, 'Other.mkv'), 'x');
    badRow(db, NZO2, inPlace, ['Other.mkv']);
    await worker.runOnce();
    expect(existsSync(outside)).toBe(true);
    expect(existsSync(join(tmp, 'held', NZO))).toBe(false);
    expect(existsSync(join(inPlace, 'Other.mkv'))).toBe(true);
    expect(db.getByNzo(NZO2)).toMatchObject({ status: 'waiting' });
  });

  it('never deletes a bad job James has started deciding', async () => {
    const dir = heldJob(NZO, 'Show.S01.2160p-GRP', ['Show.S01E01.mkv', 'Show.S01E02.mkv']);
    const { db, arr, worker } = setup({ autoDelete: () => true });
    const row = badRow(db, NZO, dir, ['Show.S01E01.mkv', 'Show.S01E02.mkv']);
    db.updateHeld({ ...row, files: row.files.map((f, i) => (i === 0 ? { ...f, decision: 'rejected' as const } : f)) });
    await worker.runOnce();
    expect(arr.sonarr.removeFromQueue).not.toHaveBeenCalled();
    expect(existsSync(join(dir, 'Show.S01E02.mkv'))).toBe(true);
  });

  it('auto-delete backs up first and skips the job when the backup fails', async () => {
    const dir = heldJob(NZO, 'Show.S01E02.2160p-GRP', ['Show.S01E02.mkv']);
    const { raw, db, arr, worker } = setup({ autoDelete: () => true });
    badRow(db, NZO, dir, ['Show.S01E02.mkv']);
    arr.sonarr.backup.mockRejectedValueOnce(new Error('boom'));
    await worker.runOnce();
    expect(arr.sonarr.removeFromQueue).not.toHaveBeenCalled();
    expect(existsSync(join(dir, 'Show.S01E02.mkv'))).toBe(true);
    expect(db.getByNzo(NZO)).toMatchObject({ status: 'waiting', wouldAutoDelete: true });
    await worker.runOnce();
    expect(arr.sonarr.backup).toHaveBeenCalledTimes(2);
    expect(arr.sonarr.backup.mock.invocationCallOrder[1]!).toBeLessThan(arr.sonarr.removeFromQueue.mock.invocationCallOrder[0]!);
    expect(db.getByNzo(NZO)).toMatchObject({ status: 'deleted' });
    expect(JSON.parse(logRows(raw)[0]!.after_json)).toMatchObject({ backup: 'backup.zip' });
  });

  it('writes gate every auto-delete: untracked needs SABnzbd writes (even with no SABnzbd), a manual job also its app (R44)', async () => {
    const dir = heldJob(NZO, 'Manual.Movie.2160p', ['Manual.Movie.mkv']);
    const untracked = { app: 'radarr' as const, downloadId: null, queueId: null, category: 'manual' };
    const sabOff = setup({ autoDelete: () => true, writesOn: { ...ALL_WRITES_ON, sabnzbd: false } });
    badRow(sabOff.db, NZO, dir, ['Manual.Movie.mkv'], untracked);
    await sabOff.worker.runOnce();
    expect(existsSync(join(dir, 'Manual.Movie.mkv'))).toBe(true);
    const appOff = setup({ autoDelete: () => true, writesOn: { ...ALL_WRITES_ON, radarr: false } });
    badRow(appOff.db, NZO, dir, ['Manual.Movie.mkv'], untracked);
    await appOff.worker.runOnce();
    expect(existsSync(join(dir, 'Manual.Movie.mkv'))).toBe(true);
    expect(appOff.sab.deleteHistory).not.toHaveBeenCalled();
    // No SABnzbd configured: its writes are off, so nothing is deleted.
    const raw = openDb(':memory:');
    const db = createDownloadsDb(raw);
    badRow(db, NZO, dir, ['Manual.Movie.mkv'], { ...untracked, app: null });
    const noSab = createReleaseWorker({
      db: raw, hook: { evaluate: async () => { throw new Error('unused'); } }, arr: setup().arr, sab: null, roots, lock: createLock(),
      log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }, writesOn: () => ({ ...ALL_WRITES_ON, sabnzbd: false }), autoDelete: () => true, now: () => NOW,
    });
    await noSab.runOnce();
    expect(existsSync(join(dir, 'Manual.Movie.mkv'))).toBe(true);
    expect(db.getByNzo(NZO)).toMatchObject({ status: 'waiting' });
  });

  it('auto-delete never marks a bad row deleted while files stay', async () => {
    // No files on record: nothing is deleted or removed from the queue.
    const empty = heldJob(NZO, 'Show.S01E02.2160p-GRP', ['Show.S01E02.mkv']);
    const a = setup({ autoDelete: () => true });
    badRow(a.db, NZO, empty, []);
    await a.worker.runOnce();
    expect(a.arr.sonarr.removeFromQueue).not.toHaveBeenCalled();
    expect(a.db.getByNzo(NZO)).toMatchObject({ status: 'waiting' });
    expect(existsSync(join(empty, 'Show.S01E02.mkv'))).toBe(true);
    // A file in the folder that isn't on record stays, and so does the row (noted, never retried).
    const dir = heldJob(NZO2, 'Other.S01E01.2160p', ['Other.S01E01.mkv', 'extra.bin']);
    const b = setup({ autoDelete: () => true });
    badRow(b.db, NZO2, dir, ['Other.S01E01.mkv']);
    await b.worker.runOnce();
    await b.worker.runOnce();
    expect(existsSync(join(dir, 'extra.bin'))).toBe(true);
    expect(b.db.getByNzo(NZO2)).toMatchObject({ status: 'waiting', queueId: null, wouldAutoDelete: false });
    expect(b.db.getByNzo(NZO2)!.files[0]!.notes.join(' ')).toMatch(/delete them by hand/);
    expect(b.arr.sonarr.removeFromQueue).toHaveBeenCalledTimes(1);
  });

  it('re-check skips an unchecked row James has decided on', async () => {
    const dir = heldJob(NZO, 'Show.S01E02.1080p-GRP', ['Show.S01E02.mkv']);
    const { db, worker } = setup({ queue: [queueItem(NZO)] });
    const row = unchecked(db, NZO, dir);
    db.updateHeld({ ...row, files: [{ ...badFile(join(dir, 'Show.S01E02.mkv')), decision: 'rejected' }] });
    expect((await worker.runOnce()).rechecked).toBe(0);
    expect(db.getByNzo(NZO)!.files[0]!.decision).toBe('rejected');
  });

  it('a failed queue removal deletes nothing and is tried again next run', async () => {
    const dir = heldJob(NZO, 'Show.S01E02.2160p-GRP', ['Show.S01E02.mkv']);
    const { db, arr, log, worker } = setup({ autoDelete: () => true });
    badRow(db, NZO, dir, ['Show.S01E02.mkv']);
    arr.sonarr.removeFromQueue.mockRejectedValueOnce(new Error('boom'));
    await worker.runOnce();
    expect(existsSync(join(dir, 'Show.S01E02.mkv'))).toBe(true);
    expect(db.getByNzo(NZO)).toMatchObject({ status: 'waiting', wouldAutoDelete: true });
    expect(log.warn).toHaveBeenCalled();
    await worker.runOnce();
    expect(db.getByNzo(NZO)).toMatchObject({ status: 'deleted' });
  });
});
