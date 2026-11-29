import type { LibraryItem } from '@brigarr/contracts';
import { readOnlyFetch, readOnlyFetchBytes } from './http';
import {
  arrRequest, emptyToNull, hasPoster, languageNames, mapAll, textList, positiveOrNull, stripTrailingSlash,
  type ArrClientOptions, type ArrCommon, type Mapped,
} from './map-common';
import { driveFromPath, sectionFromRoot } from './paths';

interface RadarrMovie extends ArrCommon {
  sizeOnDisk?: number | null;
  hasFile?: boolean | null;
  keywords?: string[] | null;
  movieFile?: { languages?: Array<{ name?: string | null }> | null } | null;
}

function audioOf(m: RadarrMovie): string[] | null {
  if (!m.movieFile) return null;
  const names = languageNames(m.movieFile.languages);
  return names.length ? names : null;
}

export function toRadarrItem(m: RadarrMovie): LibraryItem {
  const key = `radarr:${m.id}`;
  const rootFolder = stripTrailingSlash(m.rootFolderPath);
  return {
    key,
    source: 'radarr',
    sourceId: m.id,
    kind: 'movie',
    title: m.title,
    sortTitle: emptyToNull(m.sortTitle) ?? m.title.toLowerCase(),
    year: positiveOrNull(m.year),
    tmdbId: positiveOrNull(m.tmdbId),
    tvdbId: null,
    path: m.path,
    rootFolder,
    drive: driveFromPath(m.path),
    section: sectionFromRoot(rootFolder, 'movie'),
    certification: emptyToNull(m.certification),
    genres: textList(m.genres),
    originalLanguage: emptyToNull(m.originalLanguage?.name),
    sizeOnDisk: m.sizeOnDisk ?? 0,
    hasFiles: m.hasFile === true,
    posterUrl: hasPoster(m.images) ? `/api/poster/${key}` : null,
    keywords: textList(m.keywords),
    seriesType: null,
    network: null,
    runtime: positiveOrNull(m.runtime),
    episodeCount: null,
    audioLanguages: audioOf(m),
  };
}

/** Read-only Radarr v5 client. */
export class RadarrClient {
  constructor(private readonly opts: ArrClientOptions) {}

  async getMovies(): Promise<Mapped> {
    return mapAll('radarr', await readOnlyFetch(arrRequest('radarr', this.opts, '/api/v3/movie')), toRadarrItem);
  }

  getPoster(id: number): Promise<{ contentType: string; body: Uint8Array }> {
    return readOnlyFetchBytes(arrRequest('radarr', this.opts, `/api/v3/mediacover/${id}/poster-500.jpg`));
  }
}
