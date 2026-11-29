import {
  type LockHolder,
  BRIGARR_FORMATS, BRIGARR_PROFILE_NAME, isBrigarrTag,
  type ApplyBody, type ApplyRun, type BrigarrFormat, type Change, type ChangePlan, type PlanKind,
} from '@brigarr/contracts';
import { ClientError, type ArrWriter, type JellyfinWriter, type SeerrWriter } from '@brigarr/clients';
import type { AdminSession } from './auth-types';
import { BadRequestError } from './classification-service';
import type { Database } from './db';
import { fingerprint } from './fingerprint';
import { planFolders, type FoldersView } from './folders-plan';
import { buildProfile, planQuality, toFormat } from './quality-plan';
import type { StateService } from './state-service';
import { planTags } from './tags-plan';

type App = 'sonarr' | 'radarr';

/** Our own message, safe to show in the browser; the route handler answers 409. */
export class ConflictError extends Error {
  constructor(message: string, readonly running: LockHolder | null = null) {
    super(message);
    this.name = 'ConflictError';
  }
}

/** One change at a time across folders, quality, tags and moves; remembers what holds it. */
export function createLock() {
  let current: LockHolder | null = null;
  let owner: object | null = null;
  return {
    tryAcquire(holder: Omit<LockHolder, 'id'>): (() => void) | null {
      if (owner) return null;
      const mine = {};
      owner = mine;
      current = { ...holder, id: null };
      return () => { if (owner === mine) { owner = null; current = null; } };
    },
    /** Fills in the run/batch id once its row exists; a move also sets its label once it knows the titles. */
    setId(id: number, label?: string): void {
      if (current) current = { ...current, id, ...(label !== undefined ? { label } : {}) };
    },
    holder(): LockHolder | null {
      return current;
    },
  };
}
export type Lock = ReturnType<typeof createLock>;

const APPLY_LABEL: Record<PlanKind, string> = {
  folders: 'Applying folder changes',
  quality: 'Applying quality changes',
  tags: 'Applying tags',
  indexers: 'Changing indexers',
  providers: 'Changing Usenet providers',
};
export { APPLY_LABEL };

/** The plans this service makes and runs; indexers and providers belong to the settings service (phase 8c). */
export const APPLY_KINDS = ['folders', 'quality', 'tags'] as const;
export type ApplyKind = (typeof APPLY_KINDS)[number];
/** Settings changes run in the settings service, never here. */
const SETTINGS_ACTIONS = ['indexer-add', 'indexer-update', 'indexer-remove', 'indexer-enable', 'server-save', 'server-remove'] as const;
type ApplyAction = Exclude<Change['action'], (typeof SETTINGS_ACTIONS)[number]>;
const isApplyAction = (a: Change['action']): a is ApplyAction => !(SETTINGS_ACTIONS as readonly string[]).includes(a);

export type ArrWritePort = Pick<ArrWriter,
  'rootFolders' | 'addRootFolder' | 'removeRootFolder' | 'tags' | 'createTag' | 'edit' | 'titlePaths' | 'titleProfiles' | 'backup'
  | 'qualityProfiles' | 'qualityProfileSchema' | 'customFormats' | 'customFormatSchema' | 'saveCustomFormat' | 'saveQualityProfile'>;
export type JellyfinWritePort = Pick<JellyfinWriter, 'addLibrary' | 'addLibraryPath' | 'removeLibrary' | 'setTags' | 'libraries' | 'scan'>;
export type SeerrWritePort = Pick<SeerrWriter, 'servers' | 'setFolders'>;

export interface QualityOptions { assignProfile: boolean }
export interface QualityAppView { matches: boolean; differences: string[]; usage: Array<{ profile: string; titles: number }> }
export type FoldersPreview = Omit<FoldersView, 'plan'> & { plan: ChangePlan };
export interface QualityPreview { apps: Record<App, QualityAppView>; plan: ChangePlan }

export interface ApplyDeps {
  db: Database;
  state: StateService;
  writers: { sonarr: ArrWritePort; radarr: ArrWritePort; jellyfin: JellyfinWritePort | null; seerr?: SeerrWritePort | null };
  lock: Lock;
  now?: () => Date;
}

const EDIT_CHUNK = 500;
const JELLYFIN_PARALLEL = 4;
const APP_NAME = { sonarr: 'Sonarr', radarr: 'Radarr', jellyfin: 'Jellyfin', seerr: 'Seerr', prowlarr: 'Prowlarr', sabnzbd: 'SABnzbd' } as const;
const RESTARTED = 'Brigarr restarted during this run. Check Sonarr, Radarr and Jellyfin before going on.';
/** Who change_log names for what Brigarr does on its own (startup recovery). */
export const SYSTEM = { sub: 'brigarr', name: 'Brigarr' } as const;

/** A step failed for a reason we can say in plain words. */
class StepError extends Error {}

interface StepResult { before?: unknown; after?: unknown }
interface Ctx { change: Change; arr: ArrWritePort; jellyfin: JellyfinWritePort | null; seerr: SeerrWritePort | null; state: StateService }

const chunks = <T>(list: T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
};

const str = (v: unknown): string => String(v);

/**
 * Every custom format the app has now, by name. The apps refuse a profile that doesn't list them all,
 * so formats made by hand go in too (buildProfile scores them 0), just as the preview showed.
 */
async function formatIds(arr: ArrWritePort, app: App): Promise<Map<string, number>> {
  const have = new Map((await arr.customFormats()).flatMap((f) => (f.id === undefined ? [] : [[f.name, f.id] as const])));
  const ids = new Map(have);
  for (const def of BRIGARR_FORMATS) {
    const id = have.get(def.name);
    // Never send a placeholder: a format that is still missing here stops the run.
    if (id === undefined || id === 0) throw new StepError(`The custom format ${def.name} is missing in ${APP_NAME[app]}.`);
    ids.set(def.name, id);
  }
  return ids;
}

interface AddLibraryDetail { name: string; collectionType: 'movies' | 'tvshows'; paths: string[] }

/**
 * 8b live run: Jellyfin can take longer than the wait to add a library and still do it. On a timeout (unreachable),
 * read the libraries again: the library there with every path = done; otherwise the original error stands.
 */
export async function addLibraryStep(jf: Pick<JellyfinWriter, 'addLibrary' | 'libraries'>, d: AddLibraryDetail): Promise<StepResult> {
  try {
    await jf.addLibrary(d.name, d.collectionType, d.paths);
    return { after: { name: d.name, paths: d.paths } };
  } catch (e) {
    if (!(e instanceof ClientError) || !e.message.endsWith(': unreachable')) throw e;
    const lib = (await jf.libraries().catch(() => [])).find((l) => l.name === d.name);
    // Polish #9: Jellyfin may store a path with a trailing slash (Linux paths stay case-sensitive).
    const norm = (p: string) => p.replace(/\/+$/, '');
    if (lib && d.paths.every((p) => lib.paths.map(norm).includes(norm(p)))) return { after: { name: d.name, paths: d.paths, foundAfterTimeout: true } };
    throw e;
  }
}

const EXECUTORS: Record<ApplyAction, (c: Ctx) => Promise<StepResult>> = {
  async 'add-root'({ change, arr }) {
    const root = await arr.addRootFolder(str(change.detail.path));
    return { after: { id: root.id, path: root.path } };
  },
  async 'remove-root'({ change, arr }) {
    const path = str(change.detail.path);
    const root = (await arr.rootFolders()).find((r) => r.path === path);
    if (!root) return { before: { path }, after: { alreadyGone: true } };
    const prefix = `${path.replace(/\/+$/, '')}/`;
    for (const p of (await arr.titlePaths()).values()) {
      if (p.startsWith(prefix)) {
        const [, drive = '', , name = ''] = path.split('/');
        throw new StepError(`The old ${name} root on ${drive} still has titles.`);
      }
    }
    await arr.removeRootFolder(root.id);
    return { before: { id: root.id, path }, after: { removed: true } };
  },
  async 'add-library'({ change, jellyfin }) {
    return addLibraryStep(need(jellyfin), change.detail as unknown as AddLibraryDetail);
  },
  async 'add-library-path'({ change, jellyfin }) {
    await need(jellyfin).addLibraryPath(str(change.detail.name), str(change.detail.path));
    return { after: { name: change.detail.name, path: change.detail.path } };
  },
  async 'remove-library'({ change, jellyfin }) {
    await need(jellyfin).removeLibrary(str(change.detail.name), str(change.detail.itemId));
    return { before: { name: change.detail.name }, after: { removed: true } };
  },
  // Audit F2: libraries are added without a scan (one scan for all of them, here), or Jellyfin never sees the folders.
  async 'scan-libraries'({ jellyfin }) {
    await need(jellyfin).scan();
    return { after: { scanned: true } };
  },
  async 'seerr-folders'({ change, seerr }) {
    if (!seerr) throw new StepError('There is no Seerr to change.');
    const d = change.detail as { app: App; serverId: number; field: 'activeDirectory' | 'activeAnimeDirectory'; from: string | null; to: string };
    const server = (await seerr.servers(d.app)).find((x) => x.id === d.serverId);
    const label = `${APP_NAME[d.app]}${d.field === 'activeAnimeDirectory' ? ' anime' : ''} folder`;
    const now = server ? (d.field === 'activeDirectory' ? server.activeDirectory : server.activeAnimeDirectory ?? null) : undefined;
    // Only the field the preview showed, and only when it is still what the preview read.
    if (!server || now !== d.from) throw new StepError(`Seerr's ${label} changed since the preview. Preview again.`);
    await seerr.setFolders(d.app, d.serverId, d.field === 'activeDirectory'
      ? { activeDirectory: d.to }
      : { activeDirectory: server.activeDirectory, activeAnimeDirectory: d.to });
    return { before: { [d.field]: d.from }, after: { [d.field]: d.to } };
  },
  ...formatExecutors(),
  async 'create-profile'(c) { return saveProfile(c); },
  async 'update-profile'(c) { return saveProfile(c); },
  async 'assign-profile'({ change, arr }) {
    const profile = (await arr.qualityProfiles()).find((p) => p.name === BRIGARR_PROFILE_NAME);
    if (profile?.id === undefined) throw new StepError(`The quality profile ${BRIGARR_PROFILE_NAME} is missing.`);
    // Only the titles that were previewed; ones added since are left alone.
    const previewed = new Set(change.detail.ids as number[]);
    const now = await arr.titleProfiles();
    const ids = [...previewed].filter((id) => now.has(id) && now.get(id) !== profile.id).sort((a, b) => a - b);
    for (const part of chunks(ids, EDIT_CHUNK)) await arr.edit({ ids: part, qualityProfileId: profile.id });
    return { before: change.detail.from, after: { profileId: profile.id, titles: ids.length } };
  },
  async 'create-tag'({ change, arr }) {
    const label = str(change.detail.label);
    const existing = (await arr.tags()).find((t) => t.label === label);
    const tag = existing ?? (await arr.createTag(label));
    return { after: { id: tag.id, label, existed: existing !== undefined } };
  },
  async 'set-tags'({ change, arr }) {
    const d = change.detail as { label: string; applyTags: 'add' | 'remove'; ids: number[] };
    const tag = (await arr.tags()).find((t) => t.label === d.label);
    if (!tag) throw new StepError(`The tag ${d.label} doesn't exist yet.`);
    for (const part of chunks(d.ids, EDIT_CHUNK)) await arr.edit({ ids: part, tags: [tag.id], applyTags: d.applyTags });
    return { after: { tagId: tag.id, applyTags: d.applyTags, titles: d.ids.length } };
  },
  async 'jellyfin-tags'({ jellyfin, state }) {
    const jf = need(jellyfin);
    const found = await state.jellyfinTargets();
    const targets = found?.targets ?? [];
    let written = 0;
    let next = 0;
    const worker = async () => {
      while (next < targets.length) {
        const t = targets[next++]!;
        if (await jf.setTags(t.itemId, (l) => !isBrigarrTag(l), t.tags)) written++;
      }
    };
    await Promise.all(Array.from({ length: JELLYFIN_PARALLEL }, worker));
    return { after: { checked: targets.length, written } };
  },
};

function need<T>(w: T | null): T {
  if (!w) throw new StepError('There is no managed Jellyfin to change.');
  return w;
}

function formatExecutors() {
  const save = async ({ change, arr }: Ctx): Promise<StepResult> => {
    const d = change.detail as { name: string; score: number; specs: BrigarrFormat['specs']; id?: number };
    const body = toFormat(change.target as App, { name: d.name, score: d.score, specs: d.specs }, await arr.customFormatSchema());
    if (d.id !== undefined) body.id = d.id;
    const saved = await arr.saveCustomFormat(body);
    return { before: d.id === undefined ? null : { id: d.id }, after: { id: saved.id, name: d.name } };
  };
  return { 'create-format': save, 'update-format': save };
}

async function saveProfile({ change, arr }: Ctx): Promise<StepResult> {
  const app = change.target as App;
  // Format ids are read now, after earlier steps created the formats.
  const profile = buildProfile(app, await arr.qualityProfileSchema(), await formatIds(arr, app));
  const id = change.detail.id as number | undefined;
  if (id !== undefined) profile.id = id;
  const saved = await arr.saveQualityProfile(profile);
  return { before: id === undefined ? null : { id }, after: { id: saved.id, name: profile.name } };
}

function failureMessage(e: unknown, change: Change): string {
  const name = APP_NAME[change.target];
  if (e instanceof ClientError) return e.status ? `${name} refused: HTTP ${e.status}` : `${name} failed: ${e.message.replace(/^\w+: /, '')}`;
  if (e instanceof StepError || e instanceof BadRequestError) return e.message;
  return `${name} change failed.`;
}

export function createApplyService(deps: ApplyDeps) {
  const { db, state, writers, lock } = deps;
  const now = deps.now ?? (() => new Date());
  let background: Promise<void> = Promise.resolve();

  const normalize = (kind: ApplyKind, opts: Partial<QualityOptions>) => (kind === 'quality' ? { assignProfile: opts.assignProfile === true } : {});

  async function foldersPreview(): Promise<FoldersPreview> {
    const view = planFolders(await state.folders());
    return { ...view, plan: { ...view.plan, fingerprint: fingerprint({ kind: 'folders', opts: {}, changes: view.plan.changes, manualSteps: view.plan.manualSteps }) } };
  }

  async function qualityPreview(opts: QualityOptions): Promise<QualityPreview> {
    const apps = {} as Record<App, QualityAppView>;
    const changes: Change[] = [];
    for (const app of ['sonarr', 'radarr'] as const) {
      const r = planQuality(app, await state.quality(app), opts);
      changes.push(...r.changes);
      apps[app] = { matches: r.differences.length === 0, differences: r.differences, usage: r.usage };
    }
    const fp = fingerprint({ kind: 'quality', opts: normalize('quality', opts), changes, manualSteps: [] });
    return { apps, plan: { kind: 'quality', changes, manualSteps: [], notes: [], fingerprint: fp } };
  }

  async function preview(kind: ApplyKind, opts: Partial<QualityOptions> = {}): Promise<ChangePlan> {
    if (kind === 'folders') return (await foldersPreview()).plan;
    if (kind === 'quality') return (await qualityPreview({ assignProfile: opts.assignProfile === true })).plan;
    const { changes, notes } = planTags(await state.tags());
    return { kind, changes, manualSteps: [], notes, fingerprint: fingerprint({ kind, opts: {}, changes, manualSteps: [] }) };
  }

  function save(run: ApplyRun): void {
    db.prepare('UPDATE apply_runs SET json = ? WHERE id = ?').run(JSON.stringify(run), run.id);
  }

  function logStep(who: AdminSession, change: Change, result: StepResult | { after: unknown }): void {
    const r = result as StepResult;
    db.prepare('INSERT INTO change_log (at, who_sub, who_name, action, target, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(now().toISOString(), who.sub, who.name, `apply:${change.action}`, change.id,
        r.before === undefined ? null : JSON.stringify(r.before), r.after === undefined ? null : JSON.stringify(r.after));
  }

  async function execute(run: ApplyRun, changes: Change[], who: AdminSession): Promise<void> {
    const runnable = changes.filter((c) => !c.blockedBy);
    run.skipped = changes.filter((c) => c.blockedBy).map((c) => c.id);
    save(run);
    for (const app of ['sonarr', 'radarr'] as const) {
      if (!runnable.some((c) => c.target === app)) continue;
      try {
        run.backups.push({ app, name: (await writers[app].backup()).name });
        save(run);
      } catch {
        run.failed = { id: `backup:${app}`, message: `${APP_NAME[app]} backup failed, nothing was changed.` };
        return;
      }
    }
    for (const change of runnable) {
      const arr = change.target === 'sonarr' || change.target === 'radarr' ? writers[change.target] : writers.sonarr;
      try {
        if (!isApplyAction(change.action)) throw new StepError('This change belongs to Settings.');
        const result = await EXECUTORS[change.action]({ change, arr, jellyfin: writers.jellyfin, seerr: writers.seerr ?? null, state });
        logStep(who, change, result);
        run.done.push(change.id);
        save(run);
      } catch (e) {
        const message = failureMessage(e, change);
        logStep(who, change, { after: { failed: message } });
        run.failed = { id: change.id, message };
        return;
      }
    }
  }

  async function apply(kind: ApplyKind, body: ApplyBody, who: AdminSession): Promise<ApplyRun> {
    const release = lock.tryAcquire({ kind: 'apply', planKind: kind, label: APPLY_LABEL[kind] });
    if (!release) throw new ConflictError('Another change is still running.', lock.holder());
    let current: ChangePlan;
    try {
      current = await preview(kind, body.options);
      if (current.fingerprint !== body.fingerprint) throw new ConflictError('Things changed since the preview. Preview again.');
    } catch (e) {
      release();
      throw e;
    }
    let run: ApplyRun;
    let snapshot: ApplyRun;
    try {
      const startedAt = now().toISOString();
      const row = db.prepare('INSERT INTO apply_runs (kind, started_at, json) VALUES (?, ?, ?)').run(kind, startedAt, '{}');
      run = {
        id: Number(row.lastInsertRowid), kind, startedAt, finishedAt: null, who: who.name,
        status: 'running', backups: [], done: [], skipped: [], failed: null,
        total: current.changes.filter((c) => !c.blockedBy).length,
      };
      lock.setId(run.id);
      save(run);
      snapshot = structuredClone(run);
    } catch (e) {
      release();
      throw e;
    }
    const finish = () => {
      try {
        run.status = run.failed ? 'failed' : 'done';
        run.finishedAt = now().toISOString();
        save(run);
      } finally {
        release();
      }
    };
    background = execute(run, current.changes, who)
      .catch(() => { run.failed = { id: 'run', message: 'The run stopped unexpectedly.' }; })
      .finally(finish)
      // A failed final save is ours to report; it must never become an unhandled rejection.
      .catch(() => { console.error('apply: could not save the final state of run', run.id); });
    return snapshot;
  }

  const parse = (json: string): ApplyRun => JSON.parse(json) as ApplyRun;

  /** A run that was going when Brigarr stopped can't be trusted: it becomes a failed run someone must look at. */
  function recoverOnStartup(): void {
    const rows = db.prepare('SELECT id, kind, started_at, json FROM apply_runs').all() as Array<{ id: number; kind: PlanKind; started_at: string; json: string }>;
    for (const r of rows) {
      let run: ApplyRun | null = null;
      try {
        const parsed = JSON.parse(r.json) as ApplyRun;
        if (parsed.status !== 'running' && Array.isArray(parsed.done)) continue;
        if (Array.isArray(parsed.done) && Array.isArray(parsed.backups) && Array.isArray(parsed.skipped)) run = parsed;
      } catch {
        // half-written: rebuilt below
      }
      run ??= {
        id: r.id, kind: r.kind, startedAt: r.started_at, finishedAt: null, who: '', status: 'running', backups: [], done: [], skipped: [], failed: null,
      };
      run.status = 'failed';
      run.finishedAt = now().toISOString();
      run.failed = { id: 'run', message: RESTARTED };
      save(run);
      db.prepare('INSERT INTO change_log (at, who_sub, who_name, action, target, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(now().toISOString(), SYSTEM.sub, SYSTEM.name, 'apply:recover', `run:${run.id}`, null, JSON.stringify({ status: 'failed', message: RESTARTED }));
    }
  }

  return {
    recoverOnStartup,
    preview,
    foldersPreview,
    qualityPreview,
    apply,
    /** Resolves when the run started last has finished (tests and shutdown). */
    whenIdle: () => background,
    run(id: number): ApplyRun | null {
      const row = db.prepare('SELECT json FROM apply_runs WHERE id = ?').get(id) as { json: string } | undefined;
      return row ? parse(row.json) : null;
    },
    runs(limit: number): ApplyRun[] {
      return (db.prepare('SELECT json FROM apply_runs ORDER BY id DESC LIMIT ?').all(limit) as Array<{ json: string }>).map((r) => parse(r.json));
    },
  };
}

export type ApplyService = ReturnType<typeof createApplyService>;
