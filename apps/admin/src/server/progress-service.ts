import type { EpisodeStatus, EpisodeView, GuestEpisode, GuestProgress, MovieDetails, ShowDetails } from '@brigarr/contracts';
import { NotFoundError } from './classification-service';
import type { Database } from './db';

/**
 * What a guest may see of a title on the server, built from the admin's show and movie pages and trimmed to plain
 * states: no paths, plots, release names, groups or held reasons ("checking" is all a guest learns of a held copy).
 */

export interface ProgressServiceDeps {
  db: Database;
  shows: { get(id: number): Promise<ShowDetails> };
  movies: { get(id: number): Promise<MovieDetails> };
}

export interface ProgressService {
  /** null when the title isn't in the library (or the app no longer has it); throws when the app can't be reached. */
  progress(kind: 'movie' | 'show', tmdbId: number): Promise<GuestProgress | null>;
}

const busy = (s: EpisodeStatus): Pick<GuestEpisode, 'state' | 'percent'> | null =>
  !s ? null : s.kind === 'downloading' ? { state: 'downloading', percent: s.percent } : { state: 'checking', percent: null };

function episode(e: EpisodeView): GuestEpisode {
  const st = e.fileId !== null ? { state: 'ready' as const, percent: null } : busy(e.status) ?? { state: e.aired ? 'missing' as const : 'not-aired' as const, percent: null };
  return { episode: e.episode, title: e.title, airDate: e.airDate, ...st };
}

export function createProgressService(deps: ProgressServiceDeps): ProgressService {
  const find = deps.db.prepare("SELECT key FROM library_items WHERE source = ? AND json_extract(json, '$.tmdbId') = ? LIMIT 1");

  return {
    async progress(kind, tmdbId) {
      const row = find.get(kind === 'show' ? 'sonarr' : 'radarr', tmdbId) as { key: string } | undefined;
      const id = row ? Number(row.key.split(':')[1]) : NaN;
      if (!Number.isInteger(id) || id < 1) return null;
      try {
        if (kind === 'show') {
          const s = await deps.shows.get(id);
          return {
            kind: 'show',
            seasons: s.seasons.map((x) => ({ season: x.season, aired: x.aired, onDisk: x.onDisk, total: x.total, episodes: x.episodes.map(episode) })),
          };
        }
        const m = await deps.movies.get(id);
        if (m.file) return { kind: 'movie', state: 'ready', percent: null };
        const d = m.download;
        if (d?.kind === 'downloading') return { kind: 'movie', state: 'downloading', percent: d.percent };
        if (d) return { kind: 'movie', state: 'checking', percent: null };
        return { kind: 'movie', state: m.status === 'released' ? 'missing' : 'not-released', percent: null };
      } catch (e: unknown) {
        if (e instanceof NotFoundError) return null;
        throw e;
      }
    },
  };
}
