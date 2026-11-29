import type { JellyfinUserAudit, WatchHistoryCount, WatchHistoryUnmatched } from '@brigarr/contracts';
import { readOnlyFetch, type ReadOnlyFetchOptions } from './http';

interface JellyfinUser {
  Id: string;
  Name: string;
  LastActivityDate?: string | null;
  Policy?: {
    IsAdministrator?: boolean;
    IsDisabled?: boolean;
    IsHidden?: boolean;
    EnableAllFolders?: boolean;
    EnabledFolders?: string[] | null;
    MaxParentalRating?: number | null;
  } | null;
}

interface VirtualFolder {
  Name: string;
  ItemId: string;
}

interface ItemPage<T> {
  Items?: T[] | null;
  TotalRecordCount?: number | null;
}

interface WatchItem {
  Type?: string;
  SeriesId?: string | null;
  ParentIndexNumber?: number | null;
  IndexNumber?: number | null;
  ProviderIds?: Record<string, string | null | undefined> | null;
  UserData?: { Played?: boolean; PlayCount?: number; PlaybackPositionTicks?: number; IsFavorite?: boolean } | null;
}

const idOf = (ids: WatchItem['ProviderIds'], name: string): number | null => {
  const n = Number(ids?.[name]);
  return Number.isInteger(n) && n > 0 ? n : null;
};

export interface JellyfinClientOptions {
  baseUrl: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
}

/** Read-only Jellyfin client. Needs an admin API key for the user list. */
export class JellyfinClient {
  constructor(private readonly opts: JellyfinClientOptions) {}

  private req(path: string): ReadOnlyFetchOptions {
    return {
      app: 'jellyfin',
      baseUrl: this.opts.baseUrl,
      path,
      // Jellyfin 12 only accepts the MediaBrowser Authorization header (X-Emby-Token is gone).
      headers: { Authorization: `MediaBrowser Token="${this.opts.apiKey}"` },
      secrets: [this.opts.apiKey],
      fetchImpl: this.opts.fetchImpl,
    };
  }

  /** Phase 7b: is Jellyfin answering? Throws when not. Phase 8c: answers with its version. */
  async ping(): Promise<string | null> {
    const info = await readOnlyFetch(this.req('/System/Info'));
    const v = info && typeof info === 'object' ? (info as { Version?: unknown }).Version : undefined;
    return typeof v === 'string' ? v : null;
  }

  async auditUsers(): Promise<JellyfinUserAudit[]> {
    const [users, folders] = (await Promise.all([
      readOnlyFetch(this.req('/Users')),
      readOnlyFetch(this.req('/Library/VirtualFolders')),
    ])) as [JellyfinUser[], VirtualFolder[]];
    const names = new Map(folders.map((f) => [f.ItemId, f.Name]));
    return users
      .map((u): JellyfinUserAudit => {
        const p = u.Policy ?? {};
        return {
          id: u.Id,
          name: u.Name,
          isAdmin: p.IsAdministrator === true,
          isDisabled: p.IsDisabled === true,
          isHidden: p.IsHidden === true,
          allLibraries: p.EnableAllFolders === true,
          libraries: (p.EnabledFolders ?? []).map((id) => names.get(id) ?? `unknown:${id}`),
          maxParentalRating: typeof p.MaxParentalRating === 'number' ? p.MaxParentalRating : null,
          lastActivity: u.LastActivityDate ?? null,
        };
      })
      .sort((a, b) => Number(b.isAdmin) - Number(a.isAdmin) || a.name.localeCompare(b.name));
  }

  /**
   * Counts every user's watch history (played, play count, resume point, favorite) and how much of it
   * matches library titles by TMDB/TVDB id. GET only; returns totals, never names or titles.
   */
  async countWatchHistory(
    known: { movieTmdbIds: Set<number>; showTvdbIds: Set<number> },
    pageSize = 500,
  ): Promise<WatchHistoryCount> {
    const [users, series] = (await Promise.all([
      readOnlyFetch(this.req('/Users')),
      readOnlyFetch(this.req('/Items?Recursive=true&IncludeItemTypes=Series&Fields=ProviderIds')),
    ])) as [JellyfinUser[], ItemPage<{ Id: string; ProviderIds?: WatchItem['ProviderIds'] }>];
    const seriesTvdb = new Map((series.Items ?? []).map((s) => [s.Id, idOf(s.ProviderIds, 'Tvdb')]));
    const unmatched: Record<WatchHistoryUnmatched, number> = { 'no-provider-id': 0, 'not-in-library': 0, 'no-episode-number': 0 };
    const count: WatchHistoryCount = { users: users.length, entries: 0, played: 0, resume: 0, favorites: 0, matched: 0, unmatched };

    const reason = (item: WatchItem): WatchHistoryUnmatched | null => {
      if (item.Type === 'Episode') {
        const tvdb = item.SeriesId ? seriesTvdb.get(item.SeriesId) ?? null : null;
        if (tvdb === null) return 'no-provider-id';
        if (!known.showTvdbIds.has(tvdb)) return 'not-in-library';
        return typeof item.ParentIndexNumber === 'number' && typeof item.IndexNumber === 'number' ? null : 'no-episode-number';
      }
      const tmdb = idOf(item.ProviderIds, 'Tmdb');
      if (tmdb === null) return 'no-provider-id';
      return known.movieTmdbIds.has(tmdb) ? null : 'not-in-library';
    };

    for (const user of users) {
      for (let start = 0; ; start += pageSize) {
        const page = (await readOnlyFetch(this.req(
          `/Items?userId=${encodeURIComponent(user.Id)}&Recursive=true&IncludeItemTypes=Movie,Episode&Fields=ProviderIds` +
            `&EnableUserData=true&CollapseBoxSetItems=false&StartIndex=${start}&Limit=${pageSize}`,
        ))) as ItemPage<WatchItem>;
        const items = page.Items ?? [];
        for (const item of items) {
          const d = item.UserData ?? {};
          const played = d.Played === true || (d.PlayCount ?? 0) > 0;
          const resume = (d.PlaybackPositionTicks ?? 0) > 0;
          const favorite = d.IsFavorite === true;
          if (!played && !resume && !favorite) continue;
          count.entries++;
          if (d.Played === true) count.played++;
          if (resume) count.resume++;
          if (favorite) count.favorites++;
          const why = reason(item);
          if (why) unmatched[why]++;
          else count.matched++;
        }
        if (items.length === 0 || start + pageSize >= (page.TotalRecordCount ?? 0)) break;
      }
    }
    return count;
  }
}
