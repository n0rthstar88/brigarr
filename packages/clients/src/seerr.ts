import { ClientError, readOnlyFetch, writeFetch } from './http';

/** One Sonarr/Radarr server as Seerr knows it: the folder fields Brigarr keeps in line with its sections. */
export interface SeerrServer { id: number; name: string; is4k: boolean; activeDirectory: string; activeAnimeDirectory?: string | null }
export type SeerrApp = 'sonarr' | 'radarr';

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
