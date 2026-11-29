import { ClientError, type EditBody, type JfItem, type JfUserData, type JfWatchEntry } from '@brigarr/clients';
import { JELLYFIN_LIBRARIES, rootPath, type Classification, type LibraryItem, type TargetSection } from '@brigarr/contracts';
import type { RootFolder } from '@brigarr/clients';
import { describe, expect, it, vi } from 'vitest';
import { ConflictError, createLock } from '../src/server/apply-service';
import { createBatchService, createMoveStateReader } from '../src/server/batch-service';
import { openDb } from '../src/server/db';
import { planMoves, type MoveState } from '../src/server/move-plan';
import { james, makeItem } from './helpers';
import { ALL_WRITES_OFF, ALL_WRITES_ON } from '../src/server/writes';

const STOPPED = "The last batch stopped. Look at it and click “I've checked it” first.";
const DAY = 86_400_000;
const T0 = new Date('2026-11-23T12:00:00Z');
const root = (path: string, id: number): RootFolder => ({ id, path, freeSpace: null, accessible: true });

const TITLE_A = makeItem({ kind: 'movie', sourceId: 1, title: 'Title A', tmdbId: 1001, path: '/data/Media-Server/Movies/Movies/Title A (2000)', section: 'movies' });
const TITLE_B = makeItem({ kind: 'movie', sourceId: 2, title: 'Title B', tmdbId: 1002, path: '/data/Media-Server/Movies/Movies/Title B (2001)', section: 'movies' });
const SHOW_S = makeItem({ kind: 'show', sourceId: 3, title: 'Show S', tvdbId: 2010, tmdbId: null, path: '/data/Media-Server/Shows/Shows/Show S (2010)', section: 'shows' });

const cls = (key: string, section: TargetSection): Classification => ({
  key, stableId: key, current: 'movies', suggested: section, section, rating: 'unrated', tags: [], review: [], pinned: null, why: [],
});

function moveState(): MoveState {
  return {
    items: new Map([TITLE_A, TITLE_B, SHOW_S].map((i) => [i.key, i])),
    classifications: new Map([cls('radarr:1', 'anime-movies'), cls('radarr:2', 'anime-movies'), cls('sonarr:3', 'anime-shows')].map((c) => [c.key, c])),
    roots: {
      radarr: [root(rootPath('data', 'anime-movies'), 1), root(rootPath('data', 'kids-movies'), 2)],
      sonarr: [root(rootPath('data', 'anime-shows'), 3)],
    },
    free: new Map(),
    managedJellyfin: false,
    jellyfinPaths: new Map(),
    writesOn: ALL_WRITES_ON,
  };
}

const KEYS = ['radarr:1', 'radarr:2', 'sonarr:3'];
const OLD_DIR: Record<string, string> = { 'radarr:1': TITLE_A.path, 'radarr:2': TITLE_B.path, 'sonarr:3': SHOW_S.path };

interface ArrOpts { backupFails?: boolean; waitFails?: boolean; waitFailsOnCall?: number; stuck?: Set<number>; renameTo?: Map<number, string> }
function fakeArr(app: 'sonarr' | 'radarr', order: string[], paths: Map<number, string>, opts: ArrOpts = {}) {
  const edits: EditBody[] = [];
  let waits = 0;
  return {
    edits,
    backup: vi.fn(async () => {
      order.push(`${app}:backup`);
      if (opts.backupFails) throw new ClientError(app, 'backup failed secret-upstream-text');
      return { name: `${app}-2026-11-23.zip` };
    }),
    edit: vi.fn(async (b: EditBody) => {
      order.push(`${app}:edit`);
      edits.push(b);
      for (const id of b.ids) {
        if (opts.stuck?.has(id)) continue;
        // With moveFiles the app may rebuild the folder name from its naming format.
        paths.set(id, `${b.rootFolderPath}/${opts.renameTo?.get(id) ?? paths.get(id)!.split('/').pop()}`);
      }
    }),
    waitForMoves: vi.fn(async () => {
      order.push(`${app}:wait`);
      waits++;
      if (opts.waitFails || opts.waitFailsOnCall === waits) throw new ClientError(app, 'move failed secret-upstream-text');
    }),
    titlePath: vi.fn(async (id: number) => paths.get(id)!),
  };
}

interface JfOpts { users?: Array<{ id: string; name: string }>; keepOldAfterScan?: boolean; ignoreWrites?: Set<string>; deleteUserAfterScan?: string }
/** A tiny Jellyfin: items with paths, per-user watch data, a scan that re-adds items at their new paths without watch data. */
function fakeJellyfin(order: string[], movedPaths: () => Map<string, string>, opts: JfOpts = {}) {
  let users = opts.users ?? [{ id: 'u1', name: 'Alice' }, { id: 'u2', name: 'Bob' }];
  const item = (itemId: string, over: Partial<JfItem>): JfItem => ({ itemId, type: 'Movie', tmdbId: null, tvdbSeriesId: null, season: null, episode: null, path: null, ...over });
  let items: JfItem[] = [
    item('a-old', { tmdbId: 1001, path: `${OLD_DIR['radarr:1']}/a.mkv` }),
    item('b-old', { tmdbId: 1002, path: `${OLD_DIR['radarr:2']}/b.mkv` }),
    item('e-old', { type: 'Episode', tvdbSeriesId: 2010, season: 1, episode: 2, path: `${OLD_DIR['sonarr:3']}/Season 01/e.mkv` }),
  ];
  const data = new Map<string, JfUserData>();
  const w = (u: string, i: string, d: Partial<JfUserData>) => data.set(`${u}|${i}`, { played: false, playCount: 0, positionTicks: 0, favorite: false, lastPlayed: null, ...d });
  w('u1', 'a-old', { played: true, playCount: 2, favorite: true, lastPlayed: '2026-11-01T20:00:00Z' });
  w('u1', 'e-old', { played: true, playCount: 1 });
  w('u2', 'b-old', { positionTicks: 90_000_000 });
  const setCalls: Array<{ userId: string; itemId: string; d: JfUserData }> = [];
  const matches = (i: JfItem, f: { movieTmdbIds: Set<number>; showTvdbIds: Set<number> }) =>
    i.type === 'Movie' ? i.tmdbId !== null && f.movieTmdbIds.has(i.tmdbId) : i.tvdbSeriesId !== null && f.showTvdbIds.has(i.tvdbSeriesId);
  return {
    setCalls,
    users: vi.fn(async () => users),
    watchEntries: vi.fn(async (userId: string, f: { movieTmdbIds: Set<number>; showTvdbIds: Set<number> }): Promise<JfWatchEntry[]> => {
      order.push('jf:watchEntries');
      return items.filter((i) => matches(i, f)).flatMap((i) => {
        const d = data.get(`${userId}|${i.itemId}`);
        return d && (d.played || d.playCount > 0 || d.positionTicks > 0 || d.favorite) ? [{ userId, ...i, ...d }] : [];
      });
    }),
    findItems: vi.fn(async (f: { movieTmdbIds: Set<number>; showTvdbIds: Set<number> }) => items.filter((i) => matches(i, f))),
    scan: vi.fn(async () => {
      order.push('jf:scan');
      const moved = movedPaths();
      const fresh = items.map((i) => {
        const dir = [...moved.entries()].find(([from]) => i.path!.startsWith(`${from}/`));
        return dir ? { ...i, itemId: i.itemId.replace('-old', '-new'), path: i.path!.replace(dir[0], dir[1]) } : i;
      });
      items = opts.keepOldAfterScan ? [...items, ...fresh] : fresh;
      if (opts.deleteUserAfterScan) users = users.filter((u) => u.id !== opts.deleteUserAfterScan);
    }),
    setUserData: vi.fn(async (userId: string, itemId: string, d: JfUserData) => {
      order.push('jf:set');
      setCalls.push({ userId, itemId, d });
      if (!opts.ignoreWrites?.has(itemId)) data.set(`${userId}|${itemId}`, d);
    }),
  };
}

function setup(over: { arr?: { sonarr?: ArrOpts; radarr?: ArrOpts }; jf?: JfOpts | null; state?: MoveState; now?: () => Date } = {}) {
  const db = openDb(':memory:');
  const order: string[] = [];
  const paths = { sonarr: new Map([[3, SHOW_S.path]]), radarr: new Map([[1, TITLE_A.path], [2, TITLE_B.path]]) };
  const sonarr = fakeArr('sonarr', order, paths.sonarr, over.arr?.sonarr);
  const radarr = fakeArr('radarr', order, paths.radarr, over.arr?.radarr);
  // Where each title's folder is now, as Sonarr/Radarr report it; Jellyfin's scan follows.
  const moved = () => new Map<string, string>([
    [TITLE_A.path, paths.radarr.get(1)!], [TITLE_B.path, paths.radarr.get(2)!], [SHOW_S.path, paths.sonarr.get(3)!],
  ].filter(([from, to]) => from !== to) as Array<[string, string]>);
  const jellyfin = over.jf === null ? null : fakeJellyfin(order, moved, over.jf);
  const library = { refresh: vi.fn(async () => { order.push('library:refresh'); return []; }) };
  const classification = { pin: vi.fn((key: string, section: TargetSection) => { order.push(`pin:${key}:${section}`); return cls(key, section); }) };
  const lock = createLock();
  const svc = createBatchService({
    db, lock, sonarr, radarr, jellyfin, library, classification,
    state: async () => over.state ?? moveState(), now: over.now ?? (() => T0), sleep: async () => {},
  });
  return { svc, db, order, sonarr, radarr, jellyfin, library, classification, lock, paths };
}

const req = (over: Record<string, unknown> = {}) => ({
  keys: KEYS, allowCrossDrive: false, section: undefined, drive: undefined,
  fingerprint: '', snapshotNote: 'Proxmox snapshot before move', ...over,
}) as never;

async function fingerprintFor(_env: unknown, over: Record<string, unknown> = {}): Promise<string> {
  return planMoves({ keys: KEYS, allowCrossDrive: false, ...over } as never, moveState()).fingerprint;
}

async function run(env: ReturnType<typeof setup>, mode: 'manual' | 'backfill' = 'backfill', over: Record<string, unknown> = {}) {
  const batch = await env.svc.start(req({ fingerprint: await fingerprintFor(env, over), ...over }), mode, james);
  await env.svc.whenIdle();
  return { started: batch, done: env.svc.batch(batch.id)! };
}

const stepStatus = (b: { steps: Array<{ name: string; status: string }> }) => b.steps.map((s) => `${s.name}:${s.status}`);
const saves = (db: ReturnType<typeof openDb>) => (db.prepare('SELECT COUNT(*) AS n FROM watch_saves').get() as { n: number }).n;
const logActions = (db: ReturnType<typeof openDb>) => (db.prepare('SELECT action FROM change_log ORDER BY id').all() as Array<{ action: string }>).map((r) => r.action);

describe('createMoveStateReader', () => {
  const deps = (jellyfin: { libraries(): Promise<Array<{ name: string; itemId: string; collectionType: string | null; paths: string[] }>> } | null) => ({
    library: { allItems: () => ({ items: [TITLE_A] }) },
    classification: { all: () => new Map<string, Classification>() },
    sonarr: { rootFolders: async () => [] },
    radarr: { rootFolders: async () => [root(rootPath('data', 'anime-movies'), 1)] },
    jellyfin, writesOn: { sonarr: false, radarr: true, jellyfin: true, sabnzbd: false },
  });

  it('says there is a managed Jellyfin exactly when the batch service gets one, with its library paths', async () => {
    const withJf = await createMoveStateReader(deps({ libraries: async () => [{ name: 'Anime Movies', itemId: 'x', collectionType: 'movies', paths: ['/data/Media-Server/Anime Movies'] }] }))();
    expect(withJf.managedJellyfin).toBe(true);
    expect(withJf.jellyfinPaths).toEqual(new Map([['Anime Movies', ['/data/Media-Server/Anime Movies']]]));
    expect(withJf.writesOn).toEqual({ sonarr: false, radarr: true, jellyfin: true, sabnzbd: false });
    const none = await createMoveStateReader(deps(null))();
    expect(none.managedJellyfin).toBe(false);
    expect(none.jellyfinPaths.size).toBe(0);
  });
});

describe('batch service', () => {
  it('runs backup, save, move, rescan, restore, verify in order and finishes done', async () => {
    const env = setup();
    const { started, done } = await run(env);
    expect(started.status).toBe('running');
    expect(started.keys).toEqual(KEYS);
    expect(done.status).toBe('done');
    expect(stepStatus(done)).toEqual(['backup:ok', 'save-watch:ok', 'move:ok', 'rescan:ok', 'restore:ok', 'verify:ok']);
    expect(done.backups).toEqual([{ app: 'sonarr', name: 'sonarr-2026-11-23.zip' }, { app: 'radarr', name: 'radarr-2026-11-23.zip' }]);
    expect(done.watch).toEqual({ saved: 3, restored: 3, users: 2, missing: [] });
    expect(env.radarr.edits).toEqual([{ ids: [1, 2], rootFolderPath: rootPath('data', 'anime-movies'), moveFiles: true }]);
    expect(env.sonarr.edits).toEqual([{ ids: [3], rootFolderPath: rootPath('data', 'anime-shows'), moveFiles: true }]);
    expect(env.library.refresh).toHaveBeenCalledTimes(1);
    // the saved data went through the database and back
    expect(saves(env.db)).toBe(3);
    expect(env.jellyfin!.setCalls.map((c) => c.itemId).sort()).toEqual(['a-new', 'b-new', 'e-new']);
    expect(env.order.indexOf('jf:scan')).toBeGreaterThan(env.order.indexOf('library:refresh'));
    expect(logActions(env.db)).toEqual(['batch:backup', 'batch:save-watch', 'batch:move', 'batch:rescan', 'batch:restore', 'batch:verify']);
  });

  it('a running batch holds the lock with its id and label, and frees it when done', async () => {
    const env = setup();
    const started = await env.svc.start(req({ fingerprint: await fingerprintFor(env, {}) }), 'backfill', james);
    expect(env.lock.holder()).toEqual({ kind: 'move', id: started.id, planKind: null, label: 'Moving 3 titles' });
    await env.svc.whenIdle();
    expect(env.lock.holder()).toBeNull();
  });

  it('a one-title batch is labelled with its title', async () => {
    const env = setup();
    const over = { keys: ['radarr:1'] };
    const started = await env.svc.start(req({ fingerprint: await fingerprintFor(env, over), ...over }), 'manual', james);
    expect(env.lock.holder()?.label).toBe(`Moving ${started.titles[0]}`);
    await env.svc.whenIdle();
  });

  it('a batch refused because the lock is held carries the holder', async () => {
    const env = setup();
    env.lock.tryAcquire({ kind: 'apply', planKind: 'tags', label: 'Applying tags' });
    env.lock.setId(9);
    const err = await env.svc.start(req({ fingerprint: await fingerprintFor(env, {}) }), 'backfill', james).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as ConflictError).running).toEqual({ kind: 'apply', id: 9, planKind: 'tags', label: 'Applying tags' });
  });

  it('waits for the move after every editor call', async () => {
    const env = setup();
    await run(env);
    expect(env.order.filter((o) => /:(edit|wait)$/.test(o))).toEqual(['radarr:edit', 'radarr:wait', 'sonarr:edit', 'sonarr:wait']);
  });

  it('a half-finished move fails the batch, keeps the watch data, skips the rescan and blocks the next batch until acknowledged', async () => {
    const env = setup({ arr: { radarr: { waitFails: true } } });
    const { done } = await run(env);
    expect(done.status).toBe('failed');
    expect(stepStatus(done)).toEqual(['backup:ok', 'save-watch:ok', 'move:failed', 'rescan:pending', 'restore:pending', 'verify:pending']);
    const msg = done.steps.find((s) => s.name === 'move')!.message!;
    expect(msg).toBe("Radarr didn't finish the move. Moved: none. May be half-moved: Title A, Title B.");
    expect(msg).not.toContain('secret-upstream-text');
    expect(done.backups.map((b) => b.name)).toContain('radarr-2026-11-23.zip');
    expect(env.jellyfin!.scan).not.toHaveBeenCalled();
    expect(saves(env.db)).toBe(3);

    await expect(env.svc.start(req({ fingerprint: 'x' }), 'manual', james)).rejects.toThrow(new ConflictError(STOPPED));
    const acked = env.svc.acknowledge(done.id, james);
    expect(acked.acknowledgedBy).toBe('James');
    expect(logActions(env.db)).toContain('batch:ack');
    const next = await env.svc.start(req({ fingerprint: await fingerprintFor(env) }), 'backfill', james).catch((e: unknown) => e);
    expect(next).not.toBeInstanceOf(ConflictError);
    await env.svc.whenIdle();
  });

  it('when a later group fails, the message names what already moved, pins it and still refreshes the library', async () => {
    // Radarr's group moves first, then Sonarr's fails.
    const env = setup({ arr: { sonarr: { waitFails: true } } });
    const { done } = await run(env, 'manual', { keys: KEYS, section: undefined });
    expect(done.status).toBe('failed');
    expect(done.steps.find((s) => s.name === 'move')!.message).toBe("Sonarr didn't finish the move. Moved: Title A, Title B. May be half-moved: Show S.");
    expect(env.library.refresh).toHaveBeenCalledTimes(1);
    expect(env.jellyfin!.scan).not.toHaveBeenCalled();
  });

  it('a manual move whose second group fails pins the group that moved and not the half-moved one', async () => {
    // Title B sits on data2, so moving both to Kids Movies is two groups: data, then data2.
    const b2 = { ...TITLE_B, drive: 'data2' as const, path: '/data2/Media-Server/Movies/Movies/Title B (2001)' };
    const st = moveState();
    st.items.set(b2.key, b2);
    st.roots.radarr.push(root(rootPath('data2', 'kids-movies'), 5));
    const env = setup({ arr: { radarr: { waitFailsOnCall: 2 } }, state: st });
    env.paths.radarr.set(2, b2.path);
    const over = { keys: ['radarr:1', 'radarr:2'], section: 'kids-movies' };
    const fp = planMoves({ allowCrossDrive: false, ...over } as never, st).fingerprint;
    const batch = await env.svc.start(req({ ...over, fingerprint: fp }), 'manual', james);
    await env.svc.whenIdle();
    const done = env.svc.batch(batch.id)!;
    expect(done.steps.find((s) => s.name === 'move')!.message).toBe("Radarr didn't finish the move. Moved: Title A. May be half-moved: Title B.");
    expect(env.classification.pin).toHaveBeenCalledTimes(1);
    expect(env.classification.pin).toHaveBeenCalledWith('radarr:1', 'kids-movies', james);
    expect(env.library.refresh).toHaveBeenCalledTimes(1);
  });

  it('a failing library refresh after a failed move never hides the move failure', async () => {
    const env = setup({ arr: { sonarr: { waitFails: true } } });
    env.library.refresh.mockImplementation(async () => { throw new Error('refresh secret-text'); });
    const { done } = await run(env);
    expect(done.steps.find((s) => s.name === 'move')!.message).toBe("Sonarr didn't finish the move. Moved: Title A, Title B. May be half-moved: Show S.");
  });

  it('accepts the folder name the app chose and restores watch history under that real path', async () => {
    const env = setup({ arr: { radarr: { renameTo: new Map([[1, 'Title A (2000) {tmdb-1001}']]) } } });
    const { done } = await run(env);
    expect(done.status).toBe('done');
    expect(env.paths.radarr.get(1)).toBe(`${rootPath('data', 'anime-movies')}/Title A (2000) {tmdb-1001}`);
    expect(stepStatus(done)).toEqual(['backup:ok', 'save-watch:ok', 'move:ok', 'rescan:ok', 'restore:ok', 'verify:ok']);
    expect(done.watch).toEqual({ saved: 3, restored: 3, users: 2, missing: [] });
    expect(env.jellyfin!.setCalls.map((c) => c.itemId).sort()).toEqual(['a-new', 'b-new', 'e-new']);
  });

  it('with writes off the start is refused with our sentence and nothing is backed up', async () => {
    const st = { ...moveState(), writesOn: ALL_WRITES_OFF };
    const env = setup({ state: st });
    const fp = planMoves({ keys: KEYS, allowCrossDrive: false } as never, st).fingerprint;
    await expect(env.svc.start(req({ fingerprint: fp }), 'backfill', james)).rejects.toThrow('This batch needs Sonarr and Radarr writes, which are off right now. Nothing was moved.');
    expect(env.radarr.backup).not.toHaveBeenCalled();
    expect(env.sonarr.backup).not.toHaveBeenCalled();
    expect(env.svc.batches(5)).toEqual([]);
    expect(env.lock.tryAcquire({ kind: 'apply', planKind: null, label: 'test' })).not.toBeNull();
  });

  it('a title whose path never changed fails the move and names it', async () => {
    const env = setup({ arr: { radarr: { stuck: new Set([2]) } } });
    const { done } = await run(env);
    expect(done.status).toBe('failed');
    expect(done.steps.find((s) => s.name === 'move')).toMatchObject({ status: 'failed', message: "These titles didn't move: Title B." });
    expect(env.jellyfin!.scan).not.toHaveBeenCalled();
    expect(saves(env.db)).toBe(3);
  });

  it('stops the batch when restored watch data does not match, naming the count, users and titles', async () => {
    const env = setup({ jf: { ignoreWrites: new Set(['b-new']) } });
    const { done } = await run(env);
    expect(done.status).toBe('stopped');
    expect(done.steps.find((s) => s.name === 'verify')).toMatchObject({
      status: 'failed',
      message: "Watch history didn't match after this batch: 2 of 3 entries restored for 2 users. Missing: Title B. The backfill is paused until you check it.",
    });
    expect(done.watch).toEqual({ saved: 3, restored: 2, users: 2, missing: ['Title B'] });
    expect(saves(env.db)).toBe(3);
    await expect(env.svc.start(req({ fingerprint: 'x' }), 'backfill', james)).rejects.toThrow(STOPPED);
    env.svc.acknowledge(done.id, james);
    expect(env.svc.batch(done.id)!.acknowledgedBy).toBe('James');
  });

  it('stops when a user was deleted during the rescan', async () => {
    const env = setup({ jf: { deleteUserAfterScan: 'u2' } });
    const { done } = await run(env);
    expect(done.status).toBe('stopped');
    expect(done.watch).toMatchObject({ saved: 3, restored: 2, users: 2, missing: ['Title B'] });
  });

  it('restores onto the item under the new path, not the old one Jellyfin has not dropped yet', async () => {
    const env = setup({ jf: { keepOldAfterScan: true } });
    const { done } = await run(env);
    expect(done.status).toBe('done');
    expect(env.jellyfin!.setCalls.map((c) => c.itemId).sort()).toEqual(['a-new', 'b-new', 'e-new']);
  });

  it('no managed Jellyfin: save, restore and verify pass with a plain message', async () => {
    const env = setup({ jf: null });
    const { done } = await run(env);
    expect(done.status).toBe('done');
    expect(stepStatus(done)).toEqual(['backup:ok', 'save-watch:ok', 'move:ok', 'rescan:ok', 'restore:ok', 'verify:ok']);
    for (const name of ['save-watch', 'restore', 'verify'] as const) {
      expect(done.steps.find((s) => s.name === name)!.message).toBe('No managed Jellyfin, so no watch history to save.');
    }
    expect(done.watch).toBeNull();
  });

  it('a failed backup stops the run before any editor call', async () => {
    const env = setup({ arr: { radarr: { backupFails: true } } });
    const { done } = await run(env);
    expect(done.status).toBe('failed');
    expect(stepStatus(done)[0]).toBe('backup:failed');
    expect(done.steps[0]!.message).toBe('Radarr backup failed, nothing was moved.');
    expect(env.radarr.edit).not.toHaveBeenCalled();
    expect(env.sonarr.edit).not.toHaveBeenCalled();
    expect(env.lock.tryAcquire({ kind: 'apply', planKind: null, label: 'test' })).not.toBeNull();
  });

  it('manual move to another section pins after the move; a failed move pins nothing', async () => {
    const env = setup();
    const { done } = await run(env, 'manual', { keys: ['radarr:1'], section: 'kids-movies' });
    expect(done.status).toBe('done');
    expect(env.classification.pin).toHaveBeenCalledWith('radarr:1', 'kids-movies', james);
    expect(env.order.indexOf('pin:radarr:1:kids-movies')).toBeGreaterThan(env.order.indexOf('radarr:wait'));
    expect(env.order.indexOf('pin:radarr:1:kids-movies')).toBeLessThan(env.order.indexOf('library:refresh'));

    const bad = setup({ arr: { radarr: { waitFails: true } } });
    await run(bad, 'manual', { keys: ['radarr:1'], section: 'kids-movies' });
    expect(bad.classification.pin).not.toHaveBeenCalled();
  });

  it('refuses a stale preview and a second batch while one runs', async () => {
    const env = setup();
    await expect(env.svc.start(req({ fingerprint: 'stale' }), 'backfill', james)).rejects.toThrow('Things changed since the preview. Preview again.');
    env.lock.tryAcquire({ kind: 'apply', planKind: null, label: 'test' })!();
    const fp = await fingerprintFor(env);
    const first = env.svc.start(req({ fingerprint: fp }), 'backfill', james);
    await first;
    await expect(env.svc.start(req({ fingerprint: fp }), 'backfill', james)).rejects.toThrow('Another change is still running.');
    await env.svc.whenIdle();
  });

  it('releases the lock when an unexpected error escapes', async () => {
    const env = setup();
    env.radarr.backup.mockImplementation(async () => { throw new TypeError('boom secret-text'); });
    const { done } = await run(env);
    expect(done.status).toBe('failed');
    expect(JSON.stringify(done)).not.toContain('secret-text');
    expect(env.lock.tryAcquire({ kind: 'apply', planKind: null, label: 'test' })).not.toBeNull();
  });

  it('refuses before the backup when a title without a Jellyfin id reaches it', async () => {
    const noId = makeItem({ kind: 'movie', sourceId: 4, title: 'No Id', tmdbId: null, path: '/data/Media-Server/Movies/Movies/No Id (1990)', section: 'movies' });
    const st = moveState();
    st.items.set(noId.key, noId);
    st.classifications.set(noId.key, cls(noId.key, 'anime-movies'));
    const env = setup({ state: st });
    const keys = [...KEYS, noId.key];
    const fp = planMoves({ keys, allowCrossDrive: false } as never, st).fingerprint;
    const batch = await env.svc.start(req({ keys, fingerprint: fp }), 'backfill', james);
    await env.svc.whenIdle();
    const done = env.svc.batch(batch.id)!;
    expect(done.status).toBe('failed');
    expect(done.steps[0]).toMatchObject({ name: 'backup', status: 'failed' });
    expect(done.steps[0]!.message).toContain('No Id');
    expect(env.radarr.backup).not.toHaveBeenCalled();
    expect(env.radarr.edit).not.toHaveBeenCalled();
  });

  it('recoverOnStartup does not throw on a malformed row and marks it failed', () => {
    const env = setup();
    env.db.prepare("INSERT INTO move_batches (id, created_at, status, json) VALUES (7, 'x', 'running', '{}')").run();
    env.db.prepare("INSERT INTO move_batches (id, created_at, status, json) VALUES (8, 'x', 'running', 'not json')").run();
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => env.svc.recoverOnStartup()).not.toThrow();
    err.mockRestore();
    const status = (id: number) => (env.db.prepare('SELECT status FROM move_batches WHERE id = ?').get(id) as { status: string }).status;
    expect([status(7), status(8)]).toEqual(['failed', 'failed']);
    // Rewritten as valid failed batches: the list and detail views can read them.
    expect(() => env.svc.batches(10)).not.toThrow();
    for (const id of [7, 8]) {
      const b = env.svc.batch(id)!;
      expect(b).toMatchObject({ id, status: 'failed', acknowledgedBy: null, backups: [], keys: [] });
      expect(b.steps.map((s) => s.name)).toEqual(['backup', 'save-watch', 'move', 'rescan', 'restore', 'verify']);
      expect(b.steps[0]).toMatchObject({ status: 'failed', message: 'Brigarr restarted during this batch. Check these titles in Sonarr/Radarr before going on.' });
    }
    expect(env.db.prepare("SELECT target, who_name FROM change_log WHERE action = 'batch:recover' ORDER BY id").all())
      .toEqual([{ target: 'batch:7', who_name: 'Brigarr' }, { target: 'batch:8', who_name: 'Brigarr' }]);
  });

  it('recoverOnStartup turns a running batch into a failed one', async () => {
    const env = setup();
    const { started } = { started: await env.svc.start(req({ fingerprint: await fingerprintFor(env) }), 'backfill', james) };
    await env.svc.whenIdle();
    env.db.prepare("UPDATE move_batches SET status = 'running' WHERE id = ?").run(started.id);
    const row = env.db.prepare('SELECT json FROM move_batches WHERE id = ?').get(started.id) as { json: string };
    const json = JSON.parse(row.json);
    json.status = 'running';
    json.steps[5] = { ...json.steps[5], status: 'running', message: null };
    env.db.prepare('UPDATE move_batches SET json = ? WHERE id = ?').run(JSON.stringify(json), started.id);
    env.svc.recoverOnStartup();
    const b = env.svc.batch(started.id)!;
    expect(b.status).toBe('failed');
    expect(b.steps[5]).toMatchObject({ status: 'failed', message: 'Brigarr restarted during this batch. Check these titles in Sonarr/Radarr before going on.' });
    expect(logActions(env.db).at(-1)).toBe('batch:recover');
  });

  it('purgeWatchSaves deletes saves of batches done 31+ days ago, keeps 29 days and stopped batches', () => {
    const env = setup();
    const add = (id: number, status: string, ageDays: number) => {
      env.db.prepare('INSERT INTO move_batches (id, created_at, finished_at, status, json) VALUES (?, ?, ?, ?, ?)')
        .run(id, 'x', new Date(T0.getTime() - ageDays * DAY).toISOString(), status, '{}');
      env.db.prepare('INSERT INTO watch_saves (batch_id, user_id, stable_id, season, episode, json) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, 'u1', 'movie:1', null, null, '{}');
    };
    add(1, 'done', 31);
    add(2, 'done', 29);
    add(3, 'stopped', 90);
    add(4, 'failed', 90);
    expect(env.svc.purgeWatchSaves()).toBe(1);
    expect((env.db.prepare('SELECT batch_id FROM watch_saves ORDER BY batch_id').all() as Array<{ batch_id: number }>).map((r) => r.batch_id)).toEqual([2, 3, 4]);
  });

  it('purgeWatchSaves also deletes saves of failed/stopped batches checked 31+ days ago, keeps 29 days and unchecked ones', () => {
    const env = setup();
    const add = (id: number, status: string, ackDays: number | null) => {
      env.db.prepare('INSERT INTO move_batches (id, created_at, finished_at, status, json, acknowledged_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, 'x', new Date(T0.getTime() - 200 * DAY).toISOString(), status, '{}', ackDays === null ? null : new Date(T0.getTime() - ackDays * DAY).toISOString());
      env.db.prepare('INSERT INTO watch_saves (batch_id, user_id, stable_id, season, episode, json) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, 'u1', 'movie:1', null, null, '{}');
    };
    add(1, 'failed', 31);
    add(2, 'stopped', 31);
    add(3, 'stopped', 29);
    add(4, 'failed', null);
    expect(env.svc.purgeWatchSaves()).toBe(2);
    expect((env.db.prepare('SELECT batch_id FROM watch_saves ORDER BY batch_id').all() as Array<{ batch_id: number }>).map((r) => r.batch_id)).toEqual([3, 4]);
  });

  it('acknowledge records when, and the saves go 30 days after that', async () => {
    let at = T0;
    const env = setup({ arr: { radarr: { waitFails: true } }, now: () => at });
    const { done } = await run(env);
    env.svc.acknowledge(done.id, james);
    expect(saves(env.db)).toBe(3);
    at = new Date(T0.getTime() + 31 * DAY);
    expect(env.svc.purgeWatchSaves()).toBe(3);
  });

  it('acknowledge refuses a batch that is done', async () => {
    const env = setup();
    const { done } = await run(env);
    expect(() => env.svc.acknowledge(done.id, james)).toThrow('Only a stopped or failed batch needs checking.');
  });
});

describe('batch start checks every write it needs up front (phase 8b, R11)', () => {
  const jfState = (writesOn: MoveState['writesOn']): MoveState => ({
    ...moveState(),
    managedJellyfin: true,
    jellyfinPaths: new Map([
      [JELLYFIN_LIBRARIES['anime-movies'].name, [rootPath('data', 'anime-movies')]],
      [JELLYFIN_LIBRARIES['anime-shows'].name, [rootPath('data', 'anime-shows')]],
    ]),
    writesOn,
  });
  const refused = async (st: MoveState, message: string) => {
    const env = setup({ state: st });
    const fp = planMoves({ keys: KEYS, allowCrossDrive: false } as never, st).fingerprint;
    await expect(env.svc.start(req({ fingerprint: fp }), 'backfill', james)).rejects.toThrow(message);
    expect(env.order).toEqual([]);
    expect(env.radarr.backup).not.toHaveBeenCalled();
    expect(env.sonarr.backup).not.toHaveBeenCalled();
    expect(env.radarr.edit).not.toHaveBeenCalled();
    expect(env.sonarr.edit).not.toHaveBeenCalled();
    expect(env.svc.batches(5)).toEqual([]);
    expect(env.lock.tryAcquire({ kind: 'apply', planKind: null, label: 'test' })).not.toBeNull();
  };

  it('batch with sonarr writes on but jellyfin writes off is refused up front', async () => {
    await refused(jfState({ ...ALL_WRITES_ON, jellyfin: false }), 'This batch needs Jellyfin writes, which are off right now. Nothing was moved.');
  });

  it('a batch half of whose titles could move is refused whole, not half-moved (the old stall)', async () => {
    await refused({ ...moveState(), writesOn: { ...ALL_WRITES_ON, radarr: false } }, 'This batch needs Radarr writes, which are off right now. Nothing was moved.');
  });

  it('stage stepped back between batches (the moves view is all off): the next start is refused up front', async () => {
    await refused(jfState(ALL_WRITES_OFF), 'This batch needs Sonarr, Radarr and Jellyfin writes, which are off right now. Nothing was moved.');
  });

  it('with every write it needs on, the batch runs', async () => {
    const st = jfState({ ...ALL_WRITES_OFF, sonarr: true, radarr: true, jellyfin: true });
    const env = setup({ state: st });
    const fp = planMoves({ keys: KEYS, allowCrossDrive: false } as never, st).fingerprint;
    const b = await env.svc.start(req({ fingerprint: fp }), 'backfill', james);
    await env.svc.whenIdle();
    expect(env.svc.batch(b.id)!.status).toBe('done');
  });
});
