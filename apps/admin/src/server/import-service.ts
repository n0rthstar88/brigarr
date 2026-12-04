import { lstat } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { toRadarrItem, toSonarrItem, type ArrWriter, type EpisodeInfo, type LookupResult, type QueueItem, type SabClient } from '@brigarr/clients';
import {
  BRIGARR_PROFILE_NAME, MAX_NZB_BYTES, NZO_ID, SECTION_APP, TARGET_NAMES, classify, rootPath, stableId,
  type FileCheck, type HeldFile, type HeldJob, type ImportAllResult, type ImportTarget, type LibraryItem, type SearchHit, type StuckItem, type TargetSection,
} from '@brigarr/contracts';
import { ConflictError, type Lock } from './apply-service';
import type { AdminSession } from './auth-types';
import { guessEpisodes, isHarmlessName, isVideoName, jobVerdict } from './check-rules';
import { BadRequestError, NotFoundError, type ClassificationService } from './classification-service';
import type { Database } from './db';
import { createDownloadsDb } from './downloads-db';
import type { FactsService } from './facts-service';
import { loadLayout } from './folders-plan';
import { APP_NAME, cleanupHeld, deleteHeldFiles, errText, isInsideHeld, planImport, type App } from './held-files';
import { runtimeOfEpisodes, type CheckExpectation, type HookService } from './hook-service';
import type { LibraryService } from './library-service';
import type { SabRoots } from './probe';
import type { WorkerLog } from './release-worker';
import { WRITES_OFF, type WritesOn } from './writes';

/** The Import screen: downloads the apps couldn't import, one search, add a title, import to explicit ids, delete, add a download. */

export type ImportArr = Pick<ArrWriter,
  'backup' | 'queue' | 'manualImportCandidates' | 'manualImport' | 'removeFromQueue' | 'lookup' | 'addTitle' | 'episodes' | 'title'
  | 'rootFolders' | 'qualityProfiles'>;

export interface ImportServiceDeps {
  db: Database;
  arr: Record<App, ImportArr>;
  /** null when no SABnzbd is configured. */
  sab: Pick<SabClient, 'addFile' | 'addUrl' | 'deleteHistory'> | null;
  hook: Pick<HookService, 'check' | 'handle'>;
  library: Pick<LibraryService, 'query' | 'allItems' | 'refresh'>;
  facts: Pick<FactsService, 'gather'>;
  /** Pins the section James picked for a title added here (R48). */
  classification: Pick<ClassificationService, 'pinStable'>;
  roots: SabRoots;
  lock: Lock;
  writesOn: () => WritesOn;
  log: WorkerLog;
  now?: () => Date;
}

export type DownloadSource = { nzb: Uint8Array; name: string } | { url: string };

export interface ImportService {
  stuck(): Promise<StuckItem[]>;
  search(term: string): Promise<SearchHit[]>;
  add(hit: { app: App; tmdbId: number | null; tvdbId: number | null }, section: TargetSection | null, who: AdminSession): Promise<{ app: App; id: number }>;
  /** `held: true` when the files still need James's yes: the row goes back to Held copies with the title he named. */
  importFiles(key: string, target: ImportTarget, who: AdminSession, o?: { override?: boolean }): Promise<{ ok: true; held?: boolean }>;
  /**
   * Import all (James 2026-12-04): every stuck download whose title Brigarr knows, to the episodes its file names
   * point at, with every check overridden (see ExplicitTarget.override). One by one; a failure skips that download.
   */
  importAll(who: AdminSession): Promise<ImportAllResult>;
  /** A show's episodes, for the season/episode pickers. */
  episodes(titleId: number): Promise<EpisodeInfo[]>;
  /** Each video file of a stuck item mapped onto the episodes of the show James picked. */
  guesses(key: string, titleId: number): Promise<StuckItem['guesses']>;
  sendToHeld(key: string, who: AdminSession): Promise<void>;
  remove(key: string, o: { search: boolean }, who: AdminSession): Promise<void>;
  addDownload(src: DownloadSource, intended: ImportTarget | null, who: AdminSession): Promise<{ nzoId: string }>;
}

const APPS: readonly App[] = ['sonarr', 'radarr'];
const STUCK_STATES = new Set(['importPending', 'importBlocked', 'failedPending']);
const TBA = /TBA title/i;
const LABEL = 'Import screen';
const MANUAL_CATEGORY = 'manual';
const SEARCH_LIMIT = 20;
const SEND_TO_HELD = 'Send it to Held copies instead.';
const MOVIE_SECTIONS = new Set<TargetSection>(['movies', 'anime-movies', 'kids-movies']);
/** Held rows that still hold the download (a done or deleted row no longer does). */
const ACTIVE = new Set<HeldJob['status']>(['waiting', 'ready', 'importing']);

/**
 * The season and episodes a file name points at (SxxEyy[Eyy], NxNN, then " - NN " absolute), with their Sonarr ids
 * when the show's episode list is known. An absolute number is mapped through that list.
 */
export function guessFor(name: string, eps: readonly EpisodeInfo[] | null): { season: number | null; episodes: number[]; episodeIds: number[] } {
  const g = guessEpisodes(name);
  if (g.absolute !== null) {
    const e = eps?.find((x) => x.absolute === g.absolute);
    return e ? { season: e.season, episodes: [e.episode], episodeIds: [e.id] } : { season: null, episodes: [], episodeIds: [] };
  }
  if (g.season === null) return { season: null, episodes: [], episodeIds: [] };
  const ids = g.episodes.map((n) => eps?.find((x) => x.season === g.season && x.episode === n)?.id);
  return { season: g.season, episodes: g.episodes, episodeIds: ids.every((i): i is number => i !== undefined) ? ids : [] };
}

/** A link as the change log may show it: no user info, query string or fragment (they can carry an indexer key). */
/** A job name for a link download that never comes from the link (its file name may carry an indexer key). */
function linkJobName(intended: { app: App; id: number } | null): string {
  return intended ? `Brigarr download (${intended.app === 'sonarr' ? 'Sonarr' : 'Radarr'} ${intended.id})` : 'Brigarr download';
}

/** Only where the link points: Newznab links carry the API key in the path too (`…/getnzb/<id>.nzb&r=<key>`). */
function safeLink(u: URL): string {
  return `${u.protocol}//${u.host}`;
}

type Parsed = { kind: 'queue'; app: App; id: number } | { kind: 'held'; id: number };

function parseKey(key: string): Parsed {
  const q = /^queue:(sonarr|radarr):([1-9]\d{0,14})$/.exec(key);
  if (q) return { kind: 'queue', app: q[1] as App, id: Number(q[2]) };
  const h = /^held:([1-9]\d{0,14})$/.exec(key);
  if (h) return { kind: 'held', id: Number(h[1]) };
  throw new NotFoundError();
}

/** A held row Brigarr leaves to the Import screen (R38): unknown title, no SABnzbd job id, or a passing manual job the worker refused. */
function belongsHere(row: HeldJob, manual: boolean): boolean {
  if (row.status !== 'waiting') return false;
  if (row.reason === 'unknown-title' || !NZO_ID.test(row.nzoId)) return true;
  const decidable = row.files.filter((f) => !isHarmlessName(f.name));
  return manual && row.downloadId === null && decidable.length > 0 && decidable.every((f) => f.verdict === 'pass') && row.files.every((f) => f.decision === 'none');
}

export function createImportService(deps: ImportServiceDeps): ImportService {
  const now = deps.now ?? (() => new Date());
  const db = createDownloadsDb(deps.db);
  const heldRoots = [...new Set(Object.values(deps.roots.held))];
  const allRoots = [...deps.roots.complete, ...heldRoots];
  const insertLog = deps.db.prepare(
    'INSERT INTO change_log (at, who_sub, who_name, action, target, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  const logChange = (who: AdminSession, action: string, target: string, before: unknown, after: unknown): void => {
    insertLog.run(now().toISOString(), who.sub, who.name, action, target, JSON.stringify(before), JSON.stringify(after));
  };

  // ---- checks, cached per path + mtime + expectation ----

  const checkCache = new Map<string, FileCheck[]>();
  const MAX_CACHE = 500;

  async function checked(path: string, app: App | null, titleId: number | null): Promise<FileCheck[] | null> {
    const st = await lstat(path).catch(() => null);
    if (!st) return null;
    const key = `${resolve(path)}|${st.mtimeMs}|${app ?? '-'}:${titleId ?? '-'}`;
    const hit = checkCache.get(key);
    if (hit) return hit;
    const facts = app !== null && titleId !== null ? await deps.arr[app].title(titleId) : null;
    const files = await deps.hook.check(path, { kind: app === 'radarr' ? 'movie' : 'episode', facts });
    if (checkCache.size >= MAX_CACHE) checkCache.clear();
    checkCache.set(key, files);
    return files;
  }

  function titleName(app: App, id: number | null): string | null {
    if (id === null) return null;
    return deps.library.allItems().items.find((i) => i.source === app && i.sourceId === id)?.title ?? null;
  }

  async function guessesFor(app: App | null, titleId: number | null, files: readonly FileCheck[]): Promise<StuckItem['guesses']> {
    if (app !== 'sonarr') return [];
    const eps = titleId !== null ? await deps.arr.sonarr.episodes(titleId).catch(() => null) : null;
    return files.filter((f) => isVideoName(f.name)).map((f) => ({ path: f.path, ...guessFor(f.name, eps) }));
  }

  // ---- stuck ----

  /** A stuck item with the app and title Brigarr knows it by (for Import all; not sent to the browser). */
  type Known = { item: StuckItem; app: App | null; titleId: number | null };

  async function stuckQueue(app: App, item: QueueItem, heldIds: Set<string>): Promise<Known | null> {
    if (!STUCK_STATES.has(item.state)) return null;
    if (item.downloadId !== null && heldIds.has(item.downloadId.toLowerCase())) return null;
    const waiting = item.messages.some((m) => TBA.test(m));
    let files: FileCheck[] = [];
    let unreadable = false;
    if (item.outputPath) {
      try {
        files = (await checked(item.outputPath, app, item.titleId)) ?? [];
      } catch (e: unknown) {
        unreadable = true;
        deps.log.warn({ app, queueId: item.id, err: errText(e) }, 'import screen: files of a queue item could not be checked');
      }
    }
    const guesses = await guessesFor(app, item.titleId, files);
    const title = titleName(app, item.titleId);
    const first = app === 'sonarr' ? guessFor(item.title, null) : null;
    const guess = title
      ? { title, ...(first && first.season !== null ? { season: first.season, episodes: first.episodes } : {}) }
      : null;
    const why = waiting
      ? `${APP_NAME[app]} will import this on its own once the title is out.`
      : item.state === 'failedPending'
        ? `The download failed and ${APP_NAME[app]} is waiting for you.`
        : unreadable
          ? `${APP_NAME[app]} couldn't import it on its own, and Brigarr can't read its files.`
          : item.titleId === null
            ? `${APP_NAME[app]} couldn't tell what this is.`
            : `${APP_NAME[app]} couldn't import it on its own.`;
    return {
      item: { key: `queue:${app}:${item.id}`, app, name: item.title, guess, why, appMessages: item.messages, waitingOnItsOwn: waiting, files, guesses },
      app, titleId: item.titleId,
    };
  }

  async function stuckHeld(row: HeldJob): Promise<Known> {
    const manual = row.downloadId === null ? db.getManual(row.nzoId) : null;
    const app = row.app ?? manual?.intended?.app ?? null;
    const titleId = manual?.intended && manual.intended.app === app ? manual.intended.id : null;
    let files: FileCheck[] = row.files;
    try {
      files = (await checked(row.path, app, titleId)) ?? row.files;
    } catch (e: unknown) {
      deps.log.warn({ nzoId: row.nzoId, err: errText(e) }, 'import screen: held files could not be checked');
    }
    const title = app ? titleName(app, titleId) : null;
    const why = !NZO_ID.test(row.nzoId)
      ? 'Brigarr held this download without a SABnzbd job id, so nothing says what it is.'
      : row.reason === 'unknown-title'
        ? "Nothing says what this download is. Find it below and import it."
        : `${app ? APP_NAME[app] : 'The app'} couldn't import it on its own.`;
    return {
      item: {
        key: `held:${row.id}`, app, name: row.name, guess: title ? { title } : null, why, appMessages: [], waitingOnItsOwn: false, files,
        guesses: await guessesFor(app, titleId, files),
      },
      app, titleId,
    };
  }

  async function stuck(): Promise<StuckItem[]> {
    return (await stuckKnown()).map((k) => k.item);
  }

  async function stuckKnown(): Promise<Known[]> {
    const rows = db.listHeld();
    const heldIds = new Set(rows.filter((r) => ACTIVE.has(r.status)).map((r) => r.nzoId.toLowerCase()));
    const out: Known[] = [];
    for (const app of APPS) {
      let queue: QueueItem[];
      try {
        queue = await deps.arr[app].queue();
      } catch (e: unknown) {
        deps.log.warn({ app, err: errText(e) }, 'import screen: queue could not be read');
        continue;
      }
      for (const item of queue) {
        const s = await stuckQueue(app, item, heldIds);
        if (s) out.push(s);
      }
    }
    for (const row of rows) {
      if (belongsHere(row, row.downloadId === null && db.getManual(row.nzoId) !== null)) out.push(await stuckHeld(row));
    }
    return out;
  }

  // ---- search and add ----

  function libraryHit(i: LibraryItem & { classification?: { section: TargetSection | null } | null }): SearchHit {
    return {
      app: i.source, id: i.sourceId, tmdbId: i.tmdbId, tvdbId: i.tvdbId, title: i.title, year: i.year, kind: i.kind, inLibrary: true,
      section: i.classification?.section ?? null,
    };
  }

  const appId = (r: LookupResult): number | null => (typeof r.raw.id === 'number' && r.raw.id > 0 ? r.raw.id : null);

  async function search(term: string): Promise<SearchHit[]> {
    const t = term.trim();
    if (t.length === 0 || t.length > 200) throw new BadRequestError('Type what to look for.');
    const page = deps.library.query({ search: t, limit: SEARCH_LIMIT, offset: 0 });
    const hits = page.items.map(libraryHit);
    const all = deps.library.allItems().items;
    const seen = new Set(hits.map((h) => `${h.app}:${h.id}`));
    const looked = await Promise.allSettled(APPS.map((a) => deps.arr[a].lookup(t)));
    for (const [i, res] of looked.entries()) {
      const app = APPS[i]!;
      if (res.status !== 'fulfilled') {
        deps.log.warn({ app, err: errText(res.reason) }, 'import screen: lookup failed');
        continue;
      }
      for (const r of res.value.slice(0, SEARCH_LIMIT)) {
        const lib = all.find((x) => x.source === app && (app === 'radarr' ? r.tmdbId !== null && x.tmdbId === r.tmdbId : r.tvdbId !== null && x.tvdbId === r.tvdbId));
        const id = lib?.sourceId ?? appId(r);
        if (id !== null && seen.has(`${app}:${id}`)) continue;
        if (id !== null) seen.add(`${app}:${id}`);
        hits.push({
          app, id, tmdbId: r.tmdbId, tvdbId: r.tvdbId, title: r.title, year: r.year, kind: app === 'radarr' ? 'movie' : 'show',
          inLibrary: id !== null, section: null,
        });
      }
    }
    return hits;
  }

  /** The app's record for this TMDB/TVDB id, looked up again here: the browser's copy is never sent to the app. */
  async function lookupOne(app: App, hit: { tmdbId: number | null; tvdbId: number | null }): Promise<LookupResult> {
    const ext = app === 'radarr' ? hit.tmdbId : hit.tvdbId;
    if (ext === null) throw new BadRequestError(app === 'radarr' ? 'That movie has no TMDB id.' : 'That show has no TVDB id.');
    let found: LookupResult[];
    try {
      found = await deps.arr[app].lookup(app === 'radarr' ? `tmdb:${ext}` : `tvdb:${ext}`);
    } catch (e: unknown) {
      deps.log.warn({ app, err: errText(e) }, 'import screen: lookup failed');
      throw new ConflictError(`${APP_NAME[app]} could not be reached. Nothing was added.`);
    }
    const r = found.find((x) => (app === 'radarr' ? x.tmdbId : x.tvdbId) === ext);
    if (!r) throw new ConflictError(`${APP_NAME[app]} could not find that title any more.`);
    return r;
  }

  function lock(): () => void {
    const release = deps.lock.tryAcquire({ kind: 'downloads', planKind: null, label: LABEL });
    if (!release) throw new ConflictError('Another change is still running.', deps.lock.holder());
    return release;
  }

  async function backup(app: App): Promise<string> {
    try {
      return (await deps.arr[app].backup()).name;
    } catch (e: unknown) {
      deps.log.error({ app, err: errText(e) }, 'import screen: backup failed');
      throw new ConflictError(`${APP_NAME[app]} backup failed, so nothing was changed.`);
    }
  }

  async function add(hit: { app: App; tmdbId: number | null; tvdbId: number | null }, section: TargetSection | null, who: AdminSession) {
    const app = hit.app;
    const kind = app === 'radarr' ? 'movie' : 'show';
    if (section !== null && (MOVIE_SECTIONS.has(section) !== (kind === 'movie') || SECTION_APP[section] !== app)) {
      throw new BadRequestError(`That section doesn't fit a ${kind}.`);
    }
    if (!deps.writesOn()[app]) throw new BadRequestError(WRITES_OFF);
    const release = lock();
    try {
      const r = await lookupOne(app, hit);
      const ext = app === 'radarr' ? r.tmdbId : r.tvdbId;
      const inLibrary = appId(r) !== null
        || deps.library.allItems().items.some((x) => x.source === app && (app === 'radarr' ? x.tmdbId === ext : x.tvdbId === ext));
      if (inLibrary) throw new ConflictError(`${APP_NAME[app]} already has this title.`);

      // R25: the lookup's own id (0 or a stale one) never goes back to the app.
      const { id: _id, ...raw } = r.raw;
      const asItem = { ...raw, id: 0, title: r.title, path: typeof raw.path === 'string' ? raw.path : '' };
      const item = app === 'radarr' ? toRadarrItem(asItem as never) : toSonarrItem(asItem as never);
      const { facts } = await deps.facts.gather([item]);
      const c = classify(item, facts.get(item.key) ?? { tmdb: null, audioLanguages: null }, null);
      const chosen = section ?? c.section;
      if (chosen === null) throw new BadRequestError('Pick a section');

      const rootFolderPath = rootPath(loadLayout(deps.db).defaultDrive, chosen);
      let profileId: number | undefined;
      let rootOk: boolean;
      try {
        profileId = (await deps.arr[app].qualityProfiles()).find((p) => p.name === BRIGARR_PROFILE_NAME)?.id;
        rootOk = (await deps.arr[app].rootFolders()).some((f) => f.path === rootFolderPath);
      } catch (e: unknown) {
        deps.log.warn({ app, err: errText(e) }, 'import screen: app settings could not be read');
        throw new ConflictError(`${APP_NAME[app]} could not be reached. Nothing was added.`);
      }
      if (profileId === undefined) throw new ConflictError(`The quality profile ${BRIGARR_PROFILE_NAME} is missing in ${APP_NAME[app]}; apply Quality first.`);
      if (!rootOk) throw new ConflictError(`The ${TARGET_NAMES[chosen]} folder is not a root folder in ${APP_NAME[app]} yet; apply Folders first.`);

      const name = await backup(app);
      // Sonarr: season folders, as the library is laid out.
      const sendRaw = app === 'sonarr' ? { ...raw, seasonFolder: true } : raw;
      let id: number;
      try {
        id = await deps.arr[app].addTitle({ ...r, raw: sendRaw }, { rootFolderPath, qualityProfileId: profileId });
      } catch (e: unknown) {
        deps.log.error({ app, err: errText(e) }, 'import screen: add title failed');
        throw new ConflictError(`${APP_NAME[app]} did not add the title; check ${APP_NAME[app]} before trying again.`);
      }
      logChange(who, 'downloads.add-title', `${app}:${id}`, null, {
        app, title: r.title, year: r.year, tmdbId: r.tmdbId, tvdbId: r.tvdbId, section: chosen, suggested: c.suggested, review: c.review,
        rootFolderPath, profile: BRIGARR_PROFILE_NAME, backup: name,
      });
      // R48: the section James picked is pinned, as on Review, so the next classification run keeps it.
      if (section !== null) {
        try {
          deps.classification.pinStable(stableId(item), section, who);
        } catch (e: unknown) {
          deps.log.warn({ app, err: errText(e) }, 'import screen: pin for the added title failed');
        }
      }
      // The library cache learns about it on the next refresh; start one now so search shows it as in the library.
      void deps.library.refresh().catch(() => {});
      return { app, id };
    } finally {
      release();
    }
  }

  // ---- the item behind a key ----

  interface Located {
    /** A row-shaped view of the download (a queue item gets id 0, never saved). */
    row: HeldJob;
    held: boolean;
    queue: { app: App; item: QueueItem } | null;
  }

  async function locateKey(key: string): Promise<Located> {
    const k = parseKey(key);
    if (k.kind === 'held') {
      const row = db.getHeld(k.id);
      if (!row || !belongsHere(row, row.downloadId === null && db.getManual(row.nzoId) !== null)) throw new NotFoundError();
      return { row, held: true, queue: null };
    }
    let queue: QueueItem[];
    try {
      queue = await deps.arr[k.app].queue();
    } catch (e: unknown) {
      deps.log.warn({ app: k.app, err: errText(e) }, 'import screen: queue could not be read');
      throw new ConflictError(`${APP_NAME[k.app]} could not be reached. Nothing was changed.`);
    }
    const item = queue.find((q) => q.id === k.id);
    if (!item || !STUCK_STATES.has(item.state)) throw new NotFoundError();
    const heldRow = item.downloadId !== null ? db.getByNzo(item.downloadId.toLowerCase()) : null;
    if (heldRow && ACTIVE.has(heldRow.status)) throw new ConflictError('This download is on Held copies now.');
    const row: HeldJob = {
      id: 0, nzoId: item.downloadId ?? '', name: item.title, category: '', app: k.app, downloadId: item.downloadId, queueId: item.id, title: item.title,
      reason: 'not-verified', status: 'waiting', path: item.outputPath ?? '', files: [], heldAt: '', approvedAt: null, wouldAutoDelete: false,
    };
    return { row, held: false, queue: { app: k.app, item } };
  }

  // ---- import ----

  async function importFiles(key: string, target: ImportTarget, who: AdminSession, o: { override?: boolean } = {}): Promise<{ ok: true; held?: boolean }> {
    const app = target.app;
    const override = o.override === true;
    const writes = deps.writesOn();
    if (!writes[app]) throw new BadRequestError(WRITES_OFF);
    const release = lock();
    try {
      const { row, held, queue } = await locateKey(key);
      // R51: imported into the other app, the tracking app's queue item is removed by Brigarr (its writes are needed too).
      const otherApp = row.app !== null && row.app !== app && row.queueId !== null ? row.app : null;
      if (otherApp && !writes[otherApp]) throw new BadRequestError(WRITES_OFF);
      if (!row.path) throw new ConflictError('This download has no files to import.');
      const picked = new Map(target.files.map((f) => [resolve(f.path), f.episodeIds ?? []]));
      if (picked.size !== target.files.length) throw new BadRequestError('A file is listed twice.');

      // Re-check every file against the title James named (its runtime and original language).
      let facts: { runtimeMin: number | null; originalLanguage: string | null };
      try {
        facts = await deps.arr[app].title(target.id);
      } catch (e: unknown) {
        deps.log.warn({ app, err: errText(e) }, 'import screen: title could not be read');
        throw new ConflictError(`${APP_NAME[app]} could not read that title. Nothing was imported.`);
      }
      // Sonarr's runtime per episode (finales run long); a failed read only means the series runtime is used.
      const episodeList = app === 'sonarr' ? await deps.arr.sonarr.episodes(target.id).catch(() => [] as EpisodeInfo[]) : [];
      const exp: CheckExpectation = {
        kind: app === 'sonarr' ? 'episode' : 'movie', facts,
        episodesInFile: (p) => picked.get(resolve(p))?.length || undefined,
        fileRuntimeMin: (p) => runtimeOfEpisodes(episodeList, picked.get(resolve(p)) ?? []),
      };
      let files: FileCheck[];
      try {
        files = await deps.hook.check(row.path, exp);
      } catch (e: unknown) {
        deps.log.warn({ key, err: errText(e) }, 'import screen: files could not be checked');
        throw new ConflictError('Brigarr could not read these files. Nothing was imported.');
      }
      const inJob = new Set(files.map((f) => resolve(f.path)));
      if ([...picked.keys()].some((p) => !inJob.has(p))) throw new BadRequestError('That file is not part of this download.');
      // Never a subset (fail closed): every file that isn't a side file goes in together. Import all imports what it can.
      const missing = files.filter((f) => !isHarmlessName(f.name) && !picked.has(resolve(f.path)));
      if (missing.length && !override) throw new BadRequestError(`Every file of this download is imported together; also pick ${missing.map((f) => f.name).join(', ')}.`);
      const failed = files.filter((f) => f.verdict !== 'pass');
      const needsJames = !override && (failed.length > 0 || jobVerdict(files).verdict !== 'pass');
      if (needsJames && !held) {
        const names = failed.length ? `${failed.map((f) => f.name).join(', ')} did not pass the check. ` : 'This download did not pass the check. ';
        throw new ConflictError(`${names}${SEND_TO_HELD}`);
      }

      // The browser's episode ids must be episodes of the show James named; a movie takes none.
      let season: number | undefined;
      const allPicked = [...picked.values()].flat();
      if (app === 'radarr' && allPicked.length) throw new BadRequestError('A movie has no episodes.');
      if (app === 'sonarr') {
        let eps: EpisodeInfo[];
        try {
          eps = await deps.arr.sonarr.episodes(target.id);
        } catch (e: unknown) {
          deps.log.warn({ app, err: errText(e) }, 'import screen: episodes could not be read');
          throw new ConflictError('Sonarr could not list that show\'s episodes. Nothing was imported.');
        }
        const byId = new Map(eps.map((e) => [e.id, e]));
        if (allPicked.some((id) => !byId.has(id))) throw new BadRequestError('An episode picked is not an episode of that show.');
        const seasons = new Set(allPicked.map((id) => byId.get(id)!.season));
        if (seasons.size === 1) season = [...seasons][0];
      }

      if (needsJames) {
        // Final review I1: a held copy James named but that still needs his yes goes back to Held copies with that
        // title, where Approve imports to it (the hook's normal path; never imported from here).
        const sameApp = row.app === app;
        const next: HeldJob = {
          ...row, app, downloadId: sameApp ? row.downloadId : null, queueId: sameApp ? row.queueId : null,
          reason: jobVerdict(files).reason ?? 'not-verified', status: 'waiting', wouldAutoDelete: false,
          files: files.map((f) => ({ ...f, decision: 'none' })),
          named: { app, titleId: target.id, episodes: Object.fromEntries(picked), ...(season !== undefined ? { season } : {}) },
        };
        db.updateHeld(next);
        logChange(who, 'downloads.named', `held:${row.nzoId}`, { reason: row.reason }, { app, titleId: target.id, reason: next.reason });
        return { ok: true, held: true };
      }
      // Import all: only the picked files go (and, overridden, nothing else blocks them).
      const heldFiles: HeldFile[] = files
        .filter((f) => !override || isHarmlessName(f.name) || picked.has(resolve(f.path)))
        .map((f) => ({ ...f, decision: 'none' }));
      const view: HeldJob = { ...row, files: heldFiles };
      const plan = await planImport({ arr: deps.arr, db, allRoots }, view, app, heldFiles, {
        titleId: target.id, episodes: picked, withDownloadId: row.app === app, ...(season !== undefined ? { season } : {}),
        ...(override ? { override: true } : {}),
        // The queue item's episodes only limit picks for its own title in its own app; another title is checked by
        // its own episode list (above) and the app's answer for it (R49).
        ...(queue && queue.app === app && queue.item.titleId === target.id && queue.item.episodeIds.length
          ? { allowedEpisodes: new Set(queue.item.episodeIds) } : {}),
      }).catch((e: unknown) => ({ ok: 'later' as const, why: errText(e) }));
      if (plan.ok === 'later') {
        deps.log.warn({ key, err: plan.why }, 'import screen: import could not be planned');
        throw new ConflictError(`${APP_NAME[app]} could not be reached. Nothing was imported.`);
      }
      if (!plan.ok) {
        const names = plan.names?.length ? ` (${plan.names.join(', ')})` : '';
        throw new ConflictError(`${plan.note}${names}. Nothing was imported.`);
      }

      const name = await backup(app);
      const otherBackup = otherApp ? await backup(otherApp) : null;
      const target_ = held ? `held:${row.nzoId}` : `queue:${row.app}:${row.queueId}`;
      const before = { path: basename(row.path), files: plan.files.map((f) => basename(f.path)) };
      // Before the import: a crash leaves a held row the worker hands back to James (R40).
      if (held) db.updateHeld({ ...row, files: heldFiles, status: 'importing', wouldAutoDelete: false });
      try {
        await deps.arr[app].manualImport(plan.files);
      } catch (e: unknown) {
        const note = `${APP_NAME[app]} import failed; check ${APP_NAME[app]} before trying again`;
        if (held) {
          db.updateHeld({ ...row, status: 'waiting', wouldAutoDelete: false,
            files: heldFiles.map((f) => (isHarmlessName(f.name) ? f : { ...f, notes: [...f.notes, note] })) });
        }
        logChange(who, 'downloads.import', target_, before, { app, titleId: target.id, backup: name, failed: errText(e) });
        deps.log.error({ key, err: errText(e) }, 'import screen: import failed');
        throw new ConflictError(`${note}.`);
      }
      logChange(who, 'downloads.import', target_, before, { app, titleId: target.id, files: plan.files.length, backup: name, ...(override ? { override: true } : {}) });
      if (otherApp) {
        // The files are in the library now; the other app's queue item only waits for files that are gone.
        const how = { blocklist: false, search: false };
        const queueTarget = `queue:${otherApp}:${row.queueId}`;
        try {
          await deps.arr[otherApp].removeFromQueue(row.queueId!, how);
          logChange(who, 'downloads.remove-queue', queueTarget, { queueId: row.queueId }, { app: otherApp, ...how, backup: otherBackup });
          if (held) row.queueId = null;
        } catch (e: unknown) {
          logChange(who, 'downloads.remove-queue', queueTarget, { queueId: row.queueId }, { app: otherApp, ...how, failed: errText(e) });
          deps.log.warn({ key, err: errText(e) }, 'import screen: the other app\'s queue item could not be removed');
        }
      }
      if (held) {
        db.updateHeld({ ...row, app, files: heldFiles.map((f) => (isHarmlessName(f.name) ? f : { ...f, decision: 'approved' })), status: 'done',
          approvedAt: now().toISOString(), wouldAutoDelete: false });
        await finishHeld(row, who);
      }
      return { ok: true };
    } finally {
      release();
    }
  }

  /** The files Import all sends for one stuck item: Sonarr files by their names' episodes, a movie's video files. */
  function allTarget(k: Known): { target: ImportTarget; unmatched: string[] } | { why: string } {
    if (k.app === null || k.titleId === null) return { why: 'Brigarr doesn\'t know what this is; name the title by hand.' };
    const notSample = (f: FileCheck) => !f.reasons.includes('sample');
    const videos = k.item.files.filter((f) => isVideoName(f.name) && notSample(f));
    if (k.app === 'radarr') {
      if (!videos.length) return { why: 'No video file in this download.' };
      return { target: { app: 'radarr', id: k.titleId, files: videos.map((f) => ({ path: f.path })) }, unmatched: [] };
    }
    const byPath = new Map(k.item.guesses.map((g) => [resolve(g.path), g]));
    const files: ImportTarget['files'] = [];
    const unmatched: string[] = [];
    const taken = new Set<number>();
    for (const f of videos) {
      const ids = byPath.get(resolve(f.path))?.episodeIds ?? [];
      // Two files for one episode: the first goes, the other is reported (Sonarr would keep only one anyway).
      if (!ids.length || ids.some((id) => taken.has(id))) { unmatched.push(f.name); continue; }
      ids.forEach((id) => taken.add(id));
      files.push({ path: f.path, episodeIds: ids });
    }
    if (!files.length) return { why: 'No file name says which episode it is; pick them by hand.' };
    return { target: { app: 'sonarr', id: k.titleId, files }, unmatched };
  }

  async function importAll(who: AdminSession): Promise<ImportAllResult> {
    const out: ImportAllResult = { imported: [], skipped: [] };
    for (const k of await stuckKnown()) {
      const t = allTarget(k);
      if ('why' in t) { out.skipped.push({ name: k.item.name, why: t.why }); continue; }
      try {
        await importFiles(k.item.key, t.target, who, { override: true });
        out.imported.push({ name: k.item.name, files: t.target.files.length, unmatched: t.unmatched });
      } catch (e: unknown) {
        out.skipped.push({ name: k.item.name, why: e instanceof Error ? e.message : String(e) });
      }
    }
    return out;
  }

  /** R9: empty held folders go; an untracked SABnzbd job's history entry goes too (failure only logged). */
  async function finishHeld(row: HeldJob, who: AdminSession): Promise<void> {
    await cleanupHeld(row, heldRoots).catch(() => {});
    if (row.downloadId === null && NZO_ID.test(row.nzoId) && deps.sab && deps.writesOn().sabnzbd) {
      await deps.sab.deleteHistory(row.nzoId, false).catch((e: unknown) => {
        deps.log.warn({ nzoId: row.nzoId, err: errText(e) }, 'SABnzbd history entry could not be removed');
        logChange(who, 'downloads.sab-history', `held:${row.nzoId}`, null, { failed: errText(e) });
      });
    }
  }

  // ---- send to held ----

  async function sendToHeld(key: string, who: AdminSession): Promise<void> {
    const k = parseKey(key);
    if (k.kind === 'held') throw new ConflictError('It is already on Held copies.');
    // Like the hook: protective only, so no lock and no writes switch.
    const { queue } = await locateKey(key);
    const item = queue!.item;
    const nzoId = item.downloadId?.toLowerCase() ?? '';
    if (!NZO_ID.test(nzoId) || !item.outputPath) throw new ConflictError('This is not a SABnzbd download Brigarr can hold.');
    // The hook answers a known job from its record without moving anything: never claim a move that didn't happen.
    if (db.getByNzo(nzoId)) throw new ConflictError('Brigarr already has a record of this download; look on Held copies.');
    let res;
    try {
      res = await deps.hook.handle({ nzoId, name: item.title, category: basename(dirname(item.outputPath)), dir: item.outputPath, ppStatus: 0 });
    } catch (e: unknown) {
      deps.log.error({ key, err: errText(e) }, 'import screen: send to held failed');
      throw new ConflictError('Brigarr could not move it to Held copies.');
    }
    if (res.decision === 'pass') throw new ConflictError('It passes the check, so it can be imported instead.');
    // A held answer without a path = the share kept refusing the move; no SAB script runs here to hold it instead.
    if (!res.heldPath) throw new ConflictError('The share would not let Brigarr move it right now. Try again in a minute.');
    logChange(who, 'downloads.send-to-held', `held:${nzoId}`, { queueId: item.id, app: k.app }, { reason: res.reason ?? null });
  }

  // ---- delete ----

  async function remove(key: string, o: { search: boolean }, who: AdminSession): Promise<void> {
    const writes = deps.writesOn();
    const release = lock();
    try {
      const { row, held, queue } = await locateKey(key);
      const tracked = queue !== null || (row.queueId !== null && row.app !== null);
      if (o.search && !tracked) throw new BadRequestError('No app is tracking this download, so it can only be deleted.');
      // R44: tracked → its app's writes; untracked → SABnzbd's (Brigarr deletes the files and the history entry).
      if (tracked ? !writes[row.app!] : !writes.sabnzbd) throw new BadRequestError(WRITES_OFF);
      const action = o.search ? 'downloads.delete-search' : 'downloads.delete';
      const target = held ? `held:${row.nzoId}` : `queue:${row.app}:${row.queueId}`;

      let paths: string[] = [];
      if (held) {
        const fresh = await deps.hook.check(row.path, { kind: 'episode', facts: null }).catch(() => [] as FileCheck[]);
        paths = [...new Set([...row.files.map((f) => f.path), ...fresh.map((f) => f.path)])];
        // Brigarr only deletes what it holds: anything outside held/ (or reached through a link) stops it all.
        const inside = await Promise.all([row.path, ...paths].map((p) => isInsideHeld(p, heldRoots)));
        if (!inside.every(Boolean)) throw new ConflictError('These files are not in a held folder, so Brigarr won\'t delete them. Nothing was changed.');
      }

      let name: string | null = null;
      if (tracked) {
        const app = row.app!;
        name = await backup(app);
        const how = { blocklist: o.search, search: o.search };
        try {
          await deps.arr[app].removeFromQueue(row.queueId!, how);
        } catch (e: unknown) {
          logChange(who, action, target, { queueId: row.queueId }, { app, ...how, failed: errText(e) });
          deps.log.warn({ key, err: errText(e) }, 'import screen: queue removal failed');
          throw new ConflictError(`${APP_NAME[app]} did not remove it; nothing was deleted. Try again.`);
        }
      }
      if (!held) {
        logChange(who, action, target, { queueId: row.queueId }, { app: row.app, blocklist: o.search, search: o.search, backup: name });
        return;
      }
      const res = await deleteHeldFiles(paths, row.path, heldRoots);
      const kept = new Set(res.kept);
      const files = row.files.map((f) => ({ ...f, decision: 'rejected' as const, ...(kept.has(f.path) ? { notes: [...f.notes, 'Could not be deleted; delete it by hand'] } : {}) }));
      db.updateHeld({ ...row, files, queueId: tracked ? null : row.queueId, status: kept.size ? 'waiting' : 'deleted', wouldAutoDelete: false });
      logChange(who, action, target, { status: row.status }, {
        ...(tracked ? { app: row.app, queueId: row.queueId, blocklist: o.search, search: o.search, backup: name } : {}),
        deleted: res.deleted.map((p) => basename(p)), ...(res.kept.length ? { kept: res.kept.map((p) => basename(p)) } : {}),
      });
      if (!kept.size) await finishHeld(row, who);
    } finally {
      release();
    }
  }

  // ---- add a download ----

  async function addDownload(src: DownloadSource, intended: ImportTarget | null, who: AdminSession): Promise<{ nzoId: string }> {
    // Everything is refused before SABnzbd is called; an upload is never written to disk.
    let link: URL | null = null;
    let name: string;
    if ('url' in src) {
      try {
        link = new URL(src.url.trim());
      } catch {
        // URL's own error carries the input; never let it reach a log.
        throw new BadRequestError('That is not a link.');
      }
      if (link.protocol !== 'http:' && link.protocol !== 'https:') throw new BadRequestError('Links must start with http:// or https://.');
      // Never the link itself, nor a part of it: it may name an indexer's private id.
      name = 'link';
    } else {
      name = basename(src.name);
      if (name !== src.name || !/^[^\0/\\]{1,250}\.nzb$/i.test(name)) throw new BadRequestError('Only .nzb files can be added.');
      if (src.nzb.byteLength === 0) throw new BadRequestError('That file is empty.');
      if (src.nzb.byteLength > MAX_NZB_BYTES) throw new BadRequestError('That file is over 2 MB.');
    }
    if (!deps.sab) throw new ConflictError('No SABnzbd is set up.');
    if (!deps.writesOn().sabnzbd) throw new BadRequestError(WRITES_OFF);
    const release = lock();
    try {
      if (intended) {
        try {
          await deps.arr[intended.app].title(intended.id);
        } catch (e: unknown) {
          deps.log.warn({ app: intended.app, err: errText(e) }, 'import screen: intended title could not be read');
          throw new BadRequestError(`${APP_NAME[intended.app]} doesn't have that title.`);
        }
      }
      let nzoId: string;
      try {
        nzoId = 'url' in src ? await deps.sab.addUrl(src.url.trim(), MANUAL_CATEGORY, linkJobName(intended)) : await deps.sab.addFile(name, src.nzb, MANUAL_CATEGORY);
      } catch (e: unknown) {
        deps.log.error({ source: link ? 'link' : 'upload', err: errText(e) }, 'import screen: SABnzbd did not take the download');
        throw new ConflictError('SABnzbd did not take the download.');
      }
      db.putManual({ nzoId, name, intended, addedAt: now().toISOString() });
      logChange(who, 'downloads.add', `sab:${nzoId}`, null, {
        category: MANUAL_CATEGORY, ...(link ? { link: safeLink(link) } : { upload: name }),
        intended: intended ? { app: intended.app, id: intended.id } : null,
      });
      deps.log.info({ nzoId, source: link ? 'link' : 'upload' }, 'download added by hand');
      return { nzoId };
    } finally {
      release();
    }
  }

  async function episodes(titleId: number): Promise<EpisodeInfo[]> {
    try {
      return await deps.arr.sonarr.episodes(titleId);
    } catch (e: unknown) {
      deps.log.warn({ err: errText(e) }, 'import screen: episodes could not be read');
      throw new ConflictError('Sonarr could not list that show\'s episodes.');
    }
  }

  async function guesses(key: string, titleId: number): Promise<StuckItem['guesses']> {
    const { row } = await locateKey(key);
    if (!row.path) return [];
    const eps = await episodes(titleId);
    let files: FileCheck[];
    try {
      files = (await checked(row.path, row.app, null)) ?? row.files;
    } catch (e: unknown) {
      deps.log.warn({ key, err: errText(e) }, 'import screen: files could not be listed');
      throw new ConflictError('Brigarr could not read these files.');
    }
    return files.filter((f) => isVideoName(f.name)).map((f) => ({ path: f.path, ...guessFor(f.name, eps) }));
  }

  return { stuck, search, add, importFiles, importAll, episodes, guesses, sendToHeld, remove, addDownload };
}
