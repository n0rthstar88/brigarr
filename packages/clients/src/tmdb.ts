import type { TmdbFacts } from '@brigarr/contracts';
import { readOnlyFetch, type ReadOnlyFetchOptions } from './http';

export interface TmdbClientOptions {
  /** TMDB "API Read Access Token" (v4 bearer token). */
  token: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

interface Named { name?: unknown }
interface Keyword { id?: unknown; name?: unknown }
export interface Common {
  origin_country?: unknown;
  production_countries?: Array<{ iso_3166_1?: unknown }> | null;
  genres?: Named[] | null;
}
export interface MovieBody extends Common {
  release_dates?: { results?: Array<{ iso_3166_1?: unknown; release_dates?: Array<{ certification?: unknown; type?: unknown }> }> } | null;
  keywords?: { keywords?: Keyword[] | null } | null;
}
export interface ShowBody extends Common {
  content_ratings?: { results?: Array<{ iso_3166_1?: unknown; rating?: unknown }> } | null;
  keywords?: { results?: Keyword[] | null } | null;
}

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.map(text).filter((s): s is string => s !== null) : [];
}

function countries(b: Common): string[] {
  const origin = strings(b.origin_country);
  return origin.length ? origin : (b.production_countries ?? []).map((c) => text(c?.iso_3166_1)).filter((s): s is string => s !== null);
}

function keywords(list: Keyword[] | null | undefined): TmdbFacts['keywords'] {
  return (list ?? [])
    .filter((k) => typeof k?.id === 'number' && Number.isInteger(k.id) && text(k.name) !== null)
    .map((k) => ({ id: k.id as number, name: text(k.name)! }));
}

function genres(b: Common): string[] {
  return (b.genres ?? []).map((g) => text(g?.name)).filter((s): s is string => s !== null);
}

export function usMovieCertification(b: MovieBody): string | null {
  const us = (b.release_dates?.results ?? []).find((r) => r?.iso_3166_1 === 'US');
  const dates = us?.release_dates ?? [];
  const theatrical = dates.filter((d) => d?.type === 3).map((d) => text(d.certification)).find((c) => c !== null);
  return theatrical ?? dates.map((d) => text(d?.certification)).find((c) => c !== null) ?? null;
}

export function usShowRating(b: ShowBody): string | null {
  return text((b.content_ratings?.results ?? []).find((r) => r?.iso_3166_1 === 'US')?.rating);
}

/** Read-only TMDB client. Sends only TMDB ids; the token travels in the Authorization header. */
export class TmdbClient {
  constructor(private readonly opts: TmdbClientOptions) {}

  private req(path: string): ReadOnlyFetchOptions {
    return {
      app: 'tmdb',
      baseUrl: this.opts.baseUrl ?? 'https://api.themoviedb.org/3',
      path,
      headers: { Authorization: `Bearer ${this.opts.token}` },
      secrets: [this.opts.token],
      fetchImpl: this.opts.fetchImpl,
    };
  }

  /** Phase 8c: does TMDB answer with this token? (read-only; Settings → Connections) */
  async ping(): Promise<void> {
    await readOnlyFetch(this.req('/configuration'));
  }

  async getMovieFacts(tmdbId: number): Promise<TmdbFacts> {
    const b = (await readOnlyFetch(this.req(`/movie/${tmdbId}?append_to_response=release_dates,keywords&language=en-US`))) as MovieBody;
    return { usCertification: usMovieCertification(b), originCountries: countries(b), keywords: keywords(b.keywords?.keywords), genres: genres(b) };
  }

  /** The TVDB id of a TMDB show (Sonarr adds shows by TVDB id). */
  async tvdbFor(tmdbId: number): Promise<number | null> {
    const b = (await readOnlyFetch(this.req(`/tv/${tmdbId}/external_ids`))) as { tvdb_id?: unknown };
    return typeof b.tvdb_id === 'number' && b.tvdb_id > 0 ? b.tvdb_id : null;
  }

  async getShowFacts(tmdbId: number): Promise<TmdbFacts> {
    const b = (await readOnlyFetch(this.req(`/tv/${tmdbId}?append_to_response=content_ratings,keywords&language=en-US`))) as ShowBody;
    return { usCertification: usShowRating(b), originCountries: countries(b), keywords: keywords(b.keywords?.results), genres: genres(b) };
  }
}
