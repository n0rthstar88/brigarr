import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EpisodeInfo, ImportCandidate, LookupResult, ManualImportFile, QueueItem } from '@brigarr/clients';
import { BRIGARR_PROFILE_NAME, type HeldJob, type LibraryItem, type ProbeFile } from '@brigarr/contracts';
import { ConflictError, createLock } from '../src/server/apply-service';
import { BadRequestError } from '../src/server/classification-service';
import { openDb } from '../src/server/db';
import { createDownloadsDb } from '../src/server/downloads-db';
import { createHookService } from '../src/server/hook-service';
import { createImportService, guessFor } from '../src/server/import-service';
import { createLibraryService } from '../src/server/library-service';
import type { SabRoots } from '../src/server/probe';
import { ALL_WRITES_ON, type WritesOn } from '../src/server/writes';
import { james, makeItem } from './helpers';

const NZO = '7379aba1-3001-4093-b308-a9d2a561e3ea';
const NZO2 = '4959e4e0-4f52-4ebe-ba6f-79a568dc0648';
const NOW = new Date('2026-11-25T10:00:00Z');
const MB = 1_000_000;

let tmp: string;
let roots: SabRoots;
let job: string;
beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'brigarr-import-')));
  roots = { complete: [join(tmp, 'complete')], held: { [join(tmp, 'complete')]: join(tmp, 'held') } };
  job = join(tmp, 'complete/shows/Show.S01E05.1080p-GRP');
  mkdirSync(job, { recursive: true });
  mkdirSync(join(tmp, 'held'), { recursive: true });
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

/** English 1080p, 24 min; a name with SUBBED is Japanese audio with English subtitles. */
async function probe(path: string): Promise<ProbeFile> {
  const name = path.split('/').pop()!;
  const subbed = /SUBBED/.test(name);
  return {
    path, name, bytes: 240 * MB, durationSec: 24 * 60,
    streams: [
      { index: 0, type: 'video', codec: 'h264', language: null, title: null, forced: false, width: 1920, height: 1080 },
      { index: 1, type: 'audio', codec: 'aac', language: subbed ? 'jpn' : 'eng', title: null, forced: false, width: null, height: null },
      ...(subbed ? [{ index: 2, type: 'subtitle' as const, codec: 'ass', language: 'eng', title: null, forced: false, width: null, height: null }] : []),
    ],
  };
}

const queueItem = (over: Partial<QueueItem> = {}): QueueItem => ({
  id: 7, downloadId: NZO.toUpperCase(), title: 'Show.S01E05.1080p-GRP', titleId: 42, episodeIds: [1005], state: 'importPending',
  status: 'warning', messages: [], outputPath: job, ...over,
});

const EPISODES: EpisodeInfo[] = [
  { id: 1001, season: 1, episode: 1, absolute: 1 },
  { id: 1002, season: 1, episode: 2, absolute: 2 },
  { id: 1005, season: 1, episode: 5, absolute: 5 },
  { id: 2003, season: 2, episode: 3, absolute: 29 },
];

interface Opts {
  sonarrQueue?: QueueItem[];
  radarrQueue?: QueueItem[];
  hookRename?: (from: string, to: string) => Promise<void>;
  candidates?: (q: { folder: string; titleId?: number; season?: number }) => ImportCandidate[];
  writesOn?: WritesOn;
  library?: LibraryItem[];
  sonarrLookup?: LookupResult[];
  radarrLookup?: LookupResult[];
  addUrl?: (url: string, cat: string) => Promise<string>;
}

async function setup(opts: Opts = {}) {
  const raw = openDb(':memory:');
  const db = createDownloadsDb(raw);
  const candidate = (path: string, titleId = 42): ImportCandidate => ({
    path, name: path.split('/').pop()!, titleId, episodeIds: [1005], quality: { q: 1 }, languages: [{ id: 1 }], releaseGroup: 'GRP', rejections: [],
  });
  const mk = (app: 'sonarr' | 'radarr') => ({
    backup: vi.fn(async () => ({ name: `${app}-backup.zip` })),
    queue: vi.fn(async () => (app === 'sonarr' ? opts.sonarrQueue ?? [] : opts.radarrQueue ?? [])),
    manualImportCandidates: vi.fn(async (q: { folder: string; titleId?: number; season?: number }) => {
      if (opts.candidates) return opts.candidates(q);
      const { readdirSync } = await import('node:fs');
      return readdirSync(q.folder).map((n) => candidate(join(q.folder, n), q.titleId));
    }),
    manualImport: vi.fn(async (files: ManualImportFile[]) => { for (const f of files) unlinkSync(f.path); }),
    removeFromQueue: vi.fn(async (_id: number, _o: { blocklist: boolean; search: boolean }) => true),
    lookup: vi.fn(async (_term: string) => (app === 'sonarr' ? opts.sonarrLookup ?? [] : opts.radarrLookup ?? [])),
    addTitle: vi.fn(async (_r: LookupResult, _o: { rootFolderPath: string; qualityProfileId: number }) => 900),
    episodes: vi.fn(async (_id: number) => EPISODES),
    title: vi.fn(async (_id: number) => ({ runtimeMin: 24, originalLanguage: 'Japanese' })),
    rootFolders: vi.fn(async () => [
      { id: 1, path: '/data3/Media-Server/Shows/Shows', freeSpace: 1, accessible: true },
      { id: 2, path: '/data3/Media-Server/Kids/Shows', freeSpace: 1, accessible: true },
      { id: 3, path: '/data3/Media-Server/Movies/Movies', freeSpace: 1, accessible: true },
    ]),
    qualityProfiles: vi.fn(async () => [{ id: 4, name: 'Any' }, { id: 6, name: BRIGARR_PROFILE_NAME }] as never),
  });
  const arr = { sonarr: mk('sonarr'), radarr: mk('radarr') };
  const sab = {
    addFile: vi.fn(async (_n: string, _b: Uint8Array, _c: string) => NZO2),
    addUrl: vi.fn(opts.addUrl ?? (async (_u: string, _c: string) => NZO2)),
    deleteHistory: vi.fn(async (_n: string, _d: boolean) => {}),
  };
  const items = opts.library ?? [];
  const library = createLibraryService({
    sonarr: { getSeries: async () => ({ items: items.filter((i) => i.kind === 'show'), skipped: 0 }) },
    radarr: { getMovies: async () => ({ items: items.filter((i) => i.kind === 'movie'), skipped: 0 }) },
    db: raw,
  });
  await library.refresh();
  const hook = createHookService({ db, probe, arr, roots, now: () => NOW, sleep: async () => {}, ...(opts.hookRename ? { rename: opts.hookRename } : {}) });
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const lock = createLock();
  const classification = { pinStable: vi.fn() };
  const svc = createImportService({
    db: raw, arr, sab, hook, library, roots, lock, log, classification,
    facts: { gather: async (list) => ({ facts: new Map(list.map((i) => [i.key, { tmdb: null, audioLanguages: null }])), tmdb: { enabled: false, ok: true, message: null } }) },
    writesOn: () => opts.writesOn ?? ALL_WRITES_ON, now: () => NOW,
  });
  return { raw, db, arr, sab, svc, lock, log, library, classification };
}

const logRows = (raw: ReturnType<typeof openDb>) =>
  raw.prepare('SELECT who_name, action, target, after_json FROM change_log ORDER BY id').all() as Array<{ who_name: string; action: string; target: string; after_json: string }>;

function heldRow(db: ReturnType<typeof createDownloadsDb>, over: Partial<HeldJob> = {}): HeldJob {
  return db.insertHeld({
    nzoId: NZO, name: 'Show.S01E05.1080p-GRP', category: 'shows', app: 'sonarr', downloadId: NZO.toUpperCase(), queueId: 7, title: null,
    reason: 'unknown-title', status: 'waiting', path: join(tmp, 'held', NZO, 'Show.S01E05.1080p-GRP'), files: [], heldAt: NOW.toISOString(),
    approvedAt: null, wouldAutoDelete: false, ...over,
  });
}

describe('import service: stuck list', () => {
  it('lists a TBA-title item with waitingOnItsOwn', async () => {
    writeFileSync(join(job, 'Show.S01E05.mkv'), 'x');
    const s = await setup({
      sonarrQueue: [queueItem({ messages: ['Episode has a TBA title and recently aired'] })],
      library: [makeItem({ kind: 'show', sourceId: 42, title: 'Show' })],
    });
    const items = await s.svc.stuck();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      key: 'queue:sonarr:7', app: 'sonarr', name: 'Show.S01E05.1080p-GRP', waitingOnItsOwn: true,
      appMessages: ['Episode has a TBA title and recently aired'], guess: { title: 'Show', season: 1, episodes: [5] },
    });
    expect(items[0]!.why).toMatch(/Sonarr will import this on its own once the title is out/);
    expect(items[0]!.files.map((f) => [f.name, f.verdict])).toEqual([['Show.S01E05.mkv', 'pass']]);
    // Checked once per path + mtime: a second listing doesn't probe again.
    const titleCalls = s.arr.sonarr.title.mock.calls.length;
    await s.svc.stuck();
    expect(s.arr.sonarr.title.mock.calls.length).toBe(titleCalls);
  });

  it('skips queue items that are held', async () => {
    const s = await setup({
      sonarrQueue: [queueItem(), queueItem({ id: 8, downloadId: 'OTHER', state: 'downloading', outputPath: null })],
    });
    // Held by the hook (the queue item is on Held copies), plus an unknown-title job and a ready one.
    heldRow(s.db, { reason: 'subbed' });
    mkdirSync(join(tmp, 'held', NZO2, 'Mystery'), { recursive: true });
    const unknown = heldRow(s.db, { nzoId: NZO2, app: null, downloadId: null, queueId: null, name: 'Mystery', path: join(tmp, 'held', NZO2, 'Mystery') });
    heldRow(s.db, { nzoId: 'b1d2c3e4-0000-4000-8000-000000000001', reason: 'passed', status: 'ready' });
    const synthetic = heldRow(s.db, { nzoId: 'unchecked-0123456789abcdef', app: null, downloadId: null, queueId: null, reason: 'unchecked', path: join(tmp, 'held', NZO2, 'Mystery') });
    const items = await s.svc.stuck();
    expect(items.map((i) => i.key)).toEqual([`held:${unknown.id}`, `held:${synthetic.id}`]);
    expect(items[0]).toMatchObject({ app: null, name: 'Mystery', guess: null, waitingOnItsOwn: false });
  });

  it('guesses S01E01E02 and " - 29 " absolute', () => {
    expect(guessFor('Show.S01E01E02.1080p.mkv', EPISODES)).toEqual({ season: 1, episodes: [1, 2], episodeIds: [1001, 1002] });
    expect(guessFor('[Grp] Show - 29 [1080p].mkv', EPISODES)).toEqual({ season: 2, episodes: [3], episodeIds: [2003] });
    expect(guessFor('Show.2x05.mkv', EPISODES)).toEqual({ season: 2, episodes: [5], episodeIds: [] });
    expect(guessFor('no numbers here.mkv', EPISODES)).toEqual({ season: null, episodes: [], episodeIds: [] });
  });

  it('a finished held row no longer hides its queue item', async () => {
    writeFileSync(join(job, 'Show.S01E05.mkv'), 'x');
    const s = await setup({ sonarrQueue: [queueItem()] });
    heldRow(s.db, { reason: 'subbed', status: 'done' });
    expect((await s.svc.stuck()).map((i) => i.key)).toEqual(['queue:sonarr:7']);
    // And it can be acted on (not "on Held copies now").
    await s.svc.remove('queue:sonarr:7', { search: false }, james);
    expect(s.arr.sonarr.removeFromQueue).toHaveBeenCalledWith(7, { blocklist: false, search: false });
  });

  it('episodes and guesses map files onto the show James picked', async () => {
    const dir = join(tmp, 'held', NZO2, 'Mystery');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '[Grp] Mystery - 29 [1080p].mkv'), 'x');
    writeFileSync(join(dir, 'Mystery.S01E02.mkv'), 'x');
    const s = await setup();
    const row = heldRow(s.db, { nzoId: NZO2, app: null, downloadId: null, queueId: null, name: 'Mystery', path: dir });
    expect(await s.svc.episodes(42)).toEqual(EPISODES);
    // No app knew the title, so the listing has no ids; with James's show picked they are filled in.
    expect((await s.svc.stuck())[0]!.guesses).toEqual([]);
    const got = await s.svc.guesses(`held:${row.id}`, 42);
    expect([...got].sort((x, y) => x.path.localeCompare(y.path))).toEqual([
      { path: join(dir, '[Grp] Mystery - 29 [1080p].mkv'), season: 2, episodes: [3], episodeIds: [2003] },
      { path: join(dir, 'Mystery.S01E02.mkv'), season: 1, episodes: [2], episodeIds: [1002] },
    ]);
    expect(s.arr.sonarr.episodes).toHaveBeenCalledWith(42);
  });

  it('stuck lists a guess per video file from its name', async () => {
    writeFileSync(join(job, 'Show.S01E01E02.mkv'), 'x');
    writeFileSync(join(job, 'Show.nfo'), 'x');
    const s = await setup({ sonarrQueue: [queueItem({ episodeIds: [] })] });
    const [item] = await s.svc.stuck();
    expect(item!.guesses).toEqual([{ path: join(job, 'Show.S01E01E02.mkv'), season: 1, episodes: [1, 2], episodeIds: [1001, 1002] }]);
  });
});

describe('import service: search and add', () => {
  const lookup = (o: Partial<LookupResult> & { raw?: Record<string, unknown> }): LookupResult => ({
    title: 'X', year: 2000, tvdbId: null, tmdbId: null, ...o, raw: { title: o.title ?? 'X', ...o.raw },
  });

  it('search finds library and not-in-library hits across movies and shows', async () => {
    const s = await setup({
      library: [makeItem({ kind: 'show', sourceId: 125, title: 'Hellsing Ultimate Abridged', tvdbId: 1 })],
      sonarrLookup: [
        lookup({ title: 'Hellsing Ultimate Abridged', tvdbId: 1, raw: { id: 125, tvdbId: 1 } }),
        lookup({ title: 'Hellsing', year: 2001, tvdbId: 2, raw: { tvdbId: 2 } }),
      ],
      radarrLookup: [lookup({ title: 'Hellsing: The Movie', year: 2010, tmdbId: 9, raw: { tmdbId: 9 } })],
    });
    const hits = await s.svc.search('hellsing');
    expect(hits).toEqual([
      { app: 'sonarr', id: 125, tmdbId: 100, tvdbId: 1, title: 'Hellsing Ultimate Abridged', year: 2000, kind: 'show', inLibrary: true, section: null },
      { app: 'sonarr', id: null, tmdbId: null, tvdbId: 2, title: 'Hellsing', year: 2001, kind: 'show', inLibrary: false, section: null },
      { app: 'radarr', id: null, tmdbId: 9, tvdbId: null, title: 'Hellsing: The Movie', year: 2010, kind: 'movie', inLibrary: false, section: null },
    ]);
    expect(s.arr.sonarr.lookup).toHaveBeenCalledWith('hellsing');
    expect(s.arr.radarr.lookup).toHaveBeenCalledWith('hellsing');
  });

  it('add needs a section when classification needs review', async () => {
    // No US rating and Animation: classification asks for a review.
    const raw = { id: 0, title: 'Kidish', tvdbId: 77, genres: ['Animation'], certification: null, seasons: [] };
    const s = await setup({ sonarrLookup: [lookup({ title: 'Kidish', tvdbId: 77, raw })] });
    const hit = { app: 'sonarr' as const, tmdbId: null, tvdbId: 77 };
    await expect(s.svc.add(hit, null, james)).rejects.toThrow(new BadRequestError('Pick a section'));
    expect(s.arr.sonarr.addTitle).not.toHaveBeenCalled();
    expect(s.arr.sonarr.lookup).toHaveBeenCalledWith('tvdb:77');

    // A section that doesn't fit the kind is refused too.
    await expect(s.svc.add(hit, 'movies', james)).rejects.toThrow(BadRequestError);

    const res = await s.svc.add(hit, 'kids-shows', james);
    expect(res).toEqual({ app: 'sonarr', id: 900 });
    expect(s.arr.sonarr.backup).toHaveBeenCalledTimes(1);
    const [sent, o] = s.arr.sonarr.addTitle.mock.calls[0]!;
    expect(o).toEqual({ rootFolderPath: '/data3/Media-Server/Kids/Shows', qualityProfileId: 6 });
    // R25: the lookup's id never goes back to the app.
    expect('id' in sent.raw).toBe(false);
    expect(logRows(s.raw)).toMatchObject([{ who_name: 'James', action: 'downloads.add-title', target: 'sonarr:900' }]);
    // R48: the section James picked is pinned by the title's stable id, as Review does.
    expect(s.classification.pinStable).toHaveBeenCalledWith('tvdb:77', 'kids-shows', james);
  });

  it('add with the section classification chose itself pins nothing', async () => {
    const raw = { title: 'Plain', tvdbId: 78, genres: ['Drama'], certification: 'TV-14' };
    const s = await setup({ sonarrLookup: [lookup({ title: 'Plain', tvdbId: 78, raw })] });
    expect(await s.svc.add({ app: 'sonarr', tmdbId: null, tvdbId: 78 }, null, james)).toEqual({ app: 'sonarr', id: 900 });
    expect(s.arr.sonarr.addTitle.mock.calls[0]![1]).toEqual({ rootFolderPath: '/data3/Media-Server/Shows/Shows', qualityProfileId: 6 });
    expect(s.classification.pinStable).not.toHaveBeenCalled();
  });

  it('add refuses a title the app already has', async () => {
    const s = await setup({ radarrLookup: [lookup({ title: 'Lo', tmdbId: 5, raw: { id: 420, tmdbId: 5 } })] });
    await expect(s.svc.add({ app: 'radarr', tmdbId: 5, tvdbId: null }, 'movies', james)).rejects.toThrow(ConflictError);
    expect(s.arr.radarr.addTitle).not.toHaveBeenCalled();
    expect(s.arr.radarr.backup).not.toHaveBeenCalled();
  });
});

describe('import service: import, delete, send to held', () => {
  it('importFiles refuses a subbed file with 409', async () => {
    const f = join(job, 'Show.S01E05.SUBBED.mkv');
    writeFileSync(f, 'x');
    const s = await setup({ sonarrQueue: [queueItem()] });
    const target = { app: 'sonarr' as const, id: 42, files: [{ path: f, episodeIds: [1005] }] };
    const err = await s.svc.importFiles('queue:sonarr:7', target, james).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as Error).message).toMatch(/Send it to Held copies instead/);
    expect((err as Error).message).not.toContain(tmp);
    expect(s.arr.sonarr.backup).not.toHaveBeenCalled();
    expect(s.arr.sonarr.manualImport).not.toHaveBeenCalled();
    expect(existsSync(f)).toBe(true);
  });

  it('importFiles sends explicit ids for a misnamed episode', async () => {
    const f = join(job, 'misnamed.mkv');
    writeFileSync(f, 'x');
    // Asked by folder alone (a title id makes the apps list the title's library files instead, seen live 2026-12-04).
    let rejections: string[] = ['Unknown Series', 'Not an upgrade for existing episode file(s)'];
    const asked: Array<{ folder: string; titleId?: number; season?: number }> = [];
    const s = await setup({
      sonarrQueue: [queueItem({ titleId: null, episodeIds: [] })],
      candidates: (q) => {
        asked.push(q);
        return [{ path: join(q.folder, 'misnamed.mkv'), name: 'misnamed.mkv', quality: { q: 1 }, languages: [{ id: 1 }], releaseGroup: '', titleId: null, episodeIds: [], rejections }];
      },
    });
    const target = { app: 'sonarr' as const, id: 42, files: [{ path: f, episodeIds: [1005] }] };

    // A rejection other than "can't tell what this is" still refuses, nothing imported.
    await expect(s.svc.importFiles('queue:sonarr:7', target, james)).rejects.toThrow(/Not an upgrade/);
    expect(s.arr.sonarr.manualImport).not.toHaveBeenCalled();
    expect(s.arr.sonarr.backup).not.toHaveBeenCalled();
    // Only the parse rejection: James's title and episode replace the app's guess (the Atypique case).
    rejections = ['Unknown Series'];
    await s.svc.importFiles('queue:sonarr:7', target, james);
    expect(asked.every((q) => q.titleId === undefined && q.season === undefined && q.folder === job)).toBe(true);
    expect(s.arr.sonarr.backup).toHaveBeenCalledTimes(1);
    expect(s.arr.sonarr.manualImport.mock.calls[0]![0]).toEqual([
      { path: f, titleId: 42, episodeIds: [1005], quality: { q: 1 }, languages: [{ id: 1 }], releaseGroup: '', downloadId: NZO.toUpperCase() },
    ]);
    // Re-checked with the target's expectation: Sonarr's runtime and original language for title 42.
    expect(s.arr.sonarr.title).toHaveBeenCalledWith(42);
    expect(logRows(s.raw).map((r) => r.action)).toEqual(['downloads.import']);
  });

  it('a file the app matched to another title goes to the title James named', async () => {
    const f = join(job, 'Show.S01E05.mkv');
    writeFileSync(f, 'x');
    const s = await setup({
      sonarrQueue: [queueItem({ titleId: 99 })],
      candidates: (q) => [{ path: join(q.folder, 'Show.S01E05.mkv'), name: 'Show.S01E05.mkv', titleId: q.titleId ?? 99, episodeIds: q.titleId ? [1005] : [9905], quality: {}, languages: [], releaseGroup: 'GRP', rejections: [] }],
    });
    await s.svc.importFiles('queue:sonarr:7', { app: 'sonarr', id: 42, files: [{ path: f, episodeIds: [1005] }] }, james);
    expect(s.arr.sonarr.manualImportCandidates).toHaveBeenCalledWith({ folder: job });
    expect(s.arr.sonarr.manualImport.mock.calls[0]![0]).toMatchObject([{ path: f, titleId: 42, episodeIds: [1005] }]);
  });

  it('a Sonarr queue item retargeted to a Radarr movie imports via Radarr and clears the Sonarr queue item', async () => {
    const f = join(job, 'Movie.2020.1080p.mkv');
    writeFileSync(f, 'x');
    const s = await setup({ sonarrQueue: [queueItem({ title: 'Movie.2020.1080p', episodeIds: [1005] })] });
    await s.svc.importFiles('queue:sonarr:7', { app: 'radarr', id: 77, files: [{ path: f }] }, james);
    expect(s.arr.radarr.manualImportCandidates).toHaveBeenCalledWith({ folder: job });
    // By folder, without Sonarr's download id; then Sonarr's queue item goes, with no blocklist and no search.
    expect(s.arr.radarr.manualImport.mock.calls[0]![0]).toEqual([{ path: f, titleId: 77, quality: { q: 1 }, languages: [{ id: 1 }], releaseGroup: 'GRP' }]);
    expect(s.arr.sonarr.removeFromQueue).toHaveBeenCalledWith(7, { blocklist: false, search: false });
    expect(s.arr.radarr.removeFromQueue).not.toHaveBeenCalled();
    expect(s.arr.radarr.backup).toHaveBeenCalledTimes(1);
    expect(s.arr.sonarr.backup).toHaveBeenCalledTimes(1);
    expect(logRows(s.raw).map((r) => [r.action, r.target])).toEqual([
      ['downloads.import', 'queue:sonarr:7'], ['downloads.remove-queue', 'queue:sonarr:7'],
    ]);
  });

  it('a cross-app retarget needs the queue app\'s writes on too', async () => {
    const f = join(job, 'Movie.2020.1080p.mkv');
    writeFileSync(f, 'x');
    const s = await setup({ sonarrQueue: [queueItem()], writesOn: { ...ALL_WRITES_ON, sonarr: false } });
    await expect(s.svc.importFiles('queue:sonarr:7', { app: 'radarr', id: 77, files: [{ path: f }] }, james)).rejects.toThrow(BadRequestError);
    expect(s.arr.radarr.manualImport).not.toHaveBeenCalled();
  });

  it('a queue item retargeted to a different show validates against that show\'s episodes', async () => {
    const f = join(job, 'Show.S01E05.mkv');
    writeFileSync(f, 'x');
    // The queue item is for title 42 episode 1005; James says it is show 43, whose episodes are 4301 and 4302.
    const s = await setup({ sonarrQueue: [queueItem()] });
    s.arr.sonarr.episodes.mockImplementation(async (id: number) => (id === 43 ? [{ id: 4301, season: 1, episode: 5, absolute: null }, { id: 4302, season: 1, episode: 6, absolute: null }] : EPISODES));
    await expect(s.svc.importFiles('queue:sonarr:7', { app: 'sonarr', id: 43, files: [{ path: f, episodeIds: [1005] }] }, james))
      .rejects.toThrow(new BadRequestError('An episode picked is not an episode of that show.'));
    await s.svc.importFiles('queue:sonarr:7', { app: 'sonarr', id: 43, files: [{ path: f, episodeIds: [4301] }] }, james);
    expect(s.arr.sonarr.manualImportCandidates).toHaveBeenCalledWith({ folder: job });
    // Same app: the download id goes with it, so Sonarr clears its own queue item; Brigarr removes nothing.
    expect(s.arr.sonarr.manualImport.mock.calls[0]![0]).toMatchObject([{ path: f, titleId: 43, episodeIds: [4301], downloadId: NZO.toUpperCase() }]);
    expect(s.arr.sonarr.removeFromQueue).not.toHaveBeenCalled();
  });

  it('same-title picks still limited to the queue item\'s episodes', async () => {
    const f = join(job, 'Show.S01E05.mkv');
    writeFileSync(f, 'x');
    const s = await setup({ sonarrQueue: [queueItem()] });
    // 1002 is an episode of show 42, but this download was for 1005 only.
    await expect(s.svc.importFiles('queue:sonarr:7', { app: 'sonarr', id: 42, files: [{ path: f, episodeIds: [1002] }] }, james))
      .rejects.toThrow(/episodes this download was not for/);
    expect(s.arr.sonarr.manualImport).not.toHaveBeenCalled();
    await s.svc.importFiles('queue:sonarr:7', { app: 'sonarr', id: 42, files: [{ path: f, episodeIds: [1005] }] }, james);
    expect(s.arr.sonarr.manualImport).toHaveBeenCalledTimes(1);
  });

  it('importFiles refuses episode ids that are not episodes of the target show', async () => {
    const f = join(job, 'Show.S01E05.mkv');
    writeFileSync(f, 'x');
    const s = await setup({ sonarrQueue: [queueItem()] });
    await expect(s.svc.importFiles('queue:sonarr:7', { app: 'sonarr', id: 42, files: [{ path: f, episodeIds: [777777] }] }, james))
      .rejects.toThrow(new BadRequestError('An episode picked is not an episode of that show.'));
    expect(s.arr.sonarr.backup).not.toHaveBeenCalled();
    expect(s.arr.sonarr.manualImport).not.toHaveBeenCalled();
    expect(logRows(s.raw)).toEqual([]);
  });

  it('a failed import of a held row keeps its reason, so it stays on the Import screen', async () => {
    const dir = join(tmp, 'held', NZO2, 'Mystery');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'Mystery.2020.mkv'), 'x');
    const s = await setup();
    s.arr.radarr.manualImport.mockRejectedValueOnce(new Error('boom'));
    const row = heldRow(s.db, { nzoId: NZO2, app: null, downloadId: null, queueId: null, name: 'Mystery', path: dir });
    await expect(s.svc.importFiles(`held:${row.id}`, { app: 'radarr', id: 77, files: [{ path: join(dir, 'Mystery.2020.mkv') }] }, james)).rejects.toThrow(ConflictError);
    expect(s.db.getHeld(row.id)).toMatchObject({ status: 'waiting', reason: 'unknown-title' });
    expect((await s.svc.stuck()).map((i) => i.key)).toEqual([`held:${row.id}`]);
  });

  it('naming the title of a held copy that needs James sends it back to Held copies with that title (final review I1)', async () => {
    const dir = join(tmp, 'held', NZO2, 'Mystery');
    mkdirSync(dir, { recursive: true });
    const f = join(dir, 'Mystery.2020.SUBBED.mkv');
    writeFileSync(f, 'x');
    const s = await setup();
    const row = heldRow(s.db, { nzoId: NZO2, app: null, downloadId: null, queueId: null, name: 'Mystery', path: dir });
    const res = await s.svc.importFiles(`held:${row.id}`, { app: 'radarr', id: 77, files: [{ path: f }] }, james);
    expect(res).toEqual({ ok: true, held: true });
    expect(s.arr.radarr.manualImport).not.toHaveBeenCalled();
    expect(s.db.getHeld(row.id)).toMatchObject({
      status: 'waiting', reason: 'subbed', app: 'radarr', downloadId: null, named: { app: 'radarr', titleId: 77, episodes: {} },
    });
    expect(s.db.getHeld(row.id)!.files.map((x) => x.verdict)).toEqual(['subbed']);
    expect((await s.svc.stuck()).map((i) => i.key)).not.toContain(`held:${row.id}`);
    expect(logRows(s.raw).map((r) => r.action)).toEqual(['downloads.named']);
  });

  it('a held copy sent back to Held copies keeps only episodes of the named show (I1)', async () => {
    const dir = join(tmp, 'held', NZO2, 'Mystery');
    mkdirSync(dir, { recursive: true });
    const f = join(dir, 'Show.S01E05.SUBBED.mkv');
    writeFileSync(f, 'x');
    const s = await setup();
    const row = heldRow(s.db, { nzoId: NZO2, app: null, downloadId: null, queueId: null, name: 'Mystery', path: dir });
    await expect(s.svc.importFiles(`held:${row.id}`, { app: 'sonarr', id: 42, files: [{ path: f, episodeIds: [777777] }] }, james))
      .rejects.toThrow(new BadRequestError('An episode picked is not an episode of that show.'));
    expect(s.db.getHeld(row.id)!.named ?? null).toBeNull();
  });

  it('importFiles imports every file or none', async () => {
    writeFileSync(join(job, 'Show.S01E01.mkv'), 'x');
    writeFileSync(join(job, 'Show.S01E02.mkv'), 'x');
    const s = await setup({ sonarrQueue: [queueItem()] });
    const target = { app: 'sonarr' as const, id: 42, files: [{ path: join(job, 'Show.S01E01.mkv'), episodeIds: [1001] }] };
    await expect(s.svc.importFiles('queue:sonarr:7', target, james)).rejects.toThrow(BadRequestError);
    expect(s.arr.sonarr.manualImport).not.toHaveBeenCalled();
  });

  it('importFiles of a held manual job marks it done, clears SABnzbd history and the empty folder', async () => {
    const dir = join(tmp, 'held', NZO2, 'Mystery');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'Mystery.2020.mkv'), 'x');
    const s = await setup();
    const row = heldRow(s.db, { nzoId: NZO2, app: null, downloadId: null, queueId: null, name: 'Mystery', path: dir });
    await s.svc.importFiles(`held:${row.id}`, { app: 'radarr', id: 77, files: [{ path: join(dir, 'Mystery.2020.mkv') }] }, james);
    expect(s.arr.radarr.manualImport.mock.calls[0]![0]).toEqual([
      { path: join(dir, 'Mystery.2020.mkv'), titleId: 77, quality: { q: 1 }, languages: [{ id: 1 }], releaseGroup: 'GRP' },
    ]);
    expect(s.db.getHeld(row.id)!.status).toBe('done');
    expect(s.sab.deleteHistory).toHaveBeenCalledWith(NZO2, false);
    expect(existsSync(join(tmp, 'held', NZO2))).toBe(false);
  });

  it('importFiles with writes off or the lock held changes nothing', async () => {
    writeFileSync(join(job, 'Show.S01E05.mkv'), 'x');
    const target = { app: 'sonarr' as const, id: 42, files: [{ path: join(job, 'Show.S01E05.mkv'), episodeIds: [1005] }] };
    const off = await setup({ sonarrQueue: [queueItem()], writesOn: { ...ALL_WRITES_ON, sonarr: false } });
    await expect(off.svc.importFiles('queue:sonarr:7', target, james)).rejects.toThrow(BadRequestError);
    const busy = await setup({ sonarrQueue: [queueItem()] });
    busy.lock.tryAcquire({ kind: 'move', planKind: null, label: 'x' });
    await expect(busy.svc.importFiles('queue:sonarr:7', target, james)).rejects.toThrow(ConflictError);
    for (const s of [off, busy]) expect(s.arr.sonarr.manualImport).not.toHaveBeenCalled();
  });

  it('remove with search blocklists, without search does not', async () => {
    const s = await setup({ sonarrQueue: [queueItem()] });
    await s.svc.remove('queue:sonarr:7', { search: true }, james);
    expect(s.arr.sonarr.removeFromQueue).toHaveBeenLastCalledWith(7, { blocklist: true, search: true });
    await s.svc.remove('queue:sonarr:7', { search: false }, james);
    expect(s.arr.sonarr.removeFromQueue).toHaveBeenLastCalledWith(7, { blocklist: false, search: false });
    expect(s.arr.sonarr.backup).toHaveBeenCalledTimes(2);
    expect(logRows(s.raw).map((r) => r.action)).toEqual(['downloads.delete-search', 'downloads.delete']);
  });

  it('remove of an untracked held job deletes its files and SABnzbd history; search again is refused', async () => {
    const dir = join(tmp, 'held', NZO2, 'Mystery');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'Mystery.mkv'), 'x');
    const s = await setup();
    const row = heldRow(s.db, { nzoId: NZO2, app: null, downloadId: null, queueId: null, name: 'Mystery', path: dir });
    await expect(s.svc.remove(`held:${row.id}`, { search: true }, james)).rejects.toThrow(BadRequestError);
    expect(existsSync(join(dir, 'Mystery.mkv'))).toBe(true);
    await s.svc.remove(`held:${row.id}`, { search: false }, james);
    expect(existsSync(join(tmp, 'held', NZO2))).toBe(false);
    expect(s.db.getHeld(row.id)!.status).toBe('deleted');
    expect(s.sab.deleteHistory).toHaveBeenCalledWith(NZO2, false);
  });

  it('sendToHeld moves a failing queue download into held/ without writes', async () => {
    writeFileSync(join(job, 'Show.S01E05.SUBBED.mkv'), 'x');
    const s = await setup({ sonarrQueue: [queueItem()], writesOn: { sonarr: false, radarr: false, jellyfin: false, sabnzbd: false } });
    await s.svc.sendToHeld('queue:sonarr:7', james);
    expect(existsSync(job)).toBe(false);
    const row = s.db.getByNzo(NZO)!;
    expect(row).toMatchObject({ reason: 'subbed', status: 'waiting', app: 'sonarr', queueId: 7 });
    expect(existsSync(join(tmp, 'held', NZO, 'Show.S01E05.1080p-GRP', 'Show.S01E05.SUBBED.mkv'))).toBe(true);
    expect(logRows(s.raw).map((r) => r.action)).toEqual(['downloads.send-to-held']);
  });

  it('sendToHeld refuses when the share keeps refusing the move: nothing claimed, folder stays', async () => {
    writeFileSync(join(job, 'Show.S01E05.SUBBED.mkv'), 'x');
    const busy = Object.assign(new Error('EACCES'), { code: 'EACCES' });
    const s = await setup({ sonarrQueue: [queueItem()], hookRename: async () => { throw busy; } });
    await expect(s.svc.sendToHeld('queue:sonarr:7', james)).rejects.toThrow(ConflictError);
    expect(existsSync(job)).toBe(true);
    expect(s.db.getByNzo(NZO)).toBeNull();
    expect(logRows(s.raw)).toEqual([]);
    expect(existsSync(join(tmp, 'held', NZO))).toBe(false);
  });
});

describe('import service: add a download', () => {
  it('addDownload by url logs it without the query string', async () => {
    const s = await setup();
    const url = 'https://user:pw@indexer.example/getnzb/abc.nzb?apikey=SECRETKEY&i=1#frag';
    const res = await s.svc.addDownload({ url }, { app: 'radarr', id: 77, files: [] }, james);
    expect(res).toEqual({ nzoId: NZO2 });
    expect(s.sab.addUrl).toHaveBeenCalledWith(url, 'manual', 'Brigarr download (Radarr 77)');
    const rows = logRows(s.raw);
    expect(rows).toMatchObject([{ action: 'downloads.add', target: `sab:${NZO2}` }]);
    expect(JSON.parse(rows[0]!.after_json)).toMatchObject({ link: 'https://indexer.example', intended: { app: 'radarr', id: 77 } });
    const everything = JSON.stringify([rows, s.log.info.mock.calls, s.log.warn.mock.calls, s.log.error.mock.calls,
      s.raw.prepare('SELECT json FROM manual_downloads').all()]);
    expect(everything).not.toContain('SECRETKEY');
    expect(everything).not.toContain('pw@');
    // The record's name is a fixed label, never a part of the link.
    expect(createDownloadsDb(s.raw).getManual(NZO2)).toMatchObject({ nzoId: NZO2, name: 'link', intended: { app: 'radarr', id: 77 } });
  });

  it('a Newznab link with the API key in its path never reaches the log (only the host does)', async () => {
    const s = await setup();
    const url = 'https://indexer.example/getnzb/0123abcd.nzb&i=42&r=PATHSECRETKEY';
    await s.svc.addDownload({ url }, null, james);
    const rows = logRows(s.raw);
    expect(JSON.parse(rows[0]!.after_json)).toMatchObject({ link: 'https://indexer.example' });
    const everything = JSON.stringify([rows, s.log.info.mock.calls, s.log.warn.mock.calls, s.log.error.mock.calls,
      s.raw.prepare('SELECT json FROM manual_downloads').all()]);
    expect(everything).not.toContain('PATHSECRETKEY');
    expect(everything).not.toContain('0123abcd');
    expect(s.sab.addUrl).toHaveBeenCalledWith(url, 'manual', 'Brigarr download');
  });

  it('addDownload rejects ftp:// and a 3 MB file', async () => {
    const s = await setup();
    await expect(s.svc.addDownload({ url: 'ftp://indexer.example/a.nzb' }, null, james)).rejects.toThrow(BadRequestError);
    await expect(s.svc.addDownload({ url: 'not a url ?apikey=SECRETKEY' }, null, james)).rejects.toThrow(BadRequestError);
    await expect(s.svc.addDownload({ nzb: new Uint8Array(3 * 1024 * 1024), name: 'big.nzb' }, null, james)).rejects.toThrow(BadRequestError);
    await expect(s.svc.addDownload({ nzb: new Uint8Array(10), name: 'evil.exe' }, null, james)).rejects.toThrow(BadRequestError);
    expect(s.sab.addUrl).not.toHaveBeenCalled();
    expect(s.sab.addFile).not.toHaveBeenCalled();
    expect(logRows(s.raw)).toEqual([]);

    const ok = await s.svc.addDownload({ nzb: new Uint8Array([60, 110]), name: 'Show.S01E05.nzb' }, null, james);
    expect(ok).toEqual({ nzoId: NZO2 });
    expect(s.sab.addFile).toHaveBeenCalledWith('Show.S01E05.nzb', new Uint8Array([60, 110]), 'manual');
  });

  it('addDownload needs SABnzbd writes on', async () => {
    const s = await setup({ writesOn: { ...ALL_WRITES_ON, sabnzbd: false } });
    await expect(s.svc.addDownload({ url: 'https://indexer.example/a.nzb' }, null, james)).rejects.toThrow(BadRequestError);
    expect(s.sab.addUrl).not.toHaveBeenCalled();
  });
});

describe('import service: import all (every check overridden, James 2026-12-04)', () => {
  it('imports a download that fails Brigarr\'s check and that the app rejects, to the episode its name says', async () => {
    const f = join(job, 'Show.S01E05.SUBBED.mkv');
    writeFileSync(f, 'x');
    const s = await setup({
      sonarrQueue: [queueItem({ state: 'importBlocked', messages: ['Found matching series via grab history, but release was matched to series by ID.'] })],
      candidates: (q) => [{ path: join(q.folder, 'Show.S01E05.SUBBED.mkv'), name: 'Show.S01E05.SUBBED.mkv', titleId: null, episodeIds: [], quality: { q: 1 }, languages: [], releaseGroup: '', rejections: ['Unknown Series', 'Not an upgrade for existing episode file(s)'] }],
    });
    const r = await s.svc.importAll(james);
    expect(r).toEqual({ imported: [{ name: 'Show.S01E05.1080p-GRP', files: 1, unmatched: [] }], skipped: [] });
    expect(s.arr.sonarr.manualImportCandidates).toHaveBeenCalledWith({ folder: job });
    expect(s.arr.sonarr.manualImport.mock.calls[0]![0]).toEqual([
      { path: f, titleId: 42, episodeIds: [1005], quality: { q: 1 }, languages: [], releaseGroup: '', downloadId: NZO.toUpperCase() },
    ]);
    expect(s.arr.sonarr.backup).toHaveBeenCalledTimes(1);
    const log = logRows(s.raw);
    expect(log.map((x) => x.action)).toEqual(['downloads.import']);
    expect(JSON.parse(log[0]!.after_json)).toMatchObject({ override: true, titleId: 42 });
  });

  it('a pack: matched files go, a file with no episode in its name and the sample stay behind and are reported', async () => {
    for (const n of ['Show.S01E01.mkv', 'Show.S01E02.mkv', 'extras.mkv', 'Show.S01E01.sample.mkv', 'info.nfo']) writeFileSync(join(job, n), 'x');
    const s = await setup({ sonarrQueue: [queueItem({ title: 'Show.S01.1080p-GRP', episodeIds: [1001, 1002], state: 'importBlocked' })] });
    const r = await s.svc.importAll(james);
    expect(r.skipped).toEqual([]);
    expect(r.imported).toEqual([{ name: 'Show.S01.1080p-GRP', files: 2, unmatched: ['extras.mkv'] }]);
    const sent = s.arr.sonarr.manualImport.mock.calls[0]![0];
    expect(sent.map((x) => [x.path.split('/').pop(), x.episodeIds])).toEqual([['Show.S01E01.mkv', [1001]], ['Show.S01E02.mkv', [1002]]]);
  });

  it('a movie goes to its Radarr title', async () => {
    const f = join(job, 'Movie.2020.1080p.mkv');
    writeFileSync(f, 'x');
    const s = await setup({ radarrQueue: [queueItem({ title: 'Movie.2020.1080p', titleId: 77, episodeIds: [], state: 'importBlocked' })] });
    const r = await s.svc.importAll(james);
    expect(r.imported).toEqual([{ name: 'Movie.2020.1080p', files: 1, unmatched: [] }]);
    expect(s.arr.radarr.manualImport.mock.calls[0]![0]).toMatchObject([{ path: f, titleId: 77 }]);
  });

  it('skips, with the reason, a download Brigarr can\'t place or can\'t write', async () => {
    writeFileSync(join(job, 'Show.S01E05.mkv'), 'x');
    const unknown = await setup({ sonarrQueue: [queueItem({ titleId: null, episodeIds: [] })] });
    expect(await unknown.svc.importAll(james)).toEqual({
      imported: [], skipped: [{ name: 'Show.S01E05.1080p-GRP', why: 'Brigarr doesn\'t know what this is; name the title by hand.' }],
    });
    expect(unknown.arr.sonarr.manualImport).not.toHaveBeenCalled();
    const off = await setup({ sonarrQueue: [queueItem()], writesOn: { ...ALL_WRITES_ON, sonarr: false } });
    const r = await off.svc.importAll(james);
    expect(r.imported).toEqual([]);
    expect(r.skipped).toHaveLength(1);
    expect(off.arr.sonarr.manualImport).not.toHaveBeenCalled();
  });

  it('one failure does not stop the rest', async () => {
    const other = join(tmp, 'complete/shows/Show.S01E02.1080p-GRP');
    mkdirSync(other, { recursive: true });
    writeFileSync(join(job, 'Show.S01E05.mkv'), 'x');
    writeFileSync(join(other, 'Show.S01E02.mkv'), 'x');
    const s = await setup({ sonarrQueue: [queueItem(), queueItem({ id: 8, downloadId: NZO2, title: 'Show.S01E02.1080p-GRP', episodeIds: [1002], outputPath: other })] });
    s.arr.sonarr.manualImport.mockRejectedValueOnce(new Error('boom'));
    const r = await s.svc.importAll(james);
    expect(r.skipped.map((x) => x.name)).toEqual(['Show.S01E05.1080p-GRP']);
    expect(r.imported.map((x) => x.name)).toEqual(['Show.S01E02.1080p-GRP']);
  });
});
