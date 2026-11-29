import type { LibraryItem } from '@brigarr/contracts';
import { ClientError, readOnlyFetch, readOnlyFetchBytes } from './http';
import {
  arrRequest, emptyToNull, hasPoster, languageNames, mapAll, textList, positiveOrNull, stripTrailingSlash,
  type ArrClientOptions, type ArrCommon, type Mapped,
} from './map-common';
import { driveFromPath, sectionFromRoot } from './paths';

interface SonarrSeries extends ArrCommon {
  tvdbId?: number | null;
  statistics?: { sizeOnDisk?: number | null; episodeFileCount?: number | null; episodeCount?: number | null } | null;
  seriesType?: string | null;
  network?: string | null;
}

const SERIES_TYPES = ['standard', 'anime', 'daily'] as const;
type SeriesType = (typeof SERIES_TYPES)[number];
const isSeriesType = (t: unknown): t is SeriesType => SERIES_TYPES.includes(t as SeriesType);

export function toSonarrItem(s: SonarrSeries): LibraryItem {
  const key = `sonarr:${s.id}`;
  const rootFolder = stripTrailingSlash(s.rootFolderPath);
  return {
    key,
    source: 'sonarr',
    sourceId: s.id,
    kind: 'show',
    title: s.title,
    sortTitle: emptyToNull(s.sortTitle) ?? s.title.toLowerCase(),
    year: positiveOrNull(s.year),
    tmdbId: positiveOrNull(s.tmdbId),
    tvdbId: positiveOrNull(s.tvdbId),
    path: s.path,
    rootFolder,
    drive: driveFromPath(s.path),
    section: sectionFromRoot(rootFolder, 'show'),
    certification: emptyToNull(s.certification),
    genres: textList(s.genres),
    originalLanguage: emptyToNull(s.originalLanguage?.name),
    sizeOnDisk: s.statistics?.sizeOnDisk ?? 0,
    hasFiles: (s.statistics?.episodeFileCount ?? 0) > 0,
    posterUrl: hasPoster(s.images) ? `/api/poster/${key}` : null,
    keywords: [],
    seriesType: isSeriesType(s.seriesType) ? s.seriesType : null,
    network: emptyToNull(s.network),
    runtime: positiveOrNull(s.runtime),
    episodeCount: typeof s.statistics?.episodeCount === 'number' ? s.statistics.episodeCount : null,
    audioLanguages: null,
  };
}

/** Read-only Sonarr v4 client. */
export class SonarrClient {
  constructor(private readonly opts: ArrClientOptions) {}

  private req(path: string) {
    return arrRequest('sonarr', this.opts, path);
  }

  async getSeries(): Promise<Mapped> {
    return mapAll('sonarr', await readOnlyFetch(this.req('/api/v3/series')), toSonarrItem);
  }

  /** One list of audio language names per episode file (without 'Unknown'). */
  async getEpisodeFileLanguages(seriesId: number): Promise<string[][]> {
    const data = await readOnlyFetch(this.req(`/api/v3/episodefile?seriesId=${seriesId}`));
    if (!Array.isArray(data)) throw new ClientError('sonarr', 'invalid JSON');
    return data.map((f: { languages?: Array<{ name?: string | null }> | null }) => languageNames(f?.languages));
  }

  getPoster(id: number): Promise<{ contentType: string; body: Uint8Array }> {
    return readOnlyFetchBytes(this.req(`/api/v3/mediacover/${id}/poster-500.jpg`));
  }
}
