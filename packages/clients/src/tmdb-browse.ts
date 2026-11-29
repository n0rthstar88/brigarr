import { readOnlyFetch, readOnlyFetchBytes, type ReadOnlyFetchOptions } from './http';
import { usMovieCertification, usShowRating, type MovieBody, type ShowBody } from './tmdb';

/** TMDB lists, search, details and images for the guest app. GET only; never asks for adult titles. */

export type BrowseKind = 'movie' | 'show';
export interface BrowseCard { kind: BrowseKind; tmdbId: number; title: string; year: number | null; posterPath: string | null; adult: boolean }
export interface BrowseDetails extends BrowseCard {
  backdropPath: string | null; overview: string; rating: string | null; runtimeMin: number | null; seasons: number | null; genres: string[];
  cast: { personId: number; name: string; character: string | null; profilePath: string | null }[];
  similar: BrowseCard[];
  trailerKey: string | null;
  seasonNumbers: number[];
}
export interface BrowsePerson { personId: number; name: string; profilePath: string | null; bio: string; credits: BrowseCard[] }
export interface BrowsePage { cards: BrowseCard[]; totalPages: number }

export const IMAGE_SIZES: ReadonlySet<string> = new Set(['w185', 'w342', 'w1280']);
export const IMAGE_FILE = /^\/[A-Za-z0-9]{10,64}\.(jpg|png)$/;

type Obj = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const yearOf = (d: unknown): number | null => { const m = /^(\d{4})-/.exec(typeof d === 'string' ? d : ''); return m ? Number(m[1]) : null; };
const tmdbPath = (kind: BrowseKind): string => (kind === 'movie' ? 'movie' : 'tv');

function card(o: Obj, fallback?: BrowseKind): BrowseCard | null {
  const mt = o.media_type ?? (fallback === 'movie' ? 'movie' : fallback === 'show' ? 'tv' : undefined);
  if (mt !== 'movie' && mt !== 'tv') return null;
  const id = num(o.id);
  if (id === null) return null;
  const kind: BrowseKind = mt === 'movie' ? 'movie' : 'show';
  return {
    kind, tmdbId: id, title: str(kind === 'movie' ? o.title : o.name) ?? '',
    year: yearOf(kind === 'movie' ? o.release_date : o.first_air_date),
    posterPath: str(o.poster_path), adult: o.adult === true,
  };
}

export class TmdbBrowse {
  constructor(private readonly opts: { token: string; fetchImpl?: typeof fetch; baseUrl?: string }) {}

  private req(path: string, params: Record<string, string | number> = {}): ReadOnlyFetchOptions {
    const qs = new URLSearchParams({ include_adult: 'false', language: 'en-US', ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])) });
    return {
      app: 'tmdb', baseUrl: this.opts.baseUrl ?? 'https://api.themoviedb.org/3', path: `${path}?${qs}`,
      headers: { Authorization: `Bearer ${this.opts.token}` }, secrets: [this.opts.token], fetchImpl: this.opts.fetchImpl,
    };
  }

  private async page(path: string, params: Record<string, string | number>, kind?: BrowseKind): Promise<BrowsePage> {
    const b = (await readOnlyFetch(this.req(path, params))) as { results?: Obj[]; total_pages?: unknown };
    return { cards: (b.results ?? []).map((r) => card(r, kind)).filter((c): c is BrowseCard => c !== null), totalPages: num(b.total_pages) ?? 1 };
  }

  trending(page = 1): Promise<BrowsePage> { return this.page('/trending/all/week', { page }); }
  popular(kind: BrowseKind, page = 1): Promise<BrowsePage> { return this.page(`/${tmdbPath(kind)}/popular`, { page }, kind); }
  upcoming(page = 1): Promise<BrowsePage> { return this.page('/movie/upcoming', { page, region: 'US' }, 'movie'); }

  discover(kind: BrowseKind, f: { genres?: number[]; originalLanguage?: string }, page = 1): Promise<BrowsePage> {
    return this.page(`/discover/${tmdbPath(kind)}`, {
      page, sort_by: 'popularity.desc',
      ...(f.genres?.length ? { with_genres: f.genres.join(',') } : {}),
      ...(f.originalLanguage ? { with_original_language: f.originalLanguage } : {}),
    }, kind);
  }

  async search(q: string, page = 1): Promise<BrowseCard[]> {
    return (await this.page('/search/multi', { query: q, page })).cards;
  }

  async details(kind: BrowseKind, id: number): Promise<BrowseDetails> {
    const extra = kind === 'movie' ? 'credits,recommendations,videos,release_dates' : 'credits,recommendations,videos,content_ratings';
    const b = (await readOnlyFetch(this.req(`/${tmdbPath(kind)}/${id}`, { append_to_response: extra }))) as Obj;
    const base = card({ ...b, media_type: kind === 'movie' ? 'movie' : 'tv' })!;
    const videos = ((b.videos as Obj | undefined)?.results as Obj[] | undefined) ?? [];
    const trailer = videos.find((v) => v.site === 'YouTube' && v.type === 'Trailer') ?? videos.find((v) => v.site === 'YouTube');
    const runtime = kind === 'movie' ? num(b.runtime) : num(((b.episode_run_time as unknown[]) ?? [])[0]);
    return {
      ...base,
      backdropPath: str(b.backdrop_path), overview: str(b.overview) ?? '',
      rating: kind === 'movie' ? usMovieCertification(b as MovieBody) : usShowRating(b as ShowBody),
      runtimeMin: runtime, seasons: kind === 'show' ? num(b.number_of_seasons) : null,
      genres: ((b.genres as Obj[] | undefined) ?? []).map((g) => str(g.name)).filter((x): x is string => x !== null),
      cast: (((b.credits as Obj | undefined)?.cast as Obj[] | undefined) ?? []).slice(0, 20)
        .filter((c) => num(c.id) !== null && str(c.name) !== null)
        .map((c) => ({ personId: c.id as number, name: c.name as string, character: str(c.character), profilePath: str(c.profile_path) })),
      similar: ((((b.recommendations as Obj | undefined)?.results as Obj[] | undefined) ?? []).map((r) => card(r, kind)).filter((c): c is BrowseCard => c !== null)),
      seasonNumbers: kind === 'show' ? ((b.seasons as Obj[] | undefined) ?? []).map((x) => num(x.season_number)).filter((n): n is number => n !== null && n > 0).sort((x, y) => x - y) : [],
      trailerKey: trailer && typeof trailer.key === 'string' && /^[A-Za-z0-9_-]{6,20}$/.test(trailer.key) ? trailer.key : null,
    };
  }

  async person(id: number): Promise<BrowsePerson> {
    const b = (await readOnlyFetch(this.req(`/person/${id}`, { append_to_response: 'combined_credits' }))) as Obj;
    const credits = (((b.combined_credits as Obj | undefined)?.cast as Obj[] | undefined) ?? []).map((r) => card(r)).filter((c): c is BrowseCard => c !== null);
    const seen = new Set<string>();
    return {
      personId: id, name: str(b.name) ?? '', profilePath: str(b.profile_path), bio: str(b.biography) ?? '',
      credits: credits.filter((c) => { const k = `${c.kind}:${c.tmdbId}`; if (seen.has(k)) return false; seen.add(k); return true; }),
    };
  }

  /** The TMDB show id for a TVDB id (Jellyfin series matched only by TVDB). */
  async findByTvdb(tvdbId: number): Promise<number | null> {
    const b = (await readOnlyFetch(this.req(`/find/${tvdbId}`, { external_source: 'tvdb_id' }))) as { tv_results?: Obj[] };
    return num(b.tv_results?.[0]?.id);
  }

  /** US certification (movie) or US TV rating (show); null when TMDB has none. */
  async rating(kind: BrowseKind, id: number): Promise<string | null> {
    if (kind === 'movie') return usMovieCertification({ release_dates: (await readOnlyFetch(this.req(`/movie/${id}/release_dates`))) as MovieBody['release_dates'] });
    return usShowRating({ content_ratings: (await readOnlyFetch(this.req(`/tv/${id}/content_ratings`))) as ShowBody['content_ratings'] });
  }

  /** A TMDB image at one of the fixed sizes; anything else is refused before any request. */
  async image(size: string, file: string): Promise<{ contentType: string; body: Uint8Array }> {
    if (!IMAGE_SIZES.has(size) || !IMAGE_FILE.test(file)) throw new Error('tmdb image: not allowed');
    return readOnlyFetchBytes({ app: 'tmdb', baseUrl: 'https://image.tmdb.org', path: `/t/p/${size}${file}`, headers: {}, secrets: [], fetchImpl: this.opts.fetchImpl });
  }
}
