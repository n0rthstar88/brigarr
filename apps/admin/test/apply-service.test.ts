import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BRIGARR_FORMATS, BRIGARR_PROFILE_NAME, rootPath, type Classification, type LibraryItem } from '@brigarr/contracts';
import { ClientError, type ArrTag, type CustomFormat, type EditBody, type QualityProfile, type RootFolder } from '@brigarr/clients';
import { describe, expect, it, vi } from 'vitest';
import { createApplyService, createLock, ConflictError } from '../src/server/apply-service';
import { addLibraryStep } from '../src/server/apply-service';
import { openDb } from '../src/server/db';
import { fingerprint } from '../src/server/fingerprint';
import { createStateService } from '../src/server/state-service';
import { james, makeItem } from './helpers';
import { ALL_WRITES_OFF, ALL_WRITES_ON, type WritesOn } from '../src/server/writes';

const FIX = join(__dirname, '../../../packages/clients/test/fixtures');
const H = { kind: 'apply' as const, planKind: null, label: 'test' };
const fx = (f: string) => JSON.parse(readFileSync(join(FIX, f), 'utf8'));

/** A fake app over in-memory state; every write lands in the shared `log`. */
class FakeArr {
  roots: RootFolder[] = [];
  folders = new Set<string>();
  paths = new Map<number, string>();
  tagList: ArrTag[] = [];
  titleTagMap = new Map<number, number[]>();
  profiles: QualityProfile[] = [];
  formats: CustomFormat[] = [];
  titleProfileMap = new Map<number, number>();
  edits: EditBody[] = [];
  saved: { profiles: QualityProfile[]; formats: CustomFormat[] } = { profiles: [], formats: [] };
  backupFails = false;
  onBackup: (() => void) | null = null;
  failWrite: ((what: string) => boolean) | null = null;
  gate: Promise<void> | null = null;
  private nextId = 100;
  constructor(readonly app: 'sonarr' | 'radarr', readonly log: string[]) {}

  private write(what: string) {
    if (this.failWrite?.(what)) throw new ClientError(this.app, 'HTTP 400', 400);
    this.log.push(`${this.app}:${what}`);
  }
  async rootFolders() { return this.roots; }
  async folderExists(p: string) { return this.folders.has(p) || this.roots.some((r) => r.path === p); }
  async addRootFolder(path: string) {
    this.write(`add-root:${path}`);
    const r = { id: this.nextId++, path, freeSpace: 1, accessible: true };
    this.roots.push(r);
    return r;
  }
  async removeRootFolder(id: number) { this.write(`remove-root:${id}`); this.roots = this.roots.filter((r) => r.id !== id); }
  async tags() { return this.tagList; }
  async createTag(label: string) {
    this.write(`create-tag:${label}`);
    const t = { id: this.nextId++, label };
    this.tagList.push(t);
    return t;
  }
  async titleTags() { return this.titleTagMap; }
  async titlePaths() { return this.paths; }
  async titleProfiles() { return this.titleProfileMap; }
  async edit(b: EditBody) { await this.gate; this.write(`edit:${b.applyTags ?? 'profile'}:${b.ids.length}`); this.edits.push(b); }
  async backup() {
    this.log.push(`${this.app}:backup`);
    this.onBackup?.();
    if (this.backupFails) throw new ClientError(this.app, 'backup failed');
    return { name: `${this.app}_backup.zip` };
  }
  async qualityProfiles() { return this.profiles; }
  async qualityProfileSchema() { return fx(`${this.app}-qualityprofile-schema.json`) as QualityProfile; }
  async customFormats() { return this.formats; }
  async customFormatSchema() { return fx(`${this.app}-customformat-schema.json`) as unknown[]; }
  async saveCustomFormat(f: CustomFormat) {
    this.write(`save-format:${f.name}`);
    const saved = { ...f, id: f.id ?? this.nextId++ };
    this.formats = [...this.formats.filter((x) => x.id !== saved.id), saved];
    this.saved.formats.push(saved);
    return saved;
  }
  async saveQualityProfile(p: QualityProfile) {
    this.write(`save-profile:${p.name}`);
    const saved = { ...p, id: p.id ?? this.nextId++ };
    this.saved.profiles.push(saved);
    this.profiles = [...this.profiles.filter((x) => x.id !== saved.id), saved];
    return saved;
  }
}

function setup(over: { items?: LibraryItem[]; classes?: Map<string, Classification>; writesOn?: WritesOn; jellyfin?: unknown; seerr?: unknown } = {}) {
  const log: string[] = [];
  const db = openDb(':memory:');
  db.prepare("INSERT INTO settings (key, json) VALUES ('layout', ?)").run(JSON.stringify({ drives: ['data'], defaultDrive: 'data' }));
  const sonarr = new FakeArr('sonarr', log);
  const radarr = new FakeArr('radarr', log);
  for (const a of [sonarr, radarr]) {
    a.folders.add('/data/Media-Server');
    for (const s of ['movies', 'shows', 'anime-movies', 'anime-shows', 'kids-movies', 'kids-shows'] as const) a.folders.add(rootPath('data', s));
  }
  const items = over.items ?? [];
  const classes = over.classes ?? new Map<string, Classification>();
  const state = createStateService({
    sonarr: sonarr as never, radarr: radarr as never, jellyfin: (over.jellyfin ?? null) as never, db, writesOn: over.writesOn ?? ALL_WRITES_ON,
    seerr: (over.seerr ?? null) as never,
    library: { allItems: () => ({ items }) }, classification: { all: () => classes },
  });
  const lock = createLock();
  const service = createApplyService({ db, state, writers: { sonarr: sonarr as never, radarr: radarr as never, jellyfin: (over.jellyfin ?? null) as never, seerr: (over.seerr ?? null) as never }, lock });
  return { log, db, sonarr, radarr, service, state, lock };
}

const settle = async (s: ReturnType<typeof setup>, id: number) => {
  await s.service.whenIdle();
  return s.service.run(id)!;
};
const logRows = (db: ReturnType<typeof openDb>) =>
  db.prepare("SELECT action, target FROM change_log WHERE action LIKE 'apply:%' ORDER BY id").all() as Array<{ action: string; target: string }>;

describe('fingerprint', () => {
  it('ignores key order and is sha256 hex', () => {
    expect(fingerprint({ a: 1, b: { c: [1, { y: 2, x: 1 }] } })).toBe(fingerprint({ b: { c: [1, { x: 1, y: 2 }] }, a: 1 }));
    expect(fingerprint({ a: 1 })).toMatch(/^[0-9a-f]{64}$/);
    expect(fingerprint({ a: 1 })).not.toBe(fingerprint({ a: 2 }));
  });
});

describe('apply: folders', () => {
  it('backs up both apps first, runs the plan in order, logs every step', async () => {
    const s = setup();
    const plan = await s.service.preview('folders', {});
    expect(plan.changes).toHaveLength(6);
    const started = await s.service.apply('folders', { fingerprint: plan.fingerprint, options: { assignProfile: false } }, james);
    expect(started.status).toBe('running');
    const run = await settle(s, started.id);
    expect(run.status).toBe('done');
    expect(run.failed).toBeNull();
    expect(s.log.slice(0, 2)).toEqual(['sonarr:backup', 'radarr:backup']);
    expect(s.log.slice(2)).toEqual(plan.changes.map((c) => `${c.target}:add-root:${c.detail.path}`));
    expect(run.backups).toEqual([{ app: 'sonarr', name: 'sonarr_backup.zip' }, { app: 'radarr', name: 'radarr_backup.zip' }]);
    expect(run.done).toEqual(plan.changes.map((c) => c.id));
    expect(logRows(s.db)).toEqual(plan.changes.map((c) => ({ action: 'apply:add-root', target: c.id })));
    expect(s.service.runs(5)[0]?.id).toBe(run.id);
  });

  it('refuses a stale preview: 409, no writes, no backup', async () => {
    const s = setup();
    const plan = await s.service.preview('folders', {});
    s.sonarr.roots.push({ id: 1, path: rootPath('data', 'shows'), freeSpace: 1, accessible: true });
    await expect(s.service.apply('folders', { fingerprint: plan.fingerprint, options: { assignProfile: false } }, james))
      .rejects.toThrow(new ConflictError('Things changed since the preview. Preview again.'));
    expect(s.log).toEqual([]);
    // and the lock was released
    const fresh = await s.service.preview('folders', {});
    await s.service.apply('folders', { fingerprint: fresh.fingerprint, options: { assignProfile: false } }, james);
    await s.service.whenIdle();
  });

  it('a failed backup stops the run before any change', async () => {
    const s = setup();
    s.sonarr.backupFails = true;
    const plan = await s.service.preview('folders', {});
    const run = await settle(s, (await s.service.apply('folders', { fingerprint: plan.fingerprint, options: { assignProfile: false } }, james)).id);
    expect(run.status).toBe('failed');
    expect(run.failed).toEqual({ id: 'backup:sonarr', message: 'Sonarr backup failed, nothing was changed.' });
    expect(s.log).toEqual(['sonarr:backup']);
  });

  it('the first failure stops the run, later changes never run, and the lock is released', async () => {
    const s = setup();
    const plan = await s.service.preview('folders', {});
    let n = 0;
    s.radarr.failWrite = (w) => w.startsWith('add-root') && ++n === 2;
    const run = await settle(s, (await s.service.apply('folders', { fingerprint: plan.fingerprint, options: { assignProfile: false } }, james)).id);
    expect(run.status).toBe('failed');
    expect(run.done).toEqual([plan.changes[0]!.id]);
    expect(run.failed).toEqual({ id: plan.changes[1]!.id, message: 'Radarr refused: HTTP 400' });
    expect(s.log.filter((l) => l.includes('add-root'))).toHaveLength(1);
    expect(s.lock.tryAcquire(H)).not.toBeNull();
  });

  it('a second apply while one runs gets 409', async () => {
    const s = setup();
    const plan = await s.service.preview('folders', {});
    let open!: () => void;
    s.sonarr.onBackup = () => {};
    s.radarr.gate = new Promise((r) => { open = r; });
    s.radarr.backup = async function () { await s.radarr.gate; return { name: 'r.zip' }; };
    const body = { fingerprint: plan.fingerprint, options: { assignProfile: false } };
    const first = await s.service.apply('folders', body, james);
    await expect(s.service.apply('folders', body, james)).rejects.toThrow(new ConflictError('Another change is still running.'));
    open();
    expect((await settle(s, first.id)).status).toBe('done');
  });

  it('blocked changes are skipped and run no backup', async () => {
    const s = setup({ writesOn: ALL_WRITES_OFF });
    const plan = await s.service.preview('folders', {});
    expect(plan.changes.every((c) => c.blockedBy)).toBe(true);
    const run = await settle(s, (await s.service.apply('folders', { fingerprint: plan.fingerprint, options: { assignProfile: false } }, james)).id);
    expect(run.status).toBe('done');
    expect(run.skipped).toEqual(plan.changes.map((c) => c.id));
    expect(run.backups).toEqual([]);
    expect(s.log).toEqual([]);
  });

  it('remove-root re-checks the root and refuses when it gained a title', async () => {
    const s = setup();
    s.sonarr.roots.push({ id: 7, path: '/data/Media-Server/Anime', freeSpace: 1, accessible: true });
    const plan = await s.service.preview('folders', {});
    const removal = plan.changes.find((c) => c.action === 'remove-root')!;
    expect(removal.blockedBy).toBeNull();
    // a title lands after the preview was checked, while the backup runs
    s.sonarr.onBackup = () => { s.sonarr.paths.set(1, '/data/Media-Server/Anime/New Show'); };
    const run = await settle(s, (await s.service.apply('folders', { fingerprint: plan.fingerprint, options: { assignProfile: false } }, james)).id);
    expect(run.status).toBe('failed');
    expect(run.failed).toEqual({ id: removal.id, message: 'The old Anime root on data still has titles.' });
    expect(s.sonarr.roots.some((r) => r.id === 7)).toBe(true);
    expect(s.log.some((l) => l.includes('remove-root'))).toBe(false);
  });
});

describe('apply: tags', () => {
  it('chunks 1,201 ids into 500/500/201 and resolves a label created in the same run', async () => {
    const items = Array.from({ length: 1201 }, (_, i) => makeItem({ kind: 'show', sourceId: i + 1 }));
    const classes = new Map(items.map((i) => [i.key, { tags: ['kids'] } as unknown as Classification]));
    const s = setup({ items, classes });
    const plan = await s.service.preview('tags', {});
    expect(plan.changes.map((c) => c.action)).toEqual(['create-tag', 'set-tags']);
    const run = await settle(s, (await s.service.apply('tags', { fingerprint: plan.fingerprint, options: { assignProfile: false } }, james)).id);
    expect(run.status).toBe('done');
    expect(s.sonarr.edits.map((e) => e.ids.length)).toEqual([500, 500, 201]);
    const newId = s.sonarr.tagList.find((t) => t.label === plan.changes[0]!.detail.label)!.id;
    expect(s.sonarr.edits.every((e) => e.tags?.[0] === newId && e.applyTags === 'add')).toBe(true);
    expect(logRows(s.db).map((r) => r.action)).toEqual(['apply:create-tag', 'apply:set-tags']);
  });
});

describe('apply: quality', () => {
  it('after creating the formats, the profile carries their real ids (never 0) and every other format at score 0', async () => {
    const s = setup();
    // A format made by hand: Sonarr/Radarr refuse a profile that doesn't list every custom format.
    for (const app of [s.sonarr, s.radarr]) app.formats = [{ id: 50, name: 'My 4K', specifications: [] }];
    const plan = await s.service.preview('quality', { assignProfile: false });
    const placeholder = plan.changes.find((c) => c.id === `sonarr:create-profile:${BRIGARR_PROFILE_NAME}`)!;
    const previewed = (placeholder.detail.profile as QualityProfile).formatItems;
    expect(previewed.filter((f) => f.name !== 'My 4K').every((f) => f.format === 0)).toBe(true);
    const run = await settle(s, (await s.service.apply('quality', { fingerprint: plan.fingerprint, options: { assignProfile: false } }, james)).id);
    expect(run.status).toBe('done');
    for (const app of [s.sonarr, s.radarr]) {
      const profile = app.saved.profiles[0]!;
      expect(profile.formatItems).toHaveLength(BRIGARR_FORMATS.length + 1);
      expect(profile.formatItems.map((f) => f.name)).toEqual(previewed.map((f) => f.name));
      expect(profile.formatItems.find((f) => f.name === 'My 4K')).toEqual({ format: 50, name: 'My 4K', score: 0 });
      for (const f of profile.formatItems.filter((x) => x.name !== 'My 4K')) {
        expect(f.format).toBeGreaterThanOrEqual(100);
        expect(app.formats.find((x) => x.id === f.format)?.name).toBe(f.name);
      }
      // formats were sent with the app's own spec templates
      expect(app.saved.formats).toHaveLength(BRIGARR_FORMATS.length);
      expect((app.saved.formats[0]!.specifications[0] as { implementation: string }).implementation).toMatch(/Specification$/);
    }
    // formats are saved before the profile, per app
    const order = s.log.filter((l) => l.startsWith('sonarr:save'));
    expect(order.at(-1)).toBe(`sonarr:save-profile:${BRIGARR_PROFILE_NAME}`);
  });
});

describe('apply: writes per app', () => {
  it('quality: a partial allow-list blocks only the app it leaves out', async () => {
    const s = setup({ writesOn: { sonarr: false, radarr: true, jellyfin: false, sabnzbd: false } });
    const plan = await s.service.preview('quality', { assignProfile: false });
    const of = (app: string) => plan.changes.filter((c) => c.target === app);
    expect(of('sonarr').every((c) => c.blockedBy === "Writes are off for this right now (WRITE_HOSTS or WRITES_STAGE).")).toBe(true);
    expect(of('radarr').length).toBeGreaterThan(0);
    expect(of('radarr').every((c) => c.blockedBy === null)).toBe(true);
  });
});

describe('apply: jellyfin tags', () => {
  it('writes only Brigarr tags, counts the items it changed, and never more than 4 at a time', async () => {
    const items = Array.from({ length: 10 }, (_, i) => makeItem({ kind: 'movie', sourceId: i + 1, tmdbId: 500 + i }));
    const classes = new Map(items.map((i) => [i.key, { tags: ['kids'] } as unknown as Classification]));
    let active = 0;
    let peak = 0;
    const calls: Array<{ id: string; keepsHandTag: boolean; add: string[] }> = [];
    const jellyfin = {
      libraries: async () => [], itemCount: async () => 0,
      itemsByProvider: async () => ({ movies: new Map(items.map((i) => [i.tmdbId!, `jf-${i.tmdbId}`])), series: new Map() }),
      setTags: async (id: string, keep: (t: string) => boolean, add: string[]) => {
        active++; peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 2));
        active--;
        calls.push({ id, keepsHandTag: keep('keep'), add });
        return id.endsWith('0') || id.endsWith('1') ? false : true;
      },
    };
    const s = setup({ items, classes, jellyfin });
    const plan = await s.service.preview('tags', {});
    const jfChange = plan.changes.find((c) => c.action === 'jellyfin-tags')!;
    expect(jfChange.detail).toMatchObject({ matched: 10, unmatched: 0 });
    const run = await settle(s, (await s.service.apply('tags', { fingerprint: plan.fingerprint, options: { assignProfile: false } }, james)).id);
    expect(run.status).toBe('done');
    expect(calls).toHaveLength(10);
    expect(calls.every((c) => c.keepsHandTag && c.add[0] === 'kids')).toBe(true);
    expect(peak).toBeLessThanOrEqual(4);
    const row = s.db.prepare("SELECT after_json FROM change_log WHERE target = 'jellyfin:jellyfin-tags'").get() as { after_json: string };
    expect(JSON.parse(row.after_json)).toEqual({ checked: 10, written: 8 });
  });
});

describe('apply: robustness', () => {
  const body = (fp: string) => ({ fingerprint: fp, options: { assignProfile: false } });

  it('a failing run insert releases the lock', async () => {
    const s = setup();
    const plan = await s.service.preview('folders', {});
    s.db.exec('ALTER TABLE apply_runs RENAME TO apply_runs_gone');
    await expect(s.service.apply('folders', body(plan.fingerprint), james)).rejects.toThrow();
    s.db.exec('ALTER TABLE apply_runs_gone RENAME TO apply_runs');
    const run = await s.service.apply('folders', body(plan.fingerprint), james);
    expect((await settle(s, run.id)).status).toBe('done');
  });

  it('a failing final save still releases the lock and rejects nothing', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const s = setup();
    const plan = await s.service.preview('folders', {});
    // Break the table once the first write has happened (during the first backup).
    s.sonarr.onBackup = () => { s.db.exec('ALTER TABLE apply_runs RENAME TO apply_runs_gone'); };
    const run = await s.service.apply('folders', body(plan.fingerprint), james);
    await expect(s.service.whenIdle()).resolves.toBeUndefined();
    expect(run.status).toBe('running');
    s.db.exec('ALTER TABLE apply_runs_gone RENAME TO apply_runs');
    expect(s.lock.tryAcquire(H)).not.toBeNull();
    expect(logged).toHaveBeenCalledTimes(1);
    logged.mockRestore();
  });

  it('recoverOnStartup marks runs left running as failed, logs each one and rewrites a half-written row', () => {
    const s = setup();
    const running = { id: 1, kind: 'folders', startedAt: 'a', finishedAt: null, who: 'James', status: 'running', backups: [], done: ['x'], skipped: [], failed: null };
    s.db.prepare('INSERT INTO apply_runs (id, kind, started_at, json) VALUES (?, ?, ?, ?)').run(1, 'folders', 'a', JSON.stringify(running));
    s.db.prepare('INSERT INTO apply_runs (id, kind, started_at, json) VALUES (?, ?, ?, ?)').run(2, 'tags', 'b', '{}');
    const done = { ...running, id: 3, status: 'done', finishedAt: 'c', done: [] };
    s.db.prepare('INSERT INTO apply_runs (id, kind, started_at, json) VALUES (?, ?, ?, ?)').run(3, 'folders', 'c', JSON.stringify(done));
    s.service.recoverOnStartup();
    const msg = 'Brigarr restarted during this run. Check Sonarr, Radarr and Jellyfin before going on.';
    expect(s.service.run(1)).toMatchObject({ status: 'failed', done: ['x'], failed: { id: 'run', message: msg } });
    expect(s.service.run(1)!.finishedAt).not.toBeNull();
    expect(s.service.run(2)).toMatchObject({ id: 2, kind: 'tags', startedAt: 'b', status: 'failed', backups: [], done: [], skipped: [], failed: { id: 'run', message: msg } });
    expect(s.service.run(3)).toEqual(done);
    expect(() => s.service.runs(10)).not.toThrow();
    expect(s.db.prepare("SELECT target FROM change_log WHERE action = 'apply:recover' ORDER BY id").all()).toEqual([{ target: 'run:1' }, { target: 'run:2' }]);
  });

  it('assign-profile only touches the titles that were previewed', async () => {
    const s = setup();
    s.sonarr.profiles = [{ id: 1, name: 'Any' } as never];
    s.sonarr.titleProfileMap = new Map([[1, 1], [2, 1]]);
    // Radarr has nothing to assign.
    const plan = await s.service.preview('quality', { assignProfile: true });
    const assign = plan.changes.find((c) => c.action === 'assign-profile')!;
    expect(assign.detail.ids).toEqual([1, 2]);
    // A title appears while the backup runs.
    s.sonarr.onBackup = () => { s.sonarr.titleProfileMap.set(3, 1); };
    const run = await settle(s, (await s.service.apply('quality', { fingerprint: plan.fingerprint, options: { assignProfile: true } }, james)).id);
    expect(run.status).toBe('done');
    const edit = s.sonarr.edits.find((e) => e.qualityProfileId !== undefined)!;
    expect(edit.ids).toEqual([1, 2]);
  });
});

describe('lock holder', () => {
  it('lock remembers and clears its holder', () => {
    const lock = createLock();
    const release = lock.tryAcquire({ kind: 'apply', planKind: 'tags', label: 'Applying tags' })!;
    expect(lock.holder()).toEqual({ kind: 'apply', id: null, planKind: 'tags', label: 'Applying tags' });
    lock.setId(7);
    expect(lock.holder()).toEqual({ kind: 'apply', id: 7, planKind: 'tags', label: 'Applying tags' });
    lock.setId(7, 'Applying tags now');
    expect(lock.holder()?.label).toBe('Applying tags now');
    expect(lock.tryAcquire(H)).toBeNull();
    release();
    expect(lock.holder()).toBeNull();
  });

  it('apply while locked throws ConflictError with running', async () => {
    const s = setup();
    s.lock.tryAcquire({ kind: 'move', planKind: null, label: 'Moving 1000 Men and Me' });
    s.lock.setId(4);
    const plan = await s.service.preview('folders', {});
    const err = await s.service.apply('folders', { fingerprint: plan.fingerprint, options: { assignProfile: false } }, james).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as ConflictError).message).toBe('Another change is still running.');
    expect((err as ConflictError).running).toEqual({ kind: 'move', id: 4, planKind: null, label: 'Moving 1000 Men and Me' });
  });

  it('a new run stores total = runnable changes and holds the lock with its id and label', async () => {
    const s = setup({ writesOn: { sonarr: true, radarr: false, jellyfin: true, sabnzbd: false } });
    const plan = await s.service.preview('folders', {});
    const runnable = plan.changes.filter((c) => !c.blockedBy).length;
    expect(runnable).toBeGreaterThan(0);
    expect(runnable).toBeLessThan(plan.changes.length);
    let seen: unknown = null;
    s.sonarr.onBackup = () => { seen = s.lock.holder(); };
    const started = await s.service.apply('folders', { fingerprint: plan.fingerprint, options: { assignProfile: false } }, james);
    expect(started.total).toBe(runnable);
    await s.service.whenIdle();
    expect(seen).toEqual({ kind: 'apply', id: started.id, planKind: 'folders', label: 'Applying folder changes' });
    expect(s.service.run(started.id)!.total).toBe(runnable);
    expect(s.lock.holder()).toBeNull();
  });

  it('labels quality and tags runs', async () => {
    for (const [kind, label] of [['quality', 'Applying quality changes'], ['tags', 'Applying tags']] as const) {
      const s = setup();
      const plan = await s.service.preview(kind, {});
      let seen: { label?: string } | null = null;
      s.sonarr.onBackup = () => { seen = s.lock.holder(); };
      await s.service.apply(kind, { fingerprint: plan.fingerprint, options: { assignProfile: false } }, james);
      await s.service.whenIdle();
      if (plan.changes.some((c) => !c.blockedBy)) expect(seen).toMatchObject({ label, planKind: kind });
    }
  });
});

describe('apply: Seerr folders (phase 8b)', () => {
  class FakeSeerr {
    servers_: Record<'sonarr' | 'radarr', Array<Record<string, unknown>>> = {
      sonarr: [{ id: 0, name: 'Sonarr', is4k: false, activeDirectory: '/data/Media-Server/Shows/Shows', activeAnimeDirectory: '/data/Media-Server/Anime' }],
      radarr: [{ id: 1, name: 'Radarr', is4k: false, activeDirectory: '/data/Media-Server/Films' }],
    };
    down = false;
    puts: string[] = [];
    beforePut: (() => void) | null = null;
    constructor(readonly log: string[]) {}
    async servers(app: 'sonarr' | 'radarr') {
      if (this.down) throw new ClientError('seerr', 'fetch failed');
      return this.servers_[app].map((s) => ({ ...s }));
    }
    async setFolders(app: 'sonarr' | 'radarr', id: number, f: { activeDirectory: string; activeAnimeDirectory?: string }) {
      if (this.down) throw new ClientError('seerr', 'fetch failed');
      this.beforePut?.();
      const s = this.servers_[app].find((x) => x.id === id)!;
      Object.assign(s, f);
      this.log.push(`seerr:${app}:${id}:${f.activeDirectory}:${f.activeAnimeDirectory ?? '-'}`);
    }
  }

  it('the Seerr rows run after the roots and set the folders; other fields untouched', async () => {
    const log: string[] = [];
    const seerr = new FakeSeerr(log);
    const s = setup({ seerr });
    seerr.log.splice(0);
    const plan = await s.service.preview('folders', {});
    expect(plan.changes.filter((c) => c.target === 'seerr').map((c) => c.id)).toEqual([
      'seerr:folders:radarr:1:activeDirectory', 'seerr:folders:sonarr:0:activeAnimeDirectory',
    ]);
    const run = await settle(s, (await s.service.apply('folders', { fingerprint: plan.fingerprint, options: { assignProfile: false } }, james)).id);
    expect(run.status).toBe('done');
    expect(log).toEqual(['seerr:radarr:1:/data/Media-Server/Movies/Movies:-', 'seerr:sonarr:0:/data/Media-Server/Shows/Shows:/data/Media-Server/Anime Shows']);
    expect(s.log.at(-1)).toMatch(/add-root/);
  });

  it("Seerr's folder changed by hand during the run: that row fails with a plain sentence, the roots' results stand", async () => {
    const seerr = new FakeSeerr([]);
    const s = setup({ seerr });
    const plan = await s.service.preview('folders', {});
    s.sonarr.onBackup = () => { seerr.servers_.radarr[0]!.activeDirectory = '/data/Media-Server/Other'; };
    const run = await settle(s, (await s.service.apply('folders', { fingerprint: plan.fingerprint, options: { assignProfile: false } }, james)).id);
    expect(run.status).toBe('failed');
    expect(run.failed).toEqual({ id: 'seerr:folders:radarr:1:activeDirectory', message: "Seerr's Radarr folder changed since the preview. Preview again." });
    expect(run.done.filter((id) => id.includes('add-root'))).toHaveLength(plan.changes.filter((c) => c.action === 'add-root').length);
    expect(seerr.servers_.radarr[0]!.activeDirectory).toBe('/data/Media-Server/Other');
  });

  it('Seerr down during the run: the row fails once (no retry), the roots stay done', async () => {
    const seerr = new FakeSeerr([]);
    const s = setup({ seerr });
    const plan = await s.service.preview('folders', {});
    s.sonarr.onBackup = () => { seerr.down = true; };
    const run = await settle(s, (await s.service.apply('folders', { fingerprint: plan.fingerprint, options: { assignProfile: false } }, james)).id);
    expect(run.status).toBe('failed');
    expect(run.failed).toEqual({ id: 'seerr:folders:radarr:1:activeDirectory', message: 'Seerr failed: fetch failed' });
    expect(run.done.filter((id) => id.includes('add-root')).length).toBeGreaterThan(0);
  });
});

describe('apply: Jellyfin scan after new libraries (audit F2)', () => {
  it('adds the libraries, then scans once', async () => {
    const calls: string[] = [];
    const jellyfin = {
      libraries: async () => [], itemCount: async () => 0,
      addLibrary: async (name: string) => { calls.push(`add:${name}`); },
      addLibraryPath: async () => { calls.push('path'); },
      scan: async () => { calls.push('scan'); },
    };
    const s = setup({ jellyfin });
    const plan = await s.service.preview('folders', {});
    expect(plan.changes.at(-1)?.action).toBe('scan-libraries');
    const run = await settle(s, (await s.service.apply('folders', { fingerprint: plan.fingerprint, options: { assignProfile: false } }, james)).id);
    expect(run.status).toBe('done');
    expect(calls.filter((c) => c.startsWith('add:'))).toHaveLength(6);
    expect(calls.at(-1)).toBe('scan');
    expect(calls.filter((c) => c === 'scan')).toHaveLength(1);
  });
});

describe('apply: add-library on a slow Jellyfin (8c)', () => {
  const detail = { name: 'Anime Movies', collectionType: 'movies' as const, paths: ['/data/Media-Server/Anime/Movies', '/data2/Media-Server/Anime/Movies'] };

  it('add-library timeout counts done when Jellyfin has the library', async () => {
    const { ClientError } = await import('@brigarr/clients');
    const jf = {
      addLibrary: async () => { throw new ClientError('jellyfin', 'unreachable'); },
      libraries: async () => [{ name: 'Anime Movies', itemId: 'x', collectionType: 'movies', paths: [...detail.paths] }],
    };
    expect(await addLibraryStep(jf, detail)).toEqual({ after: { name: 'Anime Movies', paths: detail.paths, foundAfterTimeout: true } });
  });

  it('polish #9: a path Jellyfin wrote with a trailing slash still counts', async () => {
    const { ClientError } = await import('@brigarr/clients');
    const jf = { addLibrary: async () => { throw new ClientError('jellyfin', 'unreachable'); }, libraries: async () => [{ name: 'Anime Movies', itemId: 'x', collectionType: 'movies', paths: detail.paths.map((p) => `${p}/`) }] };
    expect(await addLibraryStep(jf, detail)).toMatchObject({ after: { foundAfterTimeout: true } });
  });

  it('timeout and the library is not there: the step fails', async () => {
    const { ClientError } = await import('@brigarr/clients');
    const jf = { addLibrary: async () => { throw new ClientError('jellyfin', 'unreachable'); }, libraries: async () => [] };
    await expect(addLibraryStep(jf, detail)).rejects.toThrow('unreachable');
  });

  it('another error is not swallowed, and a library missing a path is not done', async () => {
    const { ClientError } = await import('@brigarr/clients');
    const refused = { addLibrary: async () => { throw new ClientError('jellyfin', 'HTTP 400'); }, libraries: async () => [{ name: 'Anime Movies', itemId: 'x', collectionType: 'movies', paths: detail.paths }] };
    await expect(addLibraryStep(refused, detail)).rejects.toThrow('HTTP 400');
    const half = { addLibrary: async () => { throw new ClientError('jellyfin', 'unreachable'); }, libraries: async () => [{ name: 'Anime Movies', itemId: 'x', collectionType: 'movies', paths: [detail.paths[0]!] }] };
    await expect(addLibraryStep(half, detail)).rejects.toThrow('unreachable');
  });
});
