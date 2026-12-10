import type { ArrWriter, QueueItem } from '@brigarr/clients';
import {
  WRITES_OFF,
  type CommandState, type EpisodeStatus, type EpisodeView, type MonitorBody, type SeasonView, type ShowDetails, type ShowHistoryEvent,
  type ShowSearchBody,
} from '@brigarr/contracts';
import { ConflictError } from './apply-service';
import type { AdminSession } from './auth-types';
import { BadRequestError, NotFoundError } from './classification-service';
import type { Database } from './db';
import { createDownloadsDb } from './downloads-db';
import { errText } from './held-files';
import { heldFor, libraryInfo, pageLog, queueStatus } from './title-page';
import type { WritesOn } from './writes';

/**
 * The show page (Sonarr's series page inside Brigarr): one answer with everything the page shows, and the everyday
 * actions — monitor switches, Refresh & Scan, searches — each a Sonarr write under Brigarr's rules (writes on, a
 * change_log row). Nothing here deletes or renames, so no Sonarr backup (spec: backups before deletes/rename/edit).
 */

export type ShowArr = Pick<ArrWriter, 'series' | 'episodeList' | 'episodeFiles' | 'episodeHistory' | 'commandState'
  | 'setSeriesMonitored' | 'setSeasonMonitored' | 'setEpisodesMonitored' | 'startCommand' | 'queue' | 'qualityProfiles'>;

export interface ShowServiceDeps {
  sonarr: ShowArr;
  db: Database;
  writesOn: () => WritesOn;
  now?: () => Date;
}

export interface ShowService {
  get(id: number): Promise<ShowDetails>;
  history(id: number, episodeId: number): Promise<ShowHistoryEvent[]>;
  monitor(id: number, body: MonitorBody, who: AdminSession): Promise<void>;
  search(id: number, body: ShowSearchBody, who: AdminSession): Promise<number>;
  refresh(id: number, who: AdminSession): Promise<number>;
  command(id: number, commandId: number): Promise<CommandState>;
}

const CANT_REACH = "Can't reach Sonarr. Try again.";
const NOT_TAKEN = 'Sonarr did not take it. Try again.';
const NOT_THIS_SHOW = 'Those episodes are not part of this show.';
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

  return { get, history, monitor, search, refresh, command };
}
