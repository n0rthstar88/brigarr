import { ClientError, readOnlyFetch, writeFetch } from './http';

/** One Sonarr/Radarr server as Seerr knows it: the folder fields Brigarr keeps in line with its sections. */
export interface SeerrServer { id: number; name: string; is4k: boolean; activeDirectory: string; activeAnimeDirectory?: string | null }
export type SeerrApp = 'sonarr' | 'radarr';

/** Phase 9: one Seerr request, as much of it as the import needs. */
export interface SeerrRequest {
  id: number; type: 'movie' | 'tv'; status: number; createdAt: string; seasons: number[];
  media: { tmdbId: number; tvdbId: number | null; status: number; externalServiceId: number | null };
  requestedBy: { jellyfinUserId: string | null; displayName: string };
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const yearOf = (v: unknown): number | null => (typeof v === 'string' && /^\d{4}/.test(v) ? Number(v.slice(0, 4)) : null);

export interface SeerrWriterOptions { baseUrl: string; apiKey: string; allowedHosts: ReadonlySet<string>; fetchImpl?: typeof fetch }

const asList = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => typeof x === 'object' && x !== null) : []);

/** Phase 8b: Seerr's default folders. Reads with the key header; the one write is a PUT of the whole server object read just before, minus its read-only id. */
export class SeerrWriter {
  constructor(private readonly o: SeerrWriterOptions) {}

  private base(path: string) {
    return { app: 'seerr' as const, baseUrl: this.o.baseUrl, path, headers: { 'X-Api-Key': this.o.apiKey }, secrets: [this.o.apiKey], fetchImpl: this.o.fetchImpl };
  }

  private async raw(app: SeerrApp): Promise<Record<string, unknown>[]> {
    return asList(await readOnlyFetch(this.base(`/api/v1/settings/${app}`)));
  }

  /** Phase 8c: Seerr's version (also a reachability check). */
  async version(): Promise<string | null> {
    const s = await readOnlyFetch(this.base('/api/v1/status'));
    const v = s && typeof s === 'object' ? (s as { version?: unknown }).version : undefined;
    return typeof v === 'string' ? v : null;
  }

  /** Phase 9: every request, oldest first, 100 per page. Rows without a usable TMDB id or type are dropped. */
  async requests(): Promise<SeerrRequest[]> {
    const out: SeerrRequest[] = [];
    for (let skip = 0; ; skip += 100) {
      const page = await readOnlyFetch(this.base(`/api/v1/request?take=100&skip=${skip}&filter=all&sort=added`));
      const rows = asList(page && typeof page === 'object' ? (page as { results?: unknown }).results : undefined);
      for (const r of rows) {
        const media = (r.media && typeof r.media === 'object' ? r.media : {}) as Record<string, unknown>;
        const by = (r.requestedBy && typeof r.requestedBy === 'object' ? r.requestedBy : {}) as Record<string, unknown>;
        const id = num(r.id); const tmdbId = num(media.tmdbId);
        if (id === null || tmdbId === null || (r.type !== 'movie' && r.type !== 'tv')) continue;
        out.push({
          id, type: r.type, status: num(r.status) ?? 0, createdAt: str(r.createdAt) ?? '', seasons: asList(r.seasons).flatMap((x) => (num(x.seasonNumber) === null ? [] : [num(x.seasonNumber)!])),
          media: { tmdbId, tvdbId: num(media.tvdbId), status: num(media.status) ?? 0, externalServiceId: num(media.externalServiceId) },
          requestedBy: { jellyfinUserId: str(by.jellyfinUserId), displayName: str(by.displayName) ?? '' },
        });
      }
      if (rows.length < 100) return out;
    }
  }

  /** Phase 9: a title's name and year from Seerr's own TMDB lookup; null when Seerr doesn't know it. */
  async titleOf(kind: 'movie' | 'tv', tmdbId: number): Promise<{ title: string; year: number | null } | null> {
    let d: unknown;
    try {
      d = await readOnlyFetch(this.base(`/api/v1/${kind}/${tmdbId}`));
    } catch {
      return null;
    }
    const o = (d && typeof d === 'object' ? d : {}) as Record<string, unknown>;
    const title = str(kind === 'movie' ? o.title : o.name);
    return title ? { title, year: yearOf(kind === 'movie' ? o.releaseDate : o.firstAirDate) } : null;
  }

  async servers(app: SeerrApp): Promise<SeerrServer[]> {
    return (await this.raw(app)).flatMap((s) => (typeof s.id === 'number' && typeof s.activeDirectory === 'string'
      ? [{
          id: s.id, name: typeof s.name === 'string' ? s.name : '', is4k: s.is4k === true, activeDirectory: s.activeDirectory,
          ...(app === 'sonarr' ? { activeAnimeDirectory: typeof s.activeAnimeDirectory === 'string' ? s.activeAnimeDirectory : null } : {}),
        }]
      : []));
  }

  async setFolders(app: SeerrApp, id: number, f: { activeDirectory: string; activeAnimeDirectory?: string }): Promise<void> {
    const server = (await this.raw(app)).find((s) => s.id === id);
    if (!server) throw new ClientError('seerr', `server ${id} not found`);
    // Seerr's OpenAPI check refuses the read-only `id` in a body (HTTP 400); it takes the id from the path.
    const { id: _id, ...rest } = server;
    const body = { ...rest, activeDirectory: f.activeDirectory, ...(f.activeAnimeDirectory !== undefined ? { activeAnimeDirectory: f.activeAnimeDirectory } : {}) };
    await writeFetch({ ...this.base(`/api/v1/settings/${app}/${id}`), method: 'PUT', body, allowedHosts: this.o.allowedHosts });
  }
}
