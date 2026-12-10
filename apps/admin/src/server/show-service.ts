import type { ArrWriter, QueueItem } from '@brigarr/clients';
import {
  WRITES_OFF, sameSizeText, sizeText,
  type CommandState, type DeleteFilesBody, type DeleteShowBody, type RenameBody, type RenameItem, type SeriesHistoryEvent,
  type ShowEdit, type ShowEditView, type EpisodeStatus, type EpisodeView, type MonitorBody, type SeasonView, type ShowDetails, type ShowHistoryEvent,
  type ShowSearchBody,
} from '@brigarr/contracts';
import { ConflictError, type createLock } from './apply-service';
import type { AdminSession } from './auth-types';
import { BadRequestError, NotFoundError } from './classification-service';
import type { Database } from './db';
import { createDownloadsDb } from './downloads-db';
import { errText } from './held-files';
import { heldFor, libraryInfo, pageLog, queueStatus } from './title-page';
import type { WritesOn } from './writes';

type Lock = ReturnType<typeof createLock>;

/**
 * The show page (Sonarr's series page inside Brigarr): one answer with everything the page shows, and the everyday
 * actions — monitor switches, Refresh & Scan, searches — each a Sonarr write under Brigarr's rules (writes on, a
 * change_log row). Nothing here deletes or renames, so no Sonarr backup (spec: backups before deletes/rename/edit).
 */

export type ShowArr = Pick<ArrWriter, 'series' | 'episodeList' | 'episodeFiles' | 'episodeHistory' | 'commandState'
  | 'setSeriesMonitored' | 'setSeasonMonitored' | 'setEpisodesMonitored' | 'startCommand' | 'queue' | 'qualityProfiles'
  | 'renamePreview' | 'deleteEpisodeFiles' | 'seriesEdit' | 'editSeries' | 'deleteSeries' | 'seriesHistory' | 'tags' | 'backup'>;

export interface ShowServiceDeps {
  sonarr: ShowArr;
  db: Database;
  writesOn: () => WritesOn;
  /** The one-change lock: rename, deletes and edit hold it (like Held and Import). */
  lock: Pick<Lock, 'tryAcquire' | 'holder'>;
  /** After a show is deleted (the Library refreshes so no dead card stays). */
  onDeleted?: (id: number) => void;
  now?: () => Date;
}

export interface ShowService {
  get(id: number): Promise<ShowDetails>;
  history(id: number, episodeId: number): Promise<ShowHistoryEvent[]>;
  monitor(id: number, body: MonitorBody, who: AdminSession): Promise<void>;
  search(id: number, body: ShowSearchBody, who: AdminSession): Promise<number>;
  refresh(id: number, who: AdminSession): Promise<number>;
  command(id: number, commandId: number): Promise<CommandState>;
  // Step 2: the rest of Sonarr's header. Each change: writes on, the lock, a Sonarr backup first, one change_log row.
  renamePreview(id: number): Promise<RenameItem[]>;
  rename(id: number, body: RenameBody, who: AdminSession): Promise<number>;
  deleteFiles(id: number, body: DeleteFilesBody, who: AdminSession): Promise<void>;
  editView(id: number): Promise<ShowEditView>;
  edit(id: number, body: ShowEdit, who: AdminSession): Promise<void>;
  deleteShow(id: number, body: DeleteShowBody, who: AdminSession): Promise<void>;
  seriesHistory(id: number): Promise<SeriesHistoryEvent[]>;
}

const CANT_REACH = "Can't reach Sonarr. Try again.";
const NOT_TAKEN = 'Sonarr did not take it. Try again.';
const NOT_THIS_SHOW = 'Those episodes are not part of this show.';
const FILES_GONE = 'Those files are not part of this show any more.';
const RENAME_GONE = 'Those files no longer need renaming. Look at the preview again.';
const BACKUP_FAILED = 'Sonarr backup failed, so nothing was changed.';
const LOCK_LABEL = 'Changing a show';
const GONE = "This show isn't in Sonarr any more.";

/** A season is complete when every aired episode has a file; a season nothing has aired in yet isn't "missing". */
export function seasonSummary(s: SeasonView): 'complete' | 'missing' | 'not-aired' {
  if (s.aired === 0) return 'not-aired';
  return s.onDisk >= s.aired ? 'complete' : 'missing';
}

export function createShowService(deps: ShowServiceDeps): ShowService {
  const now = deps.now ?? (() => new Date());
  const downloads = createDownloadsDb(deps.db);
  const writeLog = pageLog(deps.db, now);
  const log = (who: AdminSession, action: string, id: number, after: unknown) => writeLog(who, action, `sonarr:${id}`, after);

  function statusOf(episodeId: number, queue: QueueItem[], held: Map<number, number>): EpisodeStatus {
    const job = held.get(episodeId);
    if (job !== undefined) return { kind: 'held', heldJobId: job };
    const q = queue.find((x) => x.episodeIds.includes(episodeId));
    return q ? queueStatus(q) : null;
  }

  async function get(id: number): Promise<ShowDetails> {
    let parts;
    try {
      const series = await deps.sonarr.series(id);
      if (series === null) throw new NotFoundError(GONE);
      const [episodes, files, queue, profiles] = await Promise.all([
        deps.sonarr.episodeList(id), deps.sonarr.episodeFiles(id), deps.sonarr.queue(), deps.sonarr.qualityProfiles(),
      ]);
      parts = { series, episodes, files, queue: queue.filter((q) => q.titleId === id), profiles };
    } catch (e: unknown) {
      if (e instanceof NotFoundError) throw e;
      throw new ConflictError(CANT_REACH);
    }
    const { series, episodes, files, queue, profiles } = parts;
    const held = new Map(heldFor(downloads, 'sonarr', id, queue).flatMap((h) => h.episodeIds.map((e) => [e, h.jobId] as const)));
    const t = now().getTime();
    const views: EpisodeView[] = episodes.map((e) => ({
      id: e.id, season: e.season, episode: e.episode, title: e.title, airDate: e.airDateUtc,
      aired: e.airDateUtc !== null && Date.parse(e.airDateUtc) <= t, monitored: e.monitored, overview: e.overview,
      fileId: e.episodeFileId, status: statusOf(e.id, queue, held),
    }));
    const seasons: SeasonView[] = series.seasons
      .map((s) => ({ ...s, episodes: views.filter((v) => v.season === s.season).sort((a, b) => a.episode - b.episode) }))
      .sort((a, b) => (a.season === 0 ? 1 : b.season === 0 ? -1 : b.season - a.season));
    const { posterUrl, section } = libraryInfo(deps.db, `sonarr:${id}`);
    return {
      id, title: series.title, year: series.year, status: series.status, network: series.network, runtimeMin: series.runtimeMin,
      certification: series.certification, overview: series.overview, path: series.path,
      qualityProfile: profiles.find((p) => p.id === series.qualityProfileId)?.name ?? null, monitored: series.monitored,
      sizeBytes: series.seasons.filter((s) => s.season !== 0).reduce((n, s) => n + s.sizeBytes, 0),
      posterUrl, section, seasons,
      files: files.map((f) => ({ ...f, episodeIds: episodes.filter((e) => e.episodeFileId === f.id).map((e) => e.id) })),
      writes: deps.writesOn().sonarr,
    };
  }

  /** Writes on, and every named episode belongs to this show (checked against Sonarr's own list). */
  async function guard(id: number, episodeIds?: number[]): Promise<void> {
    if (!deps.writesOn().sonarr) throw new BadRequestError(WRITES_OFF);
    if (!episodeIds) return;
    let mine: Set<number>;
    try {
      mine = new Set((await deps.sonarr.episodeList(id)).map((e) => e.id));
    } catch {
      throw new ConflictError(CANT_REACH);
    }
    if (!episodeIds.every((e) => mine.has(e))) throw new BadRequestError(NOT_THIS_SHOW);
  }

  /** Runs one Sonarr write; a failure is logged (with Sonarr's text kept server-side) and reported plainly. */
  async function run<T>(who: AdminSession, action: string, id: number, body: object, fn: () => Promise<T>, extra: (r: T) => object = () => ({})): Promise<T> {
    let r: T;
    try {
      r = await fn();
    } catch (e: unknown) {
      log(who, action, id, { ...body, failed: errText(e) });
      throw new ConflictError(NOT_TAKEN);
    }
    log(who, action, id, { ...body, ...extra(r) });
    return r;
  }

  async function monitor(id: number, body: MonitorBody, who: AdminSession): Promise<void> {
    await guard(id, body.scope === 'episodes' ? body.episodeIds : undefined);
    await run(who, 'show.monitor', id, body, () =>
      body.scope === 'series' ? deps.sonarr.setSeriesMonitored(id, body.monitored)
        : body.scope === 'season' ? deps.sonarr.setSeasonMonitored(id, body.season, body.monitored)
          : deps.sonarr.setEpisodesMonitored(body.episodeIds, body.monitored));
  }

  async function search(id: number, body: ShowSearchBody, who: AdminSession): Promise<number> {
    await guard(id, body.scope === 'episodes' ? body.episodeIds : undefined);
    const cmd = body.scope === 'series' ? { name: 'SeriesSearch' as const, seriesId: id }
      : body.scope === 'season' ? { name: 'SeasonSearch' as const, seriesId: id, seasonNumber: body.season }
        : { name: 'EpisodeSearch' as const, episodeIds: body.episodeIds };
    return run(who, 'show.search', id, body, () => deps.sonarr.startCommand(cmd), (commandId) => ({ commandId }));
  }

  async function refresh(id: number, who: AdminSession): Promise<number> {
    await guard(id);
    return run(who, 'show.refresh', id, {}, () => deps.sonarr.startCommand({ name: 'RefreshSeries', seriesId: id }), (commandId) => ({ commandId }));
  }

  async function history(id: number, episodeId: number): Promise<ShowHistoryEvent[]> {
    try {
      const mine = (await deps.sonarr.episodeList(id)).some((e) => e.id === episodeId);
      if (!mine) throw new NotFoundError(NOT_THIS_SHOW);
      return await deps.sonarr.episodeHistory(episodeId);
    } catch (e: unknown) {
      if (e instanceof NotFoundError) throw e;
      throw new ConflictError(CANT_REACH);
    }
  }

  async function command(_id: number, commandId: number): Promise<CommandState> {
    try {
      return await deps.sonarr.commandState(commandId);
    } catch (e: unknown) {
      if (e instanceof Error && 'status' in e && (e as { status: unknown }).status === 404) throw new NotFoundError('No such search.');
      throw new ConflictError(CANT_REACH);
    }
  }

  /** Reads for step 2: any Sonarr failure is "can't reach" (NotFound and our own refusals pass through). */
  async function read<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e: unknown) {
      if (e instanceof NotFoundError || e instanceof BadRequestError) throw e;
      throw new ConflictError(CANT_REACH);
    }
  }

  /**
   * One heavy change: the lock, a Sonarr backup, the change, one change_log row (before/after). A failed backup or
   * change is logged and answered plainly; the lock is always let go.
   */
  async function heavy<T>(who: AdminSession, action: string, id: number, before: unknown, after: object, fn: () => Promise<T>): Promise<T> {
    const release = deps.lock.tryAcquire({ kind: 'downloads', planKind: null, label: LOCK_LABEL });
    if (!release) throw new ConflictError('Another change is still running.', deps.lock.holder());
    const row = (a: object) => insertFull.run(now().toISOString(), who.sub, who.name, action, `sonarr:${id}`, JSON.stringify(before), JSON.stringify(a));
    try {
      let backup: string;
      try {
        backup = (await deps.sonarr.backup()).name;
      } catch (e: unknown) {
        row({ ...after, failed: `backup: ${errText(e)}` });
        throw new ConflictError(BACKUP_FAILED);
      }
      let r: T;
      try {
        r = await fn();
      } catch (e: unknown) {
        row({ ...after, backup, failed: errText(e) });
        throw new ConflictError(NOT_TAKEN);
      }
      row({ ...after, backup });
      return r;
    } finally {
      release();
    }
  }
  const insertFull = deps.db.prepare(
    'INSERT INTO change_log (at, who_sub, who_name, action, target, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  const writesGuard = () => { if (!deps.writesOn().sonarr) throw new BadRequestError(WRITES_OFF); };

  async function renamePreview(id: number): Promise<RenameItem[]> {
    return read(() => deps.sonarr.renamePreview(id));
  }

  async function rename(id: number, body: RenameBody, who: AdminSession): Promise<number> {
    writesGuard();
    const items = await read(() => deps.sonarr.renamePreview(id));
    const picked = items.filter((i) => body.fileIds.includes(i.fileId));
    if (picked.length !== body.fileIds.length) throw new BadRequestError(RENAME_GONE);
    return heavy(who, 'show.rename', id, picked, { fileIds: body.fileIds }, () => deps.sonarr.startCommand({ name: 'RenameFiles', seriesId: id, files: body.fileIds }));
  }

  async function deleteFiles(id: number, body: DeleteFilesBody, who: AdminSession): Promise<void> {
    writesGuard();
    const files = await read(() => deps.sonarr.episodeFiles(id));
    const picked = files.filter((f) => body.fileIds.includes(f.id));
    if (picked.length !== new Set(body.fileIds).size) throw new BadRequestError(FILES_GONE);
    const total = sizeText(picked.reduce((n, f) => n + f.sizeBytes, 0));
    if (!sameSizeText(body.confirm, total)) throw new BadRequestError(`Type ${total} to confirm.`);
    await heavy(who, 'show.delete-files', id, picked.map((f) => ({ id: f.id, path: f.path, sizeBytes: f.sizeBytes })), { deleted: body.fileIds },
      () => deps.sonarr.deleteEpisodeFiles(body.fileIds));
  }

  async function editView(id: number): Promise<ShowEditView> {
    return read(async () => {
      const [edit, profiles, tags] = await Promise.all([deps.sonarr.seriesEdit(id), deps.sonarr.qualityProfiles(), deps.sonarr.tags()]);
      return { edit, qualityProfiles: profiles.flatMap((p) => (typeof p.id === 'number' ? [{ id: p.id, name: p.name }] : [])), tags: tags.map((t) => ({ id: t.id, label: t.label })) };
    });
  }

  async function edit(id: number, body: ShowEdit, who: AdminSession): Promise<void> {
    writesGuard();
    const view = await editView(id);
    if (!view.qualityProfiles.some((p) => p.id === body.qualityProfileId)) throw new BadRequestError("That quality profile isn't in Sonarr.");
    if (!body.tags.every((t) => view.tags.some((x) => x.id === t))) throw new BadRequestError("That tag isn't in Sonarr.");
    await heavy(who, 'show.edit', id, view.edit, body, () => deps.sonarr.editSeries(id, body));
  }

  async function deleteShow(id: number, body: DeleteShowBody, who: AdminSession): Promise<void> {
    writesGuard();
    const series = await read(async () => {
      const x = await deps.sonarr.series(id);
      if (x === null) throw new NotFoundError(GONE);
      return x;
    });
    const norm = (t: string) => t.trim().replace(/\s+/g, ' ').toLowerCase();
    if (norm(body.confirm) !== norm(series.title)) throw new BadRequestError("Type the show's title to confirm.");
    await heavy(who, 'show.delete', id, { title: series.title, path: series.path, sizeBytes: series.sizeBytes }, { deleteFiles: body.deleteFiles, addExclusion: body.addExclusion },
      () => deps.sonarr.deleteSeries(id, body.deleteFiles, body.addExclusion));
    deps.onDeleted?.(id);
  }

  async function seriesHistory(id: number): Promise<SeriesHistoryEvent[]> {
    return read(async () => {
      const pad = (n: number) => String(n).padStart(2, '0');
      const labels = new Map((await deps.sonarr.episodeList(id)).map((e) => [e.id, `S${pad(e.season)}E${pad(e.episode)}`] as const));
      return deps.sonarr.seriesHistory(id, labels);
    });
  }

  return { get, history, monitor, search, refresh, command, renamePreview, rename, deleteFiles, editView, edit, deleteShow, seriesHistory };
}
