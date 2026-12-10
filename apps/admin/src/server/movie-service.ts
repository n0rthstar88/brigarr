import type { ArrWriter } from '@brigarr/clients';
import { WRITES_OFF, type CommandState, type EpisodeStatus, type MovieDetails, type MovieMonitorBody, type ShowHistoryEvent } from '@brigarr/contracts';
import { ConflictError } from './apply-service';
import type { AdminSession } from './auth-types';
import { BadRequestError, NotFoundError } from './classification-service';
import type { Database } from './db';
import { createDownloadsDb } from './downloads-db';
import { errText } from './held-files';
import { heldFor, libraryInfo, pageLog, queueStatus } from './title-page';
import type { WritesOn } from './writes';

/**
 * The movie page (Radarr's movie page inside Brigarr): one answer with everything the page shows, and the everyday
 * actions (monitor, Refresh & Scan, Search), each a Radarr write under Brigarr's rules. Nothing here deletes or renames.
 */

export type MovieArr = Pick<ArrWriter, 'movie' | 'movieHistory' | 'commandState' | 'setMovieMonitored' | 'startMovieCommand' | 'queue' | 'qualityProfiles'>;

export interface MovieServiceDeps {
  radarr: MovieArr;
  db: Database;
  writesOn: () => WritesOn;
  now?: () => Date;
}

export interface MovieService {
  get(id: number): Promise<MovieDetails>;
  history(id: number): Promise<ShowHistoryEvent[]>;
  monitor(id: number, body: MovieMonitorBody, who: AdminSession): Promise<void>;
  search(id: number, who: AdminSession): Promise<number>;
  refresh(id: number, who: AdminSession): Promise<number>;
  command(id: number, commandId: number): Promise<CommandState>;
}

const CANT_REACH = "Can't reach Radarr. Try again.";
const NOT_TAKEN = 'Radarr did not take it. Try again.';
const GONE = "This movie isn't in Radarr any more.";

export function createMovieService(deps: MovieServiceDeps): MovieService {
  const now = deps.now ?? (() => new Date());
  const downloads = createDownloadsDb(deps.db);
  const writeLog = pageLog(deps.db, now);

  async function get(id: number): Promise<MovieDetails> {
    let parts;
    try {
      const movie = await deps.radarr.movie(id);
      if (movie === null) throw new NotFoundError(GONE);
      const [queue, profiles] = await Promise.all([deps.radarr.queue(), deps.radarr.qualityProfiles()]);
      parts = { movie, queue: queue.filter((q) => q.titleId === id), profiles };
    } catch (e: unknown) {
      if (e instanceof NotFoundError) throw e;
      throw new ConflictError(CANT_REACH);
    }
    const { movie, queue, profiles } = parts;
    const held = heldFor(downloads, 'radarr', id, queue)[0];
    const download: EpisodeStatus = held ? { kind: 'held', heldJobId: held.jobId } : queue[0] ? queueStatus(queue[0]) : null;
    const { posterUrl, section } = libraryInfo(deps.db, `radarr:${id}`);
    return {
      id, title: movie.title, year: movie.year, status: movie.status, studio: movie.studio, runtimeMin: movie.runtimeMin,
      certification: movie.certification, overview: movie.overview, path: movie.path,
      qualityProfile: profiles.find((p) => p.id === movie.qualityProfileId)?.name ?? null, monitored: movie.monitored,
      sizeBytes: movie.sizeBytes, posterUrl, section, file: movie.file, download, writes: deps.writesOn().radarr,
    };
  }

  /** Runs one Radarr write; refused before Radarr when writes are off; a failure is logged and reported plainly. */
  async function run<T>(who: AdminSession, action: string, id: number, body: object, fn: () => Promise<T>, extra: (r: T) => object = () => ({})): Promise<T> {
    if (!deps.writesOn().radarr) throw new BadRequestError(WRITES_OFF);
    let r: T;
    try {
      r = await fn();
    } catch (e: unknown) {
      writeLog(who, action, `radarr:${id}`, { ...body, failed: errText(e) });
      throw new ConflictError(NOT_TAKEN);
    }
    writeLog(who, action, `radarr:${id}`, { ...body, ...extra(r) });
    return r;
  }

  return {
    get,
    async history(id) {
      try {
        return await deps.radarr.movieHistory(id);
      } catch {
        throw new ConflictError(CANT_REACH);
      }
    },
    async monitor(id, body, who) {
      await run(who, 'movie.monitor', id, body, () => deps.radarr.setMovieMonitored(id, body.monitored));
    },
    search: (id, who) => run(who, 'movie.search', id, {}, () => deps.radarr.startMovieCommand({ name: 'MoviesSearch', movieIds: [id] }), (commandId) => ({ commandId })),
    refresh: (id, who) => run(who, 'movie.refresh', id, {}, () => deps.radarr.startMovieCommand({ name: 'RefreshMovie', movieIds: [id] }), (commandId) => ({ commandId })),
    async command(_id, commandId) {
      try {
        return await deps.radarr.commandState(commandId);
      } catch (e: unknown) {
        if (e instanceof Error && 'status' in e && (e as { status: unknown }).status === 404) throw new NotFoundError('No such search.');
        throw new ConflictError(CANT_REACH);
      }
    },
  };
}
