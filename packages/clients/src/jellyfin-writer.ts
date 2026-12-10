// Writer for the MANAGED (offline test) Jellyfin only; callers pass allowedHosts so it can never write to the real one.
// Checked against the real Jellyfin 12.4.0 OpenAPI (GET only): every endpoint, query name and body schema in the brief
// exists as written. One difference: GET /Items/{itemId} answers 400 without `userId` in 12.4.0, so setTags() reads the
// item as the first user from GET /Users (the DTO is the same for any user; UserData is posted back unchanged).
import { ClientError, readOnlyFetch, writeFetch } from './http';
import type { JellyfinClientOptions } from './jellyfin';

export interface JellyfinWriterOptions extends JellyfinClientOptions {
  allowedHosts: ReadonlySet<string>;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface JfLibrary { name: string; itemId: string; collectionType: string | null; paths: string[] }
export interface JfUser { id: string; name: string }
/** A movie or series as Jellyfin shows it (phase 5 problems check). Movie paths are the file, series paths the folder. */
export interface JfLibraryItem { id: string; type: 'Movie' | 'Series'; name: string; path: string | null; tmdbId: number | null; tvdbId: number | null }
export interface JfWatchEntry {
  userId: string;
  itemId: string;
  type: 'Movie' | 'Episode';
  tmdbId: number | null;
  tvdbSeriesId: number | null;
  season: number | null;
  episode: number | null;
  path: string | null;
  played: boolean;
  playCount: number;
  positionTicks: number;
  favorite: boolean;
  lastPlayed: string | null;
}
export interface JfItem {
  itemId: string;
  type: 'Movie' | 'Episode';
  tmdbId: number | null;
  tvdbSeriesId: number | null;
  season: number | null;
  episode: number | null;
  path: string | null;
}
export type JfUserData = Pick<JfWatchEntry, 'played' | 'playCount' | 'positionTicks' | 'favorite' | 'lastPlayed'>;

type Ids = Record<string, string | null | undefined> | null | undefined;
interface RawItem {
  Id: string;
  Type?: string;
  Name?: string | null;
  Path?: string | null;
  SeriesId?: string | null;
  ParentIndexNumber?: number | null;
  IndexNumber?: number | null;
  ProviderIds?: Ids;
  UserData?: { Played?: boolean; PlayCount?: number; PlaybackPositionTicks?: number; IsFavorite?: boolean; LastPlayedDate?: string | null } | null;
}
interface ItemPage { Items?: RawItem[] | null; TotalRecordCount?: number | null }
interface RawTask {
  Key?: string;
  State?: string;
  LastExecutionResult?: { Status?: string; EndTimeUtc?: string | null } | null;
}

// Every movie query sends CollapseBoxSetItems=false: without it Jellyfin leaves out movies that sit in a collection.
const PAGE = 500;
const q = encodeURIComponent;
/** 8c: adding a library can take Jellyfin minutes (8b live run hit the usual 60 s). */
const ADD_LIBRARY_TIMEOUT_MS = 300_000;

const idOf = (ids: Ids, name: string): number | null => {
  const n = Number(ids?.[name]);
  return Number.isInteger(n) && n > 0 ? n : null;
};

function asArray<T>(v: unknown): T[] {
  if (!Array.isArray(v)) throw new ClientError('jellyfin', 'invalid JSON');
  return v as T[];
}

export class JellyfinWriter {
  private readonly pollMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readerId: string | null = null;

  constructor(private readonly opts: JellyfinWriterOptions) {
    this.pollMs = opts.pollMs ?? 2_000;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  private req(path: string) {
    return {
      app: 'jellyfin' as const,
      baseUrl: this.opts.baseUrl,
      path,
      // Jellyfin 12 only accepts the MediaBrowser Authorization header (X-Emby-Token is gone).
      headers: { Authorization: `MediaBrowser Token="${this.opts.apiKey}"` },
      secrets: [this.opts.apiKey],
      fetchImpl: this.opts.fetchImpl,
    };
  }

  private get(path: string): Promise<unknown> {
    return readOnlyFetch(this.req(path));
  }

  private write(method: 'POST' | 'DELETE', path: string, body?: unknown, timeoutMs?: number): Promise<unknown> {
    return writeFetch({ ...this.req(path), method, body, allowedHosts: this.opts.allowedHosts, ...(timeoutMs ? { timeoutMs } : {}) });
  }

  async libraries(): Promise<JfLibrary[]> {
    const raw = asArray<{ Name: string; ItemId: string; CollectionType?: string | null; Locations?: string[] | null }>(
      await this.get('/Library/VirtualFolders'),
    );
    return raw.map((f) => ({ name: f.Name, itemId: f.ItemId, collectionType: f.CollectionType ?? null, paths: f.Locations ?? [] }));
  }

  async itemCount(libraryItemId: string): Promise<number> {
    const page = (await this.get(
      `/Items?ParentId=${q(libraryItemId)}&Recursive=true&IncludeItemTypes=Movie,Episode&CollapseBoxSetItems=false&Limit=0`,
    )) as ItemPage;
    const n = page.TotalRecordCount;
    if (typeof n !== 'number' || !Number.isFinite(n)) throw new ClientError('jellyfin', 'invalid JSON');
    return n;
  }

  async addLibrary(name: string, collectionType: 'movies' | 'tvshows', paths: string[]): Promise<void> {
    await this.write(
      'POST',
      `/Library/VirtualFolders?name=${q(name)}&collectionType=${collectionType}&refreshLibrary=false`,
      { LibraryOptions: { PathInfos: paths.map((Path) => ({ Path })), MetadataSavers: [], SaveLocalMetadata: false } },
      ADD_LIBRARY_TIMEOUT_MS, // 8b live run: adding a library took Jellyfin longer than the usual 60 s
    );
  }

  async addLibraryPath(name: string, path: string): Promise<void> {
    await this.write('POST', '/Library/VirtualFolders/Paths?refreshLibrary=false', { Name: name, PathInfo: { Path: path } });
  }

  /** Removes a library only while it holds no items; the check is here so no caller can skip it. */
  async removeLibrary(name: string, libraryItemId: string): Promise<void> {
    const found = (await this.libraries()).some((l) => l.name === name && l.itemId === libraryItemId);
    if (!found) throw new ClientError('jellyfin', 'library not found');
    if ((await this.itemCount(libraryItemId)) > 0) throw new ClientError('jellyfin', 'library is not empty');
    await this.write('DELETE', `/Library/VirtualFolders?name=${q(name)}&refreshLibrary=false`);
  }

  private async scanTask(): Promise<RawTask | undefined> {
    return asArray<RawTask>(await this.get('/ScheduledTasks?isHidden=false')).find((t) => t.Key === 'RefreshLibrary');
  }

  async scan(timeoutMs = 1_800_000): Promise<void> {
    const before = (await this.scanTask())?.LastExecutionResult?.EndTimeUtc ?? null;
    await this.write('POST', '/Library/Refresh');
    let sawRunning = false;
    for (let waited = 0; waited <= timeoutMs; waited += this.pollMs) {
      await this.sleep(this.pollMs);
      const t = await this.scanTask();
      if (!t) continue;
      if (t.State === 'Running') sawRunning = true;
      const end = t.LastExecutionResult?.EndTimeUtc ?? null;
      if (t.State === 'Idle' && (sawRunning || end !== before)) {
        if (t.LastExecutionResult?.Status === 'Failed') throw new ClientError('jellyfin', 'library scan failed');
        return;
      }
    }
    throw new ClientError('jellyfin', 'library scan timed out');
  }

  async users(): Promise<JfUser[]> {
    return asArray<{ Id: string; Name: string }>(await this.get('/Users')).map((u) => ({ id: u.Id, name: u.Name }));
  }

  private async seriesTvdb(): Promise<Map<string, number | null>> {
    const page = (await this.get('/Items?Recursive=true&IncludeItemTypes=Series&Fields=ProviderIds')) as ItemPage;
    return new Map((page.Items ?? []).map((s) => [s.Id, idOf(s.ProviderIds, 'Tvdb')]));
  }

  async watchEntries(
    userId: string,
    filter: { movieTmdbIds: Set<number>; showTvdbIds: Set<number> },
  ): Promise<JfWatchEntry[]> {
    const seriesTvdb = await this.seriesTvdb();
    const out: JfWatchEntry[] = [];
    for (let start = 0; ; start += PAGE) {
      const page = (await this.get(
        `/Items?userId=${q(userId)}&Recursive=true&IncludeItemTypes=Movie,Episode&Fields=ProviderIds,Path&CollapseBoxSetItems=false` +
          `&EnableUserData=true&StartIndex=${start}&Limit=${PAGE}`,
      )) as ItemPage;
      const items = page.Items ?? [];
      for (const item of items) {
        const d = item.UserData ?? {};
        const played = d.Played === true;
        const playCount = d.PlayCount ?? 0;
        const positionTicks = d.PlaybackPositionTicks ?? 0;
        const favorite = d.IsFavorite === true;
        if (!played && playCount <= 0 && positionTicks <= 0 && !favorite) continue;
        const common = { userId, itemId: item.Id, path: item.Path ?? null, played, playCount, positionTicks, favorite, lastPlayed: d.LastPlayedDate ?? null };
        if (item.Type === 'Episode') {
          const tvdb = item.SeriesId ? seriesTvdb.get(item.SeriesId) ?? null : null;
          if (tvdb === null || !filter.showTvdbIds.has(tvdb)) continue;
          out.push({
            ...common, type: 'Episode', tmdbId: null, tvdbSeriesId: tvdb,
            season: typeof item.ParentIndexNumber === 'number' ? item.ParentIndexNumber : null,
            episode: typeof item.IndexNumber === 'number' ? item.IndexNumber : null,
          });
        } else if (item.Type === 'Movie') {
          const tmdb = idOf(item.ProviderIds, 'Tmdb');
          if (tmdb === null || !filter.movieTmdbIds.has(tmdb)) continue;
          out.push({ ...common, type: 'Movie', tmdbId: tmdb, tvdbSeriesId: null, season: null, episode: null });
        }
      }
      if (items.length === 0 || start + PAGE >= (page.TotalRecordCount ?? 0)) break;
    }
    return out;
  }

  /** Movies and episodes of the given titles, watched or not (GET only). */
  async findItems(filter: { movieTmdbIds: Set<number>; showTvdbIds: Set<number> }): Promise<JfItem[]> {
    const seriesTvdb = await this.seriesTvdb();
    const out: JfItem[] = [];
    for (let start = 0; ; start += PAGE) {
      const page = (await this.get(
        `/Items?Recursive=true&IncludeItemTypes=Movie,Episode&Fields=ProviderIds,Path&CollapseBoxSetItems=false&StartIndex=${start}&Limit=${PAGE}`,
      )) as ItemPage;
      const items = page.Items ?? [];
      for (const item of items) {
        const path = item.Path ?? null;
        if (item.Type === 'Episode') {
          const tvdb = item.SeriesId ? seriesTvdb.get(item.SeriesId) ?? null : null;
          if (tvdb === null || !filter.showTvdbIds.has(tvdb)) continue;
          out.push({
            itemId: item.Id, type: 'Episode', tmdbId: null, tvdbSeriesId: tvdb, path,
            season: typeof item.ParentIndexNumber === 'number' ? item.ParentIndexNumber : null,
            episode: typeof item.IndexNumber === 'number' ? item.IndexNumber : null,
          });
        } else if (item.Type === 'Movie') {
          const tmdb = idOf(item.ProviderIds, 'Tmdb');
          if (tmdb === null || !filter.movieTmdbIds.has(tmdb)) continue;
          out.push({ itemId: item.Id, type: 'Movie', tmdbId: tmdb, tvdbSeriesId: null, season: null, episode: null, path });
        }
      }
      if (items.length === 0 || start + PAGE >= (page.TotalRecordCount ?? 0)) break;
    }
    return out;
  }

  async setUserData(userId: string, itemId: string, d: JfUserData): Promise<void> {
    await this.write('POST', `/UserItems/${q(itemId)}/UserData?userId=${q(userId)}`, {
      Played: d.played,
      PlayCount: d.playCount,
      PlaybackPositionTicks: d.positionTicks,
      IsFavorite: d.favorite,
      LastPlayedDate: d.lastPlayed,
    });
  }

  /** Replaces the item's tags with (existing tags `keep` accepts) + `add`. Returns false, writing nothing, if that changes nothing. */
  async setTags(itemId: string, keep: (tag: string) => boolean, add: string[]): Promise<boolean> {
    if (this.readerId === null) {
      const first = (await this.users())[0];
      if (!first) throw new ClientError('jellyfin', 'no users');
      this.readerId = first.id;
    }
    const raw = await this.get(`/Items/${q(itemId)}?userId=${q(this.readerId)}`);
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new ClientError('jellyfin', 'invalid JSON');
    const dto = raw as Record<string, unknown> & { Tags?: string[] | null };
    const old = dto.Tags ?? [];
    const next = [...new Set([...old.filter(keep), ...add])].sort();
    if (next.length === old.length && [...old].sort().every((t, i) => t === next[i])) return false;
    await this.write('POST', `/Items/${q(itemId)}`, { ...dto, Tags: next });
    return true;
  }

  async itemsByProvider(): Promise<{ movies: Map<number, string>; series: Map<number, string> }> {
    const page = (await this.get('/Items?Recursive=true&IncludeItemTypes=Movie,Series&Fields=ProviderIds&CollapseBoxSetItems=false')) as ItemPage;
    const movies = new Map<number, string>();
    const series = new Map<number, string>();
    for (const i of page.Items ?? []) {
      const id = idOf(i.ProviderIds, i.Type === 'Series' ? 'Tvdb' : 'Tmdb');
      if (id !== null) (i.Type === 'Series' ? series : movies).set(id, i.Id);
    }
    return { movies, series };
  }

  /** Every movie and series, collection members included (CollapseBoxSetItems=false, or they are hidden). */
  async items(): Promise<JfLibraryItem[]> {
    const page = (await this.get('/Items?Recursive=true&IncludeItemTypes=Movie,Series&Fields=ProviderIds,Path&CollapseBoxSetItems=false')) as ItemPage;
    const out: JfLibraryItem[] = [];
    for (const i of page.Items ?? []) {
      if (i.Type !== 'Movie' && i.Type !== 'Series') continue;
      out.push({
        id: i.Id, type: i.Type, name: typeof i.Name === 'string' ? i.Name : '', path: typeof i.Path === 'string' ? i.Path : null,
        tmdbId: idOf(i.ProviderIds, 'Tmdb'), tvdbId: idOf(i.ProviderIds, 'Tvdb'),
      });
    }
    return out;
  }

  /** Full metadata refresh of one item. Never Jellyfin's item delete: that deletes media (2026-11-17). */
  async refreshItem(id: string): Promise<void> {
    await this.write('POST', `/Items/${q(id)}/Refresh?metadataRefreshMode=FullRefresh&imageRefreshMode=Default&replaceAllMetadata=true&replaceAllImages=false`);
  }

  /** Re-identifies an item by provider id (needs Jellyfin's internet metadata; jellyfin-test is offline, so unproven there).
   *  Applies the hit that carries the wanted id (not merely the first), and replaces the images: the wrong poster goes too. */
  async reidentify(id: string, type: 'Movie' | 'Series', ids: { tmdb?: number; tvdb?: number }): Promise<void> {
    const providerIds: Record<string, string> = {};
    if (ids.tmdb) providerIds.Tmdb = String(ids.tmdb);
    if (ids.tvdb) providerIds.Tvdb = String(ids.tvdb);
    const hits = await this.write('POST', `/Items/RemoteSearch/${type}`, { ItemId: id, SearchInfo: { ProviderIds: providerIds } });
    const has = (h: unknown) => {
      const p = (h && typeof h === 'object' ? (h as { ProviderIds?: Record<string, unknown> }).ProviderIds : undefined) ?? {};
      return Object.entries(providerIds).some(([k, v]) => String(p[k] ?? '') === v);
    };
    const hit = Array.isArray(hits) ? hits.find(has) : undefined;
    if (!hit || typeof hit !== 'object') throw new ClientError('jellyfin', 're-identify found nothing with that id');
    await this.write('POST', `/Items/RemoteSearch/Apply/${q(id)}?replaceAllImages=true`, hit);
  }

}
