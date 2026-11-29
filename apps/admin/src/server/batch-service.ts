import type { ArrWriter, JellyfinWriter, JfLibrary, JfWatchEntry, RootFolder } from '@brigarr/clients';
import type { Classification, LibraryItem, MoveBatch, MovePlan, MovePlanRow, MoveRequest, TargetSection } from '@brigarr/contracts';
import { ConflictError, SYSTEM, type Lock } from './apply-service';
import type { AdminSession } from './auth-types';
import { BadRequestError, NotFoundError } from './classification-service';
import type { Database } from './db';
import { NO_JELLYFIN_ID, backfillPlan, planMoves, type BackfillResult, type MoveState } from './move-plan';
import { WRITES_OFF, type WritesOn } from './writes';

type App = 'sonarr' | 'radarr';
type StepName = MoveBatch['steps'][number]['name'];

export type BatchArrPort = Pick<ArrWriter, 'backup' | 'edit' | 'waitForMoves' | 'titlePath'>;
export type BatchJellyfinPort = Pick<JellyfinWriter, 'users' | 'watchEntries' | 'findItems' | 'scan' | 'setUserData'>;

export interface BatchDeps {
  db: Database;
  lock: Lock;
  sonarr: BatchArrPort;
  radarr: BatchArrPort;
  /** The managed Jellyfin, or null when there is none. */
  jellyfin: BatchJellyfinPort | null;
  library: { refresh(): Promise<unknown> };
  classification: { pin(key: string, section: TargetSection, who: AdminSession): unknown };
  state: () => Promise<MoveState>;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
}

export type StartRequest = MoveRequest & { fingerprint: string; snapshotNote: string };

const APP_NAME = { sonarr: 'Sonarr', radarr: 'Radarr' } as const;
const WRITE_NAME = { sonarr: 'Sonarr', radarr: 'Radarr', jellyfin: 'Jellyfin' } as const;
const listOf = (xs: string[]): string => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const STEP_NAMES: readonly StepName[] = ['backup', 'save-watch', 'move', 'rescan', 'restore', 'verify'];
const STEP_LABEL: Record<StepName, string> = {
  backup: 'backup', 'save-watch': 'watch-history save', move: 'move', rescan: 'Jellyfin rescan', restore: 'watch-history restore', verify: 'watch-history check',
};
const NO_JELLYFIN = 'No managed Jellyfin, so no watch history to save.';
const BLOCKED_BY_LAST = "The last batch stopped. Look at it and click “I've checked it” first.";
const RESTARTED = 'Brigarr restarted during this batch. Check these titles in Sonarr/Radarr before going on.';
const KEEP_DAYS = 30;
const DAY_MS = 86_400_000;
/** Jellyfin resume points are in 100 ns ticks; one second apart still counts as the same. */
const TICKS_PER_SECOND = 10_000_000;

/** A step failed for a reason we can say in our own words. */
class StepError extends Error {}
/** Watch history didn't come back: the batch stops until someone has looked at it. */
class StopError extends StepError {}

interface Target {
  row: MovePlanRow;
  item: LibraryItem;
  app: App;
  /** Where the app put the title, read after the move (it may rename the folder); null until then. */
  newPath: string | null;
}
interface Restored { entry: JfWatchEntry; target: Target; itemId: string | null }
interface Ctx {
  batch: MoveBatch;
  targets: Target[];
  who: AdminSession;
  filter: { movieTmdbIds: Set<number>; showTvdbIds: Set<number> };
  restored: Restored[];
  /** Sections to pin after a manual move that changes them, by item key. */
  pins: Map<string, TargetSection>;
}

const names = (targets: Target[]) => targets.map((t) => t.row.title).join(', ');
const trimSlash = (p: string) => p.replace(/\/+$/, '');
const parentOf = (p: string) => trimSlash(p).replace(/\/[^/]*$/, '');
const underPath = (path: string | null, dir: string) => path !== null && (trimSlash(path) === trimSlash(dir) || path.startsWith(`${trimSlash(dir)}/`));

/** What the planner needs, read fresh from the library, the classifications and the apps' root folders. */
export function createMoveStateReader(deps: {
  library: { allItems(): { items: LibraryItem[] } };
  classification: { all(): Map<string, Classification> };
  sonarr: { rootFolders(): Promise<RootFolder[]> };
  radarr: { rootFolders(): Promise<RootFolder[]> };
  /** The managed Jellyfin (the same writer the batch service gets), or null when there is none. */
  jellyfin: { libraries(): Promise<JfLibrary[]> } | null;
  writesOn: WritesOn;
}): () => Promise<MoveState> {
  return async () => {
    const [sonarr, radarr, libraries] = await Promise.all([
      deps.sonarr.rootFolders(), deps.radarr.rootFolders(), deps.jellyfin ? deps.jellyfin.libraries() : Promise.resolve([]),
    ]);
    const free = new Map<string, number | null>();
    for (const r of [...sonarr, ...radarr]) {
      const drive = r.path.split('/')[1] ?? '';
      if (r.freeSpace !== null && !free.has(drive)) free.set(drive, r.freeSpace);
    }
    return {
      items: new Map(deps.library.allItems().items.map((i) => [i.key, i])), classifications: deps.classification.all(), roots: { sonarr, radarr }, free,
      managedJellyfin: deps.jellyfin !== null, jellyfinPaths: new Map(libraries.map((l) => [l.name, l.paths])), writesOn: deps.writesOn,
    };
  };
}

export function createBatchService(deps: BatchDeps) {
  const { db, lock, jellyfin, library, classification } = deps;
  const arr = { sonarr: deps.sonarr, radarr: deps.radarr };
  const now = deps.now ?? (() => new Date());
  let background: Promise<void> = Promise.resolve();

  const parse = (json: string): MoveBatch => JSON.parse(json) as MoveBatch;

  function save(batch: MoveBatch, finishedAt?: string): void {
    db.prepare('UPDATE move_batches SET status = ?, json = ?, finished_at = COALESCE(?, finished_at) WHERE id = ?')
      .run(batch.status, JSON.stringify(batch), finishedAt ?? null, batch.id);
  }

  function log(who: Pick<AdminSession, 'sub' | 'name'>, action: string, batch: Pick<MoveBatch, 'id'>, after: unknown): void {
    db.prepare('INSERT INTO change_log (at, who_sub, who_name, action, target, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(now().toISOString(), who.sub, who.name, action, `batch:${batch.id}`, null, JSON.stringify(after));
  }

  const targetFor = (targets: Target[], e: JfWatchEntry): Target | undefined =>
    targets.find((t) => (e.type === 'Movie' ? t.item.kind === 'movie' && t.item.tmdbId === e.tmdbId : t.item.kind === 'show' && t.item.tvdbId === e.tvdbSeriesId));

  const STEPS: Record<StepName, (c: Ctx) => Promise<string | null>> = {
    async backup({ batch, targets }) {
      // Backstop for the planner: a title Jellyfin can't match would move with no watch history saved.
      const unmatched = jellyfin ? targets.filter((t) => (t.item.kind === 'movie' ? t.item.tmdbId : t.item.tvdbId) === null) : [];
      if (unmatched.length) throw new StepError(`${NO_JELLYFIN_ID} Nothing was moved: ${names(unmatched)}.`);
      for (const app of ['sonarr', 'radarr'] as const) {
        if (!targets.some((t) => t.app === app)) continue;
        try {
          batch.backups.push({ app, name: (await arr[app].backup()).name });
          save(batch);
        } catch {
          throw new StepError(`${APP_NAME[app]} backup failed, nothing was moved.`);
        }
      }
      return null;
    },

    async 'save-watch'({ batch, filter }) {
      if (!jellyfin) return NO_JELLYFIN;
      const users = await jellyfin.users();
      const insert = db.prepare('INSERT INTO watch_saves (batch_id, user_id, stable_id, season, episode, json) VALUES (?, ?, ?, ?, ?, ?)');
      let saved = 0;
      for (const user of users) {
        const entries = await jellyfin.watchEntries(user.id, filter);
        db.transaction(() => {
          for (const e of entries) {
            insert.run(batch.id, user.id, e.type === 'Movie' ? `movie:${e.tmdbId}` : `show:${e.tvdbSeriesId}`, e.season, e.episode, JSON.stringify(e));
          }
        })();
        saved += entries.length;
      }
      batch.watch = { saved, restored: 0, users: users.length, missing: [] };
      return `Saved ${saved} watch entries for ${users.length} users.`;
    },

    async move({ targets, who, pins }) {
      const groups = new Map<string, Target[]>();
      for (const t of targets) {
        const key = `${t.app}|${t.row.toRoot}`;
        groups.set(key, [...(groups.get(key) ?? []), t]);
      }

      /** Only titles whose files are in place get their new section pinned; returns the ones that couldn't be. */
      const pinMoved = (moved: Target[]): Target[] => {
        const unpinned: Target[] = [];
        for (const t of moved) {
          const section = pins.get(t.row.key);
          if (!section) continue;
          try {
            classification.pin(t.row.key, section, who);
          } catch {
            unpinned.push(t);
          }
        }
        return unpinned;
      };
      const unpinnedText = (list: Target[]) => (list.length ? ` These couldn't be pinned to their section: ${names(list)}.` : '');
      /** After a failure: keep what did move pinned and the library current, without hiding the move failure. */
      const failAfter = async (moved: Target[], message: string): Promise<never> => {
        const unpinned = pinMoved(moved);
        try { await library.refresh(); } catch { /* best effort; the move failure is what matters */ }
        throw new StepError(`${message}${unpinnedText(unpinned)}`);
      };

      const moved: Target[] = [];
      for (const group of groups.values()) {
        const app = group[0]!.app;
        const since = now();
        try {
          await arr[app].edit({ ids: group.map((t) => t.item.sourceId), rootFolderPath: group[0]!.row.toRoot!, moveFiles: true });
          await arr[app].waitForMoves(since);
        } catch {
          // Which backup to restore is on the batch itself.
          return failAfter(moved, `${APP_NAME[app]} didn't finish the move. Moved: ${names(moved) || 'none'}. May be half-moved: ${names(group)}.`);
        }
        moved.push(...group);
      }

      // The app may rename the folder from its naming format, so any folder straight under the new root counts.
      const stuck: Target[] = [];
      for (const t of targets) {
        const path = trimSlash(await arr[t.app].titlePath(t.item.sourceId));
        if (parentOf(path) === trimSlash(t.row.toRoot!)) t.newPath = path;
        else stuck.push(t);
      }
      if (stuck.length) return failAfter(targets.filter((t) => t.newPath !== null), `These titles didn't move: ${names(stuck)}.`);

      const unpinned = pinMoved(targets);
      if (unpinned.length) throw new StepError(`The titles moved, but these couldn't be pinned to their section: ${names(unpinned)}.`);
      try {
        await library.refresh();
      } catch {
        throw new StepError("The titles moved, but Brigarr couldn't refresh its library.");
      }
      return null;
    },

    async rescan() {
      if (!jellyfin) return 'No managed Jellyfin to rescan.';
      await jellyfin.scan();
      return null;
    },

    async restore(ctx) {
      if (!jellyfin) return NO_JELLYFIN;
      const { batch, targets, filter } = ctx;
      const saved = (db.prepare('SELECT json FROM watch_saves WHERE batch_id = ? ORDER BY rowid').all(batch.id) as Array<{ json: string }>)
        .map((r) => JSON.parse(r.json) as JfWatchEntry);
      const users = new Set((await jellyfin.users()).map((u) => u.id));
      const items = await jellyfin.findItems(filter);
      let restored = 0;
      for (const entry of saved) {
        const target = targetFor(targets, entry)!;
        // The old item can linger until Jellyfin drops it: only one under the new path counts.
        const match = users.has(entry.userId)
          ? items.find((i) => i.type === entry.type && underPath(i.path, target.newPath ?? target.row.toPath!) &&
            (entry.type === 'Movie' ? i.tmdbId === entry.tmdbId : i.tvdbSeriesId === entry.tvdbSeriesId && i.season === entry.season && i.episode === entry.episode))
          : undefined;
        ctx.restored.push({ entry, target, itemId: match?.itemId ?? null });
        if (!match) continue;
        await jellyfin.setUserData(entry.userId, match.itemId, {
          played: entry.played, playCount: entry.playCount, positionTicks: entry.positionTicks, favorite: entry.favorite, lastPlayed: entry.lastPlayed,
        });
        restored++;
      }
      batch.watch = { ...batch.watch!, restored, missing: missingTitles(ctx.restored.filter((r) => r.itemId === null)) };
      return `Restored ${restored} of ${saved.length} entries.`;
    },

    async verify({ batch, filter, restored }) {
      if (!jellyfin) return NO_JELLYFIN;
      const present = new Set((await jellyfin.users()).map((u) => u.id));
      const current = new Map<string, JfWatchEntry>();
      for (const userId of new Set(restored.map((r) => r.entry.userId))) {
        if (!present.has(userId)) continue;
        for (const e of await jellyfin.watchEntries(userId, filter)) current.set(`${userId}|${e.itemId}`, e);
      }
      const bad: Restored[] = [];
      for (const r of restored) {
        const e = r.itemId === null ? undefined : current.get(`${r.entry.userId}|${r.itemId}`);
        const same = e !== undefined && e.played === r.entry.played && e.playCount === r.entry.playCount && e.favorite === r.entry.favorite &&
          Math.abs(e.positionTicks - r.entry.positionTicks) <= TICKS_PER_SECOND;
        if (!same) bad.push(r);
      }
      const w = batch.watch!;
      batch.watch = { ...w, restored: restored.length - bad.length, missing: missingTitles(bad) };
      if (bad.length === 0) return null;
      throw new StopError(
        `Watch history didn't match after this batch: ${batch.watch.restored} of ${w.saved} entries restored for ${w.users} ${w.users === 1 ? 'user' : 'users'}. ` +
        `Missing: ${batch.watch.missing.join(', ')}. The backfill is paused until you check it.`,
      );
    },
  };

  function missingTitles(list: Restored[]): string[] {
    return [...new Set(list.map((r) => r.target.row.title))];
  }

  /** Runs one step, saving and logging it. Returns false when the batch must stop. */
  async function runStep(ctx: Ctx, name: StepName): Promise<boolean> {
    const step = ctx.batch.steps.find((s) => s.name === name)!;
    step.status = 'running';
    step.at = now().toISOString();
    save(ctx.batch);
    try {
      step.message = await STEPS[name](ctx);
      step.status = 'ok';
    } catch (e) {
      step.status = 'failed';
      // Our own sentence only; upstream text never gets this far.
      step.message = e instanceof StepError ? e.message : `The ${STEP_LABEL[name]} step failed.`;
      ctx.batch.status = e instanceof StopError ? 'stopped' : 'failed';
    }
    step.at = now().toISOString();
    log(ctx.who, `batch:${name}`, ctx.batch, { status: step.status, message: step.message });
    save(ctx.batch);
    return step.status === 'ok';
  }

  async function execute(ctx: Ctx): Promise<void> {
    for (const name of STEP_NAMES) {
      if (!(await runStep(ctx, name))) return;
    }
    ctx.batch.status = 'done';
  }

  /** Saved watch data goes 30 days after a batch finished fine, or 30 days after someone checked a failed or stopped one. */
  function purgeWatchSaves(): number {
    const cutoff = new Date(now().getTime() - KEEP_DAYS * DAY_MS).toISOString();
    return db.prepare(
      "DELETE FROM watch_saves WHERE batch_id IN (SELECT id FROM move_batches WHERE (status = 'done' AND finished_at < ?) OR (status IN ('failed', 'stopped') AND acknowledged_at < ?))",
    ).run(cutoff, cutoff).changes;
  }

  async function start(req: StartRequest, mode: 'manual' | 'backfill', who: AdminSession): Promise<MoveBatch> {
    const unchecked = (db.prepare("SELECT json FROM move_batches WHERE status IN ('failed', 'stopped')").all() as Array<{ json: string }>)
      .some((r) => parse(r.json).acknowledgedBy === null);
    if (unchecked) throw new ConflictError(BLOCKED_BY_LAST);
    const release = lock.tryAcquire({ kind: 'move', planKind: null, label: 'Moving titles' });
    if (!release) throw new ConflictError('Another change is still running.', lock.holder());

    let batch: MoveBatch;
    let ctx: Ctx;
    let snapshot: MoveBatch;
    try {
      const st = await deps.state();
      const plan = planMoves(req, st);
      if (plan.fingerprint !== req.fingerprint) throw new ConflictError('Things changed since the preview. Preview again.');
      // R11 (phase 8b): every write the batch needs must be on before anything starts — never a half batch.
      const wanted = plan.rows.filter((r) => !r.blocked || r.blocked === WRITES_OFF);
      const needs = (['sonarr', 'radarr'] as const).filter((a) => wanted.some((r) => st.items.get(r.key)?.source === a));
      const off = [...needs, ...(st.managedJellyfin && wanted.length ? (['jellyfin'] as const) : [])].filter((a) => st.writesOn[a] !== true);
      if (off.length) throw new BadRequestError(`This batch needs ${listOf(off.map((a) => WRITE_NAME[a]))} writes, which are off right now. Nothing was moved.`);
      const rows = plan.rows.filter((r) => !r.blocked);
      if (rows.length === 0) {
        throw new BadRequestError(plan.rows.some((r) => r.blocked === WRITES_OFF) ? WRITES_OFF : 'Nothing in this preview can move.');
      }
      const targets: Target[] = rows.map((row) => {
        const item = st.items.get(row.key)!;
        return { row, item, app: item.source, newPath: null };
      });
      const pins = new Map<string, TargetSection>();
      if (mode === 'manual' && req.section !== undefined) {
        for (const t of targets) if (req.section !== st.classifications.get(t.row.key)?.section) pins.set(t.row.key, req.section);
      }
      const createdAt = now().toISOString();
      const nextId = (db.prepare('SELECT COALESCE(MAX(id), 0) + 1 AS id FROM move_batches').get() as { id: number }).id;
      batch = {
        id: nextId, createdAt, who: who.name, mode, keys: rows.map((r) => r.key), titles: rows.map((r) => r.title),
        status: 'running', steps: STEP_NAMES.map((name) => ({ name, status: 'pending', message: null, at: null })),
        backups: [], snapshotNote: req.snapshotNote, watch: null, acknowledgedBy: null,
      };
      // One INSERT with the whole batch: no half-written row for startup to trip over.
      db.prepare('INSERT INTO move_batches (id, created_at, status, json) VALUES (?, ?, ?, ?)').run(batch.id, createdAt, 'running', JSON.stringify(batch));
      lock.setId(batch.id, batch.titles.length === 1 ? `Moving ${batch.titles[0]}` : `Moving ${batch.titles.length} titles`);
      snapshot = structuredClone(batch);
      ctx = {
        batch, targets, who, pins, restored: [],
        filter: {
          movieTmdbIds: new Set(targets.filter((t) => t.item.kind === 'movie' && t.item.tmdbId !== null).map((t) => t.item.tmdbId!)),
          showTvdbIds: new Set(targets.filter((t) => t.item.kind === 'show' && t.item.tvdbId !== null).map((t) => t.item.tvdbId!)),
        },
      };
    } catch (e) {
      release();
      throw e;
    }

    const finish = () => {
      try {
        if (batch.status === 'running') batch.status = 'failed';
        save(batch, now().toISOString());
        purgeWatchSaves();
      } finally {
        release();
      }
    };
    background = execute(ctx)
      .catch(() => {
        batch.status = 'failed';
        const open = batch.steps.find((s) => s.status === 'running');
        if (open) { open.status = 'failed'; open.message = 'The batch stopped unexpectedly.'; }
      })
      .finally(finish)
      // Fixed text only: the error could carry upstream or secret text.
      .catch(() => { console.error('batch: could not save the final state of batch', batch.id); });
    return snapshot;
  }

  function acknowledge(id: number, who: AdminSession): MoveBatch {
    const found = get(id);
    if (!found) throw new NotFoundError();
    if (found.status !== 'failed' && found.status !== 'stopped') throw new BadRequestError('Only a stopped or failed batch needs checking.');
    if (found.acknowledgedBy !== null) return found;
    found.acknowledgedBy = who.name;
    save(found);
    db.prepare('UPDATE move_batches SET acknowledged_at = ? WHERE id = ?').run(now().toISOString(), found.id);
    log(who, 'batch:ack', found, { acknowledgedBy: who.name, status: found.status });
    return found;
  }

  function get(id: number): MoveBatch | null {
    const row = db.prepare('SELECT json FROM move_batches WHERE id = ?').get(id) as { json: string } | undefined;
    return row ? parse(row.json) : null;
  }

  function recoverOnStartup(): void {
    const bad = db.prepare("SELECT id, created_at, json FROM move_batches WHERE status = 'running'").all() as Array<{ id: number; created_at: string; json: string }>;
    for (const r of bad) {
      let batch: MoveBatch;
      try {
        batch = parse(r.json);
        if (!Array.isArray(batch.steps)) throw new Error('malformed');
      } catch {
        // Rewritten as a valid failed batch, so the list and detail views can always read it.
        console.error('batch: could not read batch', r.id, 'after a restart; marked it failed');
        batch = {
          id: r.id, createdAt: r.created_at, who: '', mode: 'backfill', keys: [], titles: [], status: 'running',
          steps: STEP_NAMES.map((name) => ({ name, status: 'pending', message: null, at: null })),
          backups: [], snapshotNote: '', watch: null, acknowledgedBy: null,
        };
      }
      const step = batch.steps.find((s) => s.status === 'running') ?? batch.steps.find((s) => s.status === 'pending');
      if (step) { step.status = 'failed'; step.message = RESTARTED; }
      batch.status = 'failed';
      save(batch, now().toISOString());
      log(SYSTEM, 'batch:recover', batch, { status: 'failed', message: RESTARTED });
    }
  }

  return {
    start,
    acknowledge,
    batch: get,
    batches: (limit: number): MoveBatch[] =>
      (db.prepare('SELECT json FROM move_batches ORDER BY id DESC LIMIT ?').all(limit) as Array<{ json: string }>).map((r) => parse(r.json)),
    recoverOnStartup,
    purgeWatchSaves,
    preview: async (req: MoveRequest): Promise<MovePlan> => planMoves(req, await deps.state()),
    backfill: async (): Promise<BackfillResult> => backfillPlan(await deps.state()),
    /** Resolves when the batch started last has finished (tests and shutdown). */
    whenIdle: () => background,
  };
}

export type BatchService = ReturnType<typeof createBatchService>;
