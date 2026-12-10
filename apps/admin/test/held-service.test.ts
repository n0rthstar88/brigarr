import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ImportCandidate, ManualImportFile, QueueItem } from '@brigarr/clients';
import { WRITES_OFF, type HeldFile, type HeldJob } from '@brigarr/contracts';
import { ConflictError, createLock } from '../src/server/apply-service';
import type { AdminSession } from '../src/server/auth-types';
import { BadRequestError, NotFoundError } from '../src/server/classification-service';
import { openDb } from '../src/server/db';
import { createDownloadsDb } from '../src/server/downloads-db';
import { createHeldService } from '../src/server/held-service';
import { createReleaseWorker } from '../src/server/release-worker';
import type { SabRoots } from '../src/server/probe';
import { ALL_WRITES_OFF, ALL_WRITES_ON, type WritesOn } from '../src/server/writes';

const NZO = '7379aba1-3001-4093-b308-a9d2a561e3ea';
const NOW = new Date('2026-11-25T10:00:00Z');
const JAMES: AdminSession = { sub: 'u1', name: 'James', groups: ['brigarr-admins'], expiresAt: Number.MAX_SAFE_INTEGER };
const EPS = [1001, 1002, 1003, 1004];
const NAMES = ['Show.S01E01.mkv', 'Show.S01E02.mkv', 'Show.S01E03.mkv', 'Show.S01E04.mkv'];

let tmp: string;
let roots: SabRoots;
let dir: string;
beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'brigarr-held-')));
  mkdirSync(join(tmp, 'complete/shows'), { recursive: true });
  roots = { complete: [join(tmp, 'complete')], held: { [join(tmp, 'complete')]: join(tmp, 'held') } };
  dir = join(tmp, 'held', NZO, 'Show.S01.1080p-GRP');
  mkdirSync(dir, { recursive: true });
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const file = (name: string, over: Partial<HeldFile> = {}): HeldFile => ({
  path: join(dir, name), name, verdict: 'subbed', reasons: [], language: 'subbed', audio: ['jpn'], subtitles: ['eng'],
  resolution: '1920x1080', runtimeMin: 24, expectedMin: 24, notes: [], decision: 'none', ...over,
});

const queueItem = (over: Partial<QueueItem> = {}): QueueItem => ({
  id: 7, downloadId: NZO.toUpperCase(), title: 'Show.S01.1080p-GRP', titleId: 42, episodeIds: EPS, state: 'importPending', status: 'warning', messages: [], outputPath: null, ...over,
});

const candidate = (name: string, i: number): ImportCandidate => ({
  path: join(dir, name), name, titleId: 42, episodeIds: [EPS[i]!], quality: { q: 1 }, languages: [{ id: 1 }], releaseGroup: 'GRP', rejections: [],
});

interface Opts {
  queue?: QueueItem[];
  candidates?: () => ImportCandidate[];
  writesOn?: WritesOn;
  tags?: Array<{ id: number; label: string }>;
}

function setup(opts: Opts = {}) {
  const raw = openDb(':memory:');
  const db = createDownloadsDb(raw);
  const mk = () => ({
    backup: vi.fn(async () => ({ name: 'backup.zip' })),
    queue: vi.fn(async () => opts.queue ?? [queueItem()]),
    manualImportCandidates: vi.fn(async (_q: { folder: string }) =>
      opts.candidates ? opts.candidates() : NAMES.map((n, i) => candidate(n, i)).filter((c) => existsSync(c.path))),
    // As the app does in move mode: the files leave the held folder.
    manualImport: vi.fn(async (files: ManualImportFile[]) => { for (const f of files) unlinkSync(f.path); }),
    removeFromQueue: vi.fn(async (_id: number, _o: { blocklist: boolean; search: boolean }) => true),
    tags: vi.fn(async () => opts.tags ?? [{ id: 3, label: 'keep' }]),
    createTag: vi.fn(async (label: string) => ({ id: 9, label })),
    edit: vi.fn(async () => {}),
  });
  const arr = { sonarr: mk(), radarr: mk() };
  const sab = { deleteHistory: vi.fn(async () => {}) };
  const lock = createLock();
  const held = createHeldService({ db: raw, arr, sab, roots, lock, writesOn: () => opts.writesOn ?? ALL_WRITES_ON, now: () => NOW });
  return { raw, db, arr, sab, lock, held };
}

/** A held job: the files on disk and its row. */
function job(db: ReturnType<typeof createDownloadsDb>, files: HeldFile[], over: Partial<HeldJob> = {}): HeldJob {
  for (const f of files) writeFileSync(f.path, 'x');
  return db.insertHeld({
    nzoId: NZO, name: 'Show.S01.1080p-GRP', category: 'shows', app: 'sonarr', downloadId: NZO.toUpperCase(), queueId: 7, title: 'Show.S01.1080p-GRP',
    reason: 'subbed', status: 'waiting', path: dir, files, heldAt: NOW.toISOString(), approvedAt: null, wouldAutoDelete: false, ...over,
  });
}

const body = (o: Partial<{ approve: string[]; approveAnyway: string[]; reject: string[]; blockRelease: boolean; pickMyself: boolean }>) =>
  ({ approve: [], approveAnyway: [], reject: [], blockRelease: false, pickMyself: false, ...o });
const p = (name: string) => join(dir, name);

const logRows = (raw: ReturnType<typeof openDb>) =>
  raw.prepare('SELECT who_sub, who_name, action, target, after_json FROM change_log ORDER BY id').all() as Array<{ who_sub: string; who_name: string; action: string; target: string; after_json: string }>;

function untouched(s: ReturnType<typeof setup>, before: HeldJob) {
  expect(s.db.getHeld(before.id)).toEqual(before);
  for (const f of before.files) expect(existsSync(f.path)).toBe(true);
  for (const a of [s.arr.sonarr, s.arr.radarr]) {
    expect(a.backup).not.toHaveBeenCalled();
    expect(a.manualImport).not.toHaveBeenCalled();
    expect(a.removeFromQueue).not.toHaveBeenCalled();
    expect(a.edit).not.toHaveBeenCalled();
  }
  expect(s.sab.deleteHistory).not.toHaveBeenCalled();
  expect(logRows(s.raw)).toEqual([]);
}

describe('held service decide', () => {
  it('a held copy James named on the Import screen is approved with that title (final review I1)', async () => {
    const s = setup();
    const f = file(NAMES[0]!);
    const row = job(s.db, [f], { downloadId: null, queueId: null, named: { app: 'sonarr', titleId: 42, episodes: { [p(NAMES[0]!)]: [EPS[0]!] } } });
    await s.held.decide(row.id, body({ approve: [p(NAMES[0]!)] }), JAMES);
    expect(s.arr.sonarr.manualImportCandidates).toHaveBeenCalledWith({ folder: dir });
    expect(s.arr.sonarr.manualImport.mock.calls[0]![0]).toEqual([
      { path: p(NAMES[0]!), titleId: 42, episodeIds: [EPS[0]], quality: { q: 1 }, languages: [{ id: 1 }], releaseGroup: 'GRP' },
    ]);
  });

  // 2026-12-09 (As Told By Ginger S01E14-E16): Sonarr throws a NullReferenceException on a manual import that names
  // a download id it no longer tracks, so a named import sends the id only while the app's queue still has it.
  it('a named held copy its app dropped from the queue is imported without the download id', async () => {
    const s = setup({ queue: [] });
    const f = file(NAMES[0]!);
    const row = job(s.db, [f], { named: { app: 'sonarr', titleId: 42, episodes: { [p(NAMES[0]!)]: [EPS[0]!] } } });
    await s.held.decide(row.id, body({ approve: [p(NAMES[0]!)] }), JAMES);
    expect(s.arr.sonarr.manualImport.mock.calls[0]![0]).toEqual([
      { path: p(NAMES[0]!), titleId: 42, episodeIds: [EPS[0]], quality: { q: 1 }, languages: [{ id: 1 }], releaseGroup: 'GRP' },
    ]);
  });

  it('a named held copy still in its app\'s queue keeps the download id', async () => {
    const s = setup();
    const f = file(NAMES[0]!);
    const row = job(s.db, [f], { named: { app: 'sonarr', titleId: 42, episodes: { [p(NAMES[0]!)]: [EPS[0]!] } } });
    await s.held.decide(row.id, body({ approve: [p(NAMES[0]!)] }), JAMES);
    expect(s.arr.sonarr.manualImport.mock.calls[0]![0]).toEqual([
      { path: p(NAMES[0]!), titleId: 42, episodeIds: [EPS[0]], quality: { q: 1 }, languages: [{ id: 1 }], releaseGroup: 'GRP', downloadId: NZO.toUpperCase() },
    ]);
  });

  it('approve 3 of a 4-file pack imports 3 and leaves 1 waiting', async () => {
    const s = setup();
    const row = job(s.db, NAMES.map((n) => file(n)));
    const res = await s.held.decide(row.id, body({ approve: NAMES.slice(0, 3).map(p) }), JAMES);
    expect(s.arr.sonarr.backup).toHaveBeenCalledTimes(1);
    expect(s.arr.sonarr.manualImportCandidates).toHaveBeenCalledWith({ folder: dir });
    expect(s.arr.sonarr.manualImport).toHaveBeenCalledTimes(1);
    expect(s.arr.sonarr.manualImport.mock.calls[0]![0]).toEqual(NAMES.slice(0, 3).map((n, i) => ({
      path: p(n), titleId: 42, episodeIds: [EPS[i]], quality: { q: 1 }, languages: [{ id: 1 }], releaseGroup: 'GRP', downloadId: NZO.toUpperCase(),
    })));
    // The subbed tag goes on the title (made because it didn't exist).
    expect(s.arr.sonarr.createTag).toHaveBeenCalledWith('subbed');
    expect(s.arr.sonarr.edit).toHaveBeenCalledWith({ ids: [42], tags: [9], applyTags: 'add' });
    expect(s.arr.sonarr.removeFromQueue).not.toHaveBeenCalled();
    expect(res).toMatchObject({ status: 'waiting', approvedAt: NOW.toISOString() });
    expect(res.files.map((f) => f.decision)).toEqual(['approved', 'approved', 'approved', 'none']);
    expect(s.db.getHeld(row.id)).toEqual(res);
    expect(existsSync(p(NAMES[3]!))).toBe(true);
    expect(logRows(s.raw)).toMatchObject([{ who_sub: 'u1', who_name: 'James', action: 'downloads.approve', target: `held:${NZO}` }]);
    expect(JSON.parse(logRows(s.raw)[0]!.after_json)).toMatchObject({ files: NAMES.slice(0, 3), backup: 'backup.zip', tagged: 'subbed' });

    // The last one: the job is done; the app's import closes its queue item, so Brigarr removes nothing.
    s.arr.sonarr.tags.mockResolvedValue([{ id: 9, label: 'subbed' }]);
    const done = await s.held.decide(row.id, body({ approve: [p(NAMES[3]!)] }), JAMES);
    expect(done.status).toBe('done');
    expect(s.arr.sonarr.createTag).toHaveBeenCalledTimes(1);
    expect(s.arr.sonarr.removeFromQueue).not.toHaveBeenCalled();
    expect(existsSync(join(tmp, 'held', NZO))).toBe(false);
    // Decided files can't be decided again.
    await expect(s.held.decide(row.id, body({ approve: [p(NAMES[3]!)] }), JAMES)).rejects.toThrow(ConflictError);
  });

  it('approve a pass file of a held pack is an import with no subbed tag', async () => {
    const s = setup();
    const row = job(s.db, [file(NAMES[0]!, { verdict: 'pass', language: 'english', audio: ['eng'], subtitles: [] }), file(NAMES[1]!)]);
    await s.held.decide(row.id, body({ approve: [p(NAMES[0]!)] }), JAMES);
    expect(s.arr.sonarr.manualImport).toHaveBeenCalledTimes(1);
    expect(s.arr.sonarr.edit).not.toHaveBeenCalled();
  });

  it('reject with blockRelease blocklists and searches once', async () => {
    const s = setup();
    const nfo = file('Show.S01.nfo', { verdict: 'pass', language: 'english', notes: ['Not a video file'] });
    const row = job(s.db, [...NAMES.map((n) => file(n)), nfo]);
    const res = await s.held.decide(row.id, body({ reject: NAMES.map(p), blockRelease: true }), JAMES);
    expect(s.arr.sonarr.removeFromQueue).toHaveBeenCalledTimes(1);
    expect(s.arr.sonarr.removeFromQueue).toHaveBeenCalledWith(7, { blocklist: true, search: true });
    expect(s.arr.sonarr.backup).toHaveBeenCalledTimes(1);
    expect(s.arr.sonarr.manualImport).not.toHaveBeenCalled();
    for (const n of NAMES) expect(existsSync(p(n))).toBe(false);
    // A side file needs no decision; it is left (never a recursive delete).
    expect(existsSync(nfo.path)).toBe(true);
    expect(res.status).toBe('deleted');
    expect(res.files.map((f) => f.decision)).toEqual(['rejected', 'rejected', 'rejected', 'rejected', 'none']);
    expect(logRows(s.raw).map((r) => r.action)).toEqual(['downloads.reject', 'downloads.block-release']);
  });

  it('reject finishes when the app already dropped the queue item (removeFromQueue answers false)', async () => {
    const s = setup();
    s.arr.sonarr.removeFromQueue.mockResolvedValueOnce(false);
    const row = job(s.db, NAMES.map((n) => file(n)));
    const res = await s.held.decide(row.id, body({ reject: NAMES.map(p) }), JAMES);
    expect(s.arr.sonarr.removeFromQueue).toHaveBeenCalledWith(7, { blocklist: true, search: false });
    expect(res).toMatchObject({ status: 'deleted', queueId: null, wouldAutoDelete: false });
    for (const n of NAMES) expect(existsSync(p(n))).toBe(false);
  });

  it('reject with pickMyself blocklists without search', async () => {
    const s = setup();
    const row = job(s.db, NAMES.map((n) => file(n)));
    const res = await s.held.decide(row.id, body({ reject: NAMES.map(p), blockRelease: true, pickMyself: true }), JAMES);
    expect(s.arr.sonarr.removeFromQueue).toHaveBeenCalledTimes(1);
    expect(s.arr.sonarr.removeFromQueue).toHaveBeenCalledWith(7, { blocklist: true, search: false });
    expect(res).toMatchObject({ status: 'deleted', queueId: null, wouldAutoDelete: false });
    for (const n of NAMES) expect(existsSync(p(n))).toBe(false);
    const rows = logRows(s.raw);
    expect(rows.map((r) => r.action)).toEqual(['downloads.reject', 'downloads.block-release']);
    expect(JSON.parse(rows[1]!.after_json)).toMatchObject({ blocklist: true, search: false });

    // pickMyself alone means the same (block, no search); on a job with nothing decided it only blocks.
    mkdirSync(dir, { recursive: true });
    const t = setup();
    const other = job(t.db, NAMES.map((n) => file(n)));
    const kept = await t.held.decide(other.id, body({ pickMyself: true }), JAMES);
    expect(t.arr.sonarr.removeFromQueue).toHaveBeenCalledWith(7, { blocklist: true, search: false });
    expect(kept).toMatchObject({ status: 'waiting', queueId: null });
    // Untracked: there is no release to block.
    const u = setup();
    const untracked = job(u.db, NAMES.map((n) => file(n)), { queueId: null });
    await expect(u.held.decide(untracked.id, body({ reject: [p(NAMES[0]!)], pickMyself: true }), JAMES)).rejects.toThrow(BadRequestError);
    expect(u.arr.sonarr.removeFromQueue).not.toHaveBeenCalled();
  });

  // 2026-12-09: without a blocklist the app grabbed the same release again a minute later (As Told By Ginger S03).
  it('rejecting every file without blockRelease takes it out of the queue, blocklisted, without search', async () => {
    const s = setup();
    const row = job(s.db, NAMES.map((n) => file(n)));
    const res = await s.held.decide(row.id, body({ reject: NAMES.map(p) }), JAMES);
    expect(s.arr.sonarr.removeFromQueue).toHaveBeenCalledTimes(1);
    expect(s.arr.sonarr.removeFromQueue).toHaveBeenCalledWith(7, { blocklist: true, search: false });
    expect(res.status).toBe('deleted');
    expect(existsSync(join(tmp, 'held', NZO))).toBe(false);
    expect(existsSync(join(tmp, 'held'))).toBe(true);
  });

  it('a partial reject only deletes those files and leaves the rest waiting', async () => {
    const s = setup();
    const row = job(s.db, NAMES.map((n) => file(n)));
    const res = await s.held.decide(row.id, body({ reject: [p(NAMES[0]!)] }), JAMES);
    expect(existsSync(p(NAMES[0]!))).toBe(false);
    expect(existsSync(p(NAMES[1]!))).toBe(true);
    expect(s.arr.sonarr.removeFromQueue).not.toHaveBeenCalled();
    expect(res.status).toBe('waiting');
  });

  it('reject never follows a link: the link goes, its target stays', async () => {
    const outside = join(tmp, 'outside.mkv');
    writeFileSync(outside, 'keep');
    const s = setup();
    const link = file('link.mkv', { verdict: 'not-verified', language: 'not-verified', notes: ['link or special file not checked'] });
    const row = job(s.db, [file(NAMES[0]!)]);
    symlinkSync(outside, link.path);
    s.db.updateHeld({ ...row, files: [...row.files, link] });
    await s.held.decide(row.id, body({ reject: [p(NAMES[0]!), link.path] }), JAMES);
    expect(existsSync(link.path)).toBe(false);
    expect(readFileSync(outside, 'utf8')).toBe('keep');
  });

  it('a rejected file outside held/ refuses the whole decision', async () => {
    const s = setup();
    const inPlace = join(tmp, 'complete/shows/.brigarr-unchecked-Show');
    mkdirSync(inPlace);
    const f = { ...file(NAMES[0]!), path: join(inPlace, NAMES[0]!) };
    const row = job(s.db, [f], { path: inPlace, app: null, downloadId: null, queueId: null, reason: 'unknown-title' });
    await expect(s.held.decide(row.id, body({ reject: [f.path] }), JAMES)).rejects.toThrow(/not in a held folder/);
    untouched(s, row);
  });

  it('a bad job partly decided by James is no longer flagged for automatic delete', async () => {
    const s = setup();
    const row = job(s.db, [file(NAMES[0]!, { verdict: 'bad', reasons: ['size'] }), file(NAMES[1]!, { verdict: 'bad', reasons: ['size'] })], { reason: 'bad', wouldAutoDelete: true });
    const res = await s.held.decide(row.id, body({ reject: [p(NAMES[0]!)] }), JAMES);
    expect(res).toMatchObject({ status: 'waiting', reason: 'bad', wouldAutoDelete: false });
  });

  it('approve anyway refused for sample and junk', async () => {
    const s = setup();
    const row = job(s.db, [
      file('Show.S01E01.sample.mkv', { verdict: 'bad', reasons: ['sample'] }),
      file('setup.exe', { verdict: 'bad', reasons: ['junk'], language: 'not-verified' }),
      file('Show.S01E02.mkv', { verdict: 'bad', reasons: ['resolution', 'other-language'], language: 'other-language' }),
    ], { reason: 'bad', wouldAutoDelete: true });
    for (const name of ['Show.S01E01.sample.mkv', 'setup.exe', 'Show.S01E02.mkv']) {
      await expect(s.held.decide(row.id, body({ approveAnyway: [p(name)] }), JAMES)).rejects.toThrow(BadRequestError);
    }
    untouched(s, row);
  });

  it('approve refused on a bad file without anyway', async () => {
    const s = setup();
    const row = job(s.db, [file(NAMES[0]!, { verdict: 'bad', reasons: ['resolution'], resolution: '3840x2160' }), file(NAMES[1]!)], { reason: 'bad', wouldAutoDelete: true });
    await expect(s.held.decide(row.id, body({ approve: [p(NAMES[0]!), p(NAMES[1]!)] }), JAMES)).rejects.toThrow(BadRequestError);
    untouched(s, row);
  });

  it('approve anyway on a bad subtitled file is also the yes to subtitles (R21)', async () => {
    const s = setup();
    const row = job(s.db, [
      file(NAMES[0]!, { verdict: 'bad', reasons: ['resolution'], resolution: '3840x2160' }),
      file(NAMES[1]!, { verdict: 'bad', reasons: ['length'], language: 'not-verified', audio: ['und'] }),
    ], { reason: 'bad', wouldAutoDelete: true });
    const res = await s.held.decide(row.id, body({ approveAnyway: [p(NAMES[0]!), p(NAMES[1]!)] }), JAMES);
    expect(s.arr.sonarr.manualImport).toHaveBeenCalledTimes(1);
    expect(s.arr.sonarr.edit).toHaveBeenCalledWith({ ids: [42], tags: [9], applyTags: 'add' });
    expect(res).toMatchObject({ status: 'done', approvedAt: NOW.toISOString() });
    expect(res.files.map((f) => f.decision)).toEqual(['approved-anyway', 'approved-anyway']);
    const rows = logRows(s.raw);
    expect(rows.map((r) => r.action)).toEqual(['downloads.approve-anyway']);
    expect(JSON.parse(rows[0]!.after_json).files).toEqual([
      { name: NAMES[0], note: 'approved anyway: resolution; also subtitled' },
      { name: NAMES[1], note: 'approved anyway: length; English not confirmed' },
    ]);
  });

  it('approve when the queue item vanished', async () => {
    const s = setup({ queue: [] });
    const row = job(s.db, NAMES.map((n) => file(n)));
    await expect(s.held.decide(row.id, body({ approve: [p(NAMES[0]!)], reject: [p(NAMES[1]!)] }), JAMES))
      .rejects.toThrow('Sonarr no longer tracks this download; find it on the Import screen.');
    expect(s.arr.sonarr.manualImport).not.toHaveBeenCalled();
    expect(s.arr.sonarr.backup).not.toHaveBeenCalled();
    expect(s.arr.sonarr.removeFromQueue).not.toHaveBeenCalled();
    expect(existsSync(p(NAMES[1]!))).toBe(true);
    expect(s.db.getHeld(row.id)).toMatchObject({ status: 'waiting', reason: 'unknown-title' });
    expect(s.db.getHeld(row.id)!.files.every((f) => f.decision === 'none')).toBe(true);
  });

  it('writes off: decide refused with WRITES_OFF and nothing changes', async () => {
    for (const writesOn of [ALL_WRITES_OFF, { ...ALL_WRITES_ON, sonarr: false }]) {
      const s = setup({ writesOn });
      const row = job(s.db, NAMES.map((n) => file(n)));
      for (const b of [body({ approve: [p(NAMES[0]!)] }), body({ reject: [p(NAMES[0]!)] }), body({ reject: NAMES.map(p), blockRelease: true })]) {
        await expect(s.held.decide(row.id, b, JAMES)).rejects.toThrow(WRITES_OFF);
      }
      untouched(s, row);
    }
    // An untracked job needs SABnzbd writes to clear its history once it is finished.
    const s = setup({ writesOn: { ...ALL_WRITES_ON, sabnzbd: false } });
    const row = job(s.db, [file(NAMES[0]!)], { downloadId: null, queueId: null, category: 'manual' });
    await expect(s.held.decide(row.id, body({ reject: [p(NAMES[0]!)] }), JAMES)).rejects.toThrow(WRITES_OFF);
    untouched(s, row);
  });

  it('every path must be a file of that job, at most one decision each; anything else is 400 and changes nothing', async () => {
    const s = setup();
    const row = job(s.db, NAMES.map((n) => file(n)));
    const bad = [
      body({ approve: [join(tmp, 'elsewhere.mkv')] }),
      body({ approve: [`${dir}/../Show.S01.1080p-GRP/${NAMES[0]}`] }),
      body({ approve: [p(NAMES[0]!)], reject: [p(NAMES[0]!)] }),
      body({ approve: [p(NAMES[0]!), p(NAMES[0]!)] }),
      body({}),
    ];
    for (const b of bad) await expect(s.held.decide(row.id, b, JAMES)).rejects.toThrow(BadRequestError);
    untouched(s, row);
    await expect(s.held.decide(row.id + 1, body({ approve: [p(NAMES[0]!)] }), JAMES)).rejects.toThrow(NotFoundError);
  });

  it('blockRelease needs an app queue item', async () => {
    const s = setup();
    const row = job(s.db, [file(NAMES[0]!)], { downloadId: null, queueId: null, category: 'manual' });
    await expect(s.held.decide(row.id, body({ reject: [p(NAMES[0]!)], blockRelease: true }), JAMES)).rejects.toThrow(BadRequestError);
    untouched(s, row);
  });

  it('an untracked job rejected in full: files deleted, SABnzbd history cleared, nothing removed from a queue', async () => {
    const s = setup();
    const row = job(s.db, [file(NAMES[0]!)], { downloadId: null, queueId: null, category: 'manual' });
    const res = await s.held.decide(row.id, body({ reject: [p(NAMES[0]!)] }), JAMES);
    expect(s.sab.deleteHistory).toHaveBeenCalledWith(NZO, false);
    expect(s.arr.sonarr.removeFromQueue).not.toHaveBeenCalled();
    expect(existsSync(join(tmp, 'held', NZO))).toBe(false);
    expect(res.status).toBe('deleted');
  });

  it('a row marked "Import may be partial" is decided normally; a file already imported refuses the approval (R40)', async () => {
    const s = setup();
    const note = 'Import may be partial — check Sonarr before deciding';
    const row = job(s.db, NAMES.slice(0, 2).map((n) => file(n, { verdict: 'pass', language: 'english', notes: [note] })), { reason: 'not-verified' });
    // The first file was imported before the crash: the app no longer offers it.
    unlinkSync(p(NAMES[0]!));
    await expect(s.held.decide(row.id, body({ approve: NAMES.slice(0, 2).map(p) }), JAMES))
      .rejects.toThrow(`Sonarr does not offer this file for import: ${NAMES[0]}`);
    expect(s.arr.sonarr.manualImport).not.toHaveBeenCalled();
    expect(s.db.getHeld(row.id)).toEqual(row);
    // The other file alone imports.
    const res = await s.held.decide(row.id, body({ approve: [p(NAMES[1]!)] }), JAMES);
    expect(s.arr.sonarr.manualImport).toHaveBeenCalledTimes(1);
    expect(res.files.map((f) => f.decision)).toEqual(['none', 'approved']);
  });

  it('a failed import keeps the approval on show, rejects nothing, and the same approval can be sent again', async () => {
    const s = setup();
    const row = job(s.db, NAMES.map((n) => file(n)));
    s.arr.sonarr.manualImport.mockRejectedValueOnce(new Error('boom'));
    await expect(s.held.decide(row.id, body({ approve: [p(NAMES[0]!)], reject: [p(NAMES[1]!)] }), JAMES)).rejects.toThrow(/check Sonarr/);
    expect(existsSync(p(NAMES[1]!))).toBe(true);
    const after = s.db.getHeld(row.id)!;
    expect(after).toMatchObject({ status: 'waiting', reason: 'not-verified', wouldAutoDelete: false });
    expect(after.files.map((f) => f.decision)).toEqual(['approved', 'none', 'none', 'none']);
    expect(after.files[0]!.notes.join(' ')).toMatch(/Import failed — check Sonarr/);
    // Approving it again works; rejecting the rest then finishes the job as done.
    await s.held.decide(row.id, body({ approve: [p(NAMES[0]!)] }), JAMES);
    expect(s.arr.sonarr.manualImport).toHaveBeenCalledTimes(2);
    expect(s.db.getHeld(row.id)!.files[0]!.notes).toEqual([]);
    const res = await s.held.decide(row.id, body({ reject: NAMES.slice(1).map(p) }), JAMES);
    expect(res.status).toBe('done');
    expect(s.arr.sonarr.removeFromQueue).not.toHaveBeenCalled();
  });

  it('failed import, then auto-delete on: the worker deletes nothing and James\'s decisions are still shown', async () => {
    const s = setup();
    const row = job(s.db, [file(NAMES[0]!, { verdict: 'bad', reasons: ['length'] }), file(NAMES[1]!, { verdict: 'bad', reasons: ['size'] })], { reason: 'bad', wouldAutoDelete: true });
    s.arr.sonarr.manualImport.mockRejectedValueOnce(new Error('timeout'));
    await expect(s.held.decide(row.id, body({ approveAnyway: [p(NAMES[0]!)] }), JAMES)).rejects.toThrow(ConflictError);
    const worker = createReleaseWorker({
      db: s.raw, hook: { evaluate: async () => { throw new Error('unused'); } }, arr: s.arr, sab: s.sab, roots, lock: s.lock,
      writesOn: () => ALL_WRITES_ON, autoDelete: () => true, log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }, now: () => NOW,
    });
    await worker.runOnce();
    await worker.runOnce();
    expect(s.arr.sonarr.removeFromQueue).not.toHaveBeenCalled();
    for (const n of NAMES.slice(0, 2)) expect(existsSync(p(n))).toBe(true);
    expect(s.held.list()[0]!.files.map((f) => f.decision)).toEqual(['approved-anyway', 'none']);
    expect(s.held.list()[0]).toMatchObject({ status: 'waiting', wouldAutoDelete: false });
  });

  it('a refused approval (app unreachable or a file not offered) also takes the job off the auto-delete switch', async () => {
    const s = setup();
    const row = job(s.db, [file(NAMES[0]!, { verdict: 'bad', reasons: ['length'] })], { reason: 'bad', wouldAutoDelete: true });
    s.arr.sonarr.queue.mockRejectedValueOnce(new Error('down'));
    await expect(s.held.decide(row.id, body({ approveAnyway: [p(NAMES[0]!)] }), JAMES)).rejects.toThrow(/Nothing was imported/);
    expect(s.db.getHeld(row.id)).toMatchObject({ status: 'waiting', reason: 'not-verified', wouldAutoDelete: false });
    expect(s.arr.sonarr.manualImport).not.toHaveBeenCalled();
    expect(existsSync(p(NAMES[0]!))).toBe(true);
  });

  it('a refused approval, then a failed blockRelease: the job stays off auto-delete and the worker deletes nothing', async () => {
    const s = setup();
    const row = job(s.db, [file(NAMES[0]!, { verdict: 'bad', reasons: ['length'] })], { reason: 'bad', wouldAutoDelete: true });
    s.arr.sonarr.queue.mockRejectedValueOnce(new Error('down'));
    await expect(s.held.decide(row.id, body({ approveAnyway: [p(NAMES[0]!)] }), JAMES)).rejects.toThrow(/Nothing was imported/);
    s.arr.sonarr.removeFromQueue.mockRejectedValueOnce(new Error('boom'));
    await expect(s.held.decide(row.id, body({ blockRelease: true }), JAMES)).rejects.toThrow(/try again/);
    expect(s.db.getHeld(row.id)).toMatchObject({ status: 'waiting', wouldAutoDelete: false });
    const worker = createReleaseWorker({
      db: s.raw, hook: { evaluate: async () => { throw new Error('unused'); } }, arr: s.arr, sab: s.sab, roots, lock: s.lock,
      writesOn: () => ALL_WRITES_ON, autoDelete: () => true, log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }, now: () => NOW,
    });
    await worker.runOnce();
    expect(s.arr.sonarr.removeFromQueue).toHaveBeenCalledTimes(1);
    expect(existsSync(p(NAMES[0]!))).toBe(true);
    expect(s.db.getHeld(row.id)).toMatchObject({ status: 'waiting', wouldAutoDelete: false });
  });

  it('blockRelease then reject the rest finishes the job without a second removal', async () => {
    const s = setup();
    const row = job(s.db, NAMES.map((n) => file(n, { verdict: 'bad', reasons: ['size'] })), { reason: 'bad', wouldAutoDelete: true });
    const first = await s.held.decide(row.id, body({ reject: [p(NAMES[0]!)], blockRelease: true }), JAMES);
    expect(first).toMatchObject({ status: 'waiting', queueId: null, wouldAutoDelete: false });
    expect(s.arr.sonarr.removeFromQueue).toHaveBeenCalledTimes(1);
    const res = await s.held.decide(row.id, body({ reject: NAMES.slice(1).map(p) }), JAMES);
    expect(res.status).toBe('deleted');
    expect(s.arr.sonarr.removeFromQueue).toHaveBeenCalledTimes(1);
    expect(existsSync(join(tmp, 'held', NZO))).toBe(false);
  });

  it('blockRelease on an unchecked row keeps it waiting and listed; file decisions there are refused', async () => {
    const s = setup();
    writeFileSync(p(NAMES[0]!), 'x');
    const row = job(s.db, [], { reason: 'unchecked' });
    await expect(s.held.decide(row.id, body({ reject: [p(NAMES[0]!)] }), JAMES)).rejects.toThrow(BadRequestError);
    await expect(s.held.decide(row.id, body({}), JAMES)).rejects.toThrow('Nothing here to decide yet.');
    const res = await s.held.decide(row.id, body({ blockRelease: true }), JAMES);
    expect(s.arr.sonarr.removeFromQueue).toHaveBeenCalledWith(7, { blocklist: true, search: true });
    expect(res).toMatchObject({ status: 'waiting', reason: 'unchecked', queueId: null, wouldAutoDelete: false });
    expect(s.held.list().map((r) => r.id)).toEqual([row.id]);
    expect(existsSync(p(NAMES[0]!))).toBe(true);
    // Only side files: nothing to decide either.
    const t = setup();
    const side = job(t.db, [file('Show.S01.nfo', { verdict: 'pass', language: 'english' })]);
    await expect(t.held.decide(side.id, body({ reject: [p('Show.S01.nfo')] }), JAMES)).rejects.toThrow('Nothing here to decide yet.');
  });

  it('a job with no app needs SABnzbd writes on for any delete (R44)', async () => {
    const s = setup({ writesOn: { ...ALL_WRITES_ON, sabnzbd: false } });
    const row = job(s.db, NAMES.slice(0, 2).map((n) => file(n)), { app: null, downloadId: null, queueId: null, reason: 'unknown-title' });
    await expect(s.held.decide(row.id, body({ reject: [p(NAMES[0]!)] }), JAMES)).rejects.toThrow(WRITES_OFF);
    untouched(s, row);
  });

  it('a failed queue removal keeps the decisions, waits, and a second try finishes it', async () => {
    const s = setup();
    const row = job(s.db, NAMES.map((n) => file(n)));
    s.arr.sonarr.removeFromQueue.mockRejectedValueOnce(new Error('boom'));
    await expect(s.held.decide(row.id, body({ reject: NAMES.map(p) }), JAMES)).rejects.toThrow(/try again/);
    for (const n of NAMES) expect(existsSync(p(n))).toBe(false);
    expect(s.db.getHeld(row.id)).toMatchObject({ status: 'waiting' });
    const res = await s.held.decide(row.id, body({}), JAMES);
    expect(s.arr.sonarr.removeFromQueue).toHaveBeenLastCalledWith(7, { blocklist: true, search: false });
    expect(res.status).toBe('deleted');
  });

  it('refuses while another change holds the lock', async () => {
    const s = setup();
    const row = job(s.db, NAMES.map((n) => file(n)));
    const release = s.lock.tryAcquire({ kind: 'move', planKind: null, label: 'Moving titles' })!;
    await expect(s.held.decide(row.id, body({ approve: [p(NAMES[0]!)] }), JAMES)).rejects.toThrow(ConflictError);
    release();
    untouched(s, row);
  });

  it('a failed backup changes nothing', async () => {
    const s = setup();
    const row = job(s.db, NAMES.map((n) => file(n)));
    s.arr.sonarr.backup.mockRejectedValueOnce(new Error('boom'));
    await expect(s.held.decide(row.id, body({ reject: [p(NAMES[0]!)] }), JAMES)).rejects.toThrow(ConflictError);
    expect(existsSync(p(NAMES[0]!))).toBe(true);
    expect(s.db.getHeld(row.id)).toEqual(row);
  });
});

describe('held service list and auto-delete switch', () => {
  it('lists held jobs, every bad one marked wouldAutoDelete', () => {
    const s = setup();
    const row = job(s.db, [file(NAMES[0]!, { verdict: 'bad', reasons: ['size'] })], { reason: 'bad', wouldAutoDelete: true });
    expect(s.held.list()).toEqual([row]);
  });

  it('auto-delete starts off; switching it is saved and logged', () => {
    const s = setup();
    expect(s.held.autoDelete()).toBe(false);
    s.held.setAutoDelete(true, JAMES);
    expect(s.held.autoDelete()).toBe(true);
    const again = createHeldService({ db: s.raw, arr: s.arr, sab: s.sab, roots, lock: s.lock, writesOn: () => ALL_WRITES_ON });
    expect(again.autoDelete()).toBe(true);
    s.held.setAutoDelete(false, JAMES);
    expect(s.held.autoDelete()).toBe(false);
    expect(logRows(s.raw)).toMatchObject([
      { who_name: 'James', action: 'settings.auto-delete', target: 'downloads.autoDelete', after_json: 'true' },
      { who_name: 'James', action: 'settings.auto-delete', target: 'downloads.autoDelete', after_json: 'false' },
    ]);
  });
});
