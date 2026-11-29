import { LEGACY_ANIME_LIBRARY, SECTION_APP, TargetSection, legacyAnimeRoot, rootPath, type Classification, type LibraryItem } from '@brigarr/contracts';
import type { ArrWriter, JellyfinWriter, SeerrWriter } from '@brigarr/clients';
import type { Database } from './db';
import { loadLayout, type FolderState } from './folders-plan';
import type { QualityState } from './quality-plan';
import type { TagState } from './tags-plan';
import type { WritesOn } from './writes';

type App = 'sonarr' | 'radarr';

export type ArrReadPort = Pick<ArrWriter,
  'rootFolders' | 'folderExists' | 'titlePaths' | 'titleProfiles' | 'titleTags' | 'tags'
  | 'qualityProfiles' | 'qualityProfileSchema' | 'customFormats'>;
export type JellyfinReadPort = Pick<JellyfinWriter, 'libraries' | 'itemCount' | 'itemsByProvider'>;

export interface StateDeps {
  sonarr: ArrReadPort;
  radarr: ArrReadPort;
  /** The managed Jellyfin only; null when there isn't one. */
  jellyfin: JellyfinReadPort | null;
  library: { allItems(): { items: LibraryItem[] } };
  classification: { all(): Map<string, Classification> };
  db: Database;
  /** Per app, whether its host is in WRITE_HOSTS. */
  writesOn: WritesOn;
  /** Phase 8b: Seerr, read for its default folders; missing/null = none. */
  seerr?: Pick<SeerrWriter, 'servers'> | null;
}

export interface JellyfinTarget { itemId: string; tags: string[] }

export function createStateService(deps: StateDeps) {
  const app = (a: App): ArrReadPort => deps[a];

  async function folders(): Promise<FolderState> {
    const layout = loadLayout(deps.db);
    const mountedList = await Promise.all(layout.drives.map(async (d) => [d, await deps.sonarr.folderExists(`/${d}/Media-Server`)] as const));
    const mounted = Object.fromEntries(mountedList);
    const checks: Record<App, Set<string>> = { sonarr: new Set(), radarr: new Set() };
    for (const drive of layout.drives) {
      if (!mounted[drive]) continue;
      for (const section of TargetSection.options) checks[SECTION_APP[section]].add(rootPath(drive, section));
      for (const a of ['sonarr', 'radarr'] as const) checks[a].add(legacyAnimeRoot(drive));
    }
    const apps = {} as FolderState['apps'];
    for (const a of ['sonarr', 'radarr'] as const) {
      const [roots, paths, found] = await Promise.all([
        app(a).rootFolders(),
        app(a).titlePaths(),
        Promise.all([...checks[a]].map(async (p) => [p, await app(a).folderExists(p)] as const)),
      ]);
      const titlesByRoot = new Map<string, number>();
      for (const r of roots) {
        const prefix = `${r.path.replace(/\/+$/, '')}/`;
        titlesByRoot.set(r.path, [...paths.values()].filter((p) => p.startsWith(prefix)).length);
      }
      apps[a] = { roots, existing: new Set(found.filter(([, ok]) => ok).map(([p]) => p)), titlesByRoot };
    }
    let jellyfin: FolderState['jellyfin'] = null;
    if (deps.jellyfin) {
      const libraries = await deps.jellyfin.libraries();
      const legacy = libraries.find((l) => l.name === LEGACY_ANIME_LIBRARY);
      jellyfin = { libraries, legacyItems: legacy ? await deps.jellyfin.itemCount(legacy.itemId) : 0 };
    }
    let seerr: FolderState['seerr'] = null;
    if (deps.seerr) {
      try {
        seerr = { sonarr: await deps.seerr.servers('sonarr'), radarr: await deps.seerr.servers('radarr') };
      } catch {
        seerr = 'unreachable';
      }
    }
    return { layout, mounted, apps, jellyfin, seerr, writesOn: deps.writesOn };
  }

  async function quality(a: App): Promise<QualityState> {
    const w = app(a);
    const [profiles, formats, schema, perTitle] = await Promise.all([
      w.qualityProfiles(), w.customFormats(), w.qualityProfileSchema(), w.titleProfiles(),
    ]);
    const titleProfiles = new Map<number, number>();
    for (const id of perTitle.values()) titleProfiles.set(id, (titleProfiles.get(id) ?? 0) + 1);
    return { profiles, formats, schema, titleProfiles, titleIds: new Map(perTitle), writesOn: deps.writesOn[a] };
  }

  /** Titles that exist in the managed Jellyfin, with the Brigarr tags they should carry. */
  async function jellyfinTargets(): Promise<{ targets: JellyfinTarget[]; unmatched: number } | null> {
    if (!deps.jellyfin) return null;
    const { movies, series } = await deps.jellyfin.itemsByProvider();
    const classes = deps.classification.all();
    const targets: JellyfinTarget[] = [];
    let unmatched = 0;
    for (const it of deps.library.allItems().items) {
      const c = classes.get(it.key);
      if (!c) continue;
      const itemId = it.kind === 'movie'
        ? (it.tmdbId === null ? undefined : movies.get(it.tmdbId))
        : (it.tvdbId === null ? undefined : series.get(it.tvdbId));
      if (itemId === undefined) unmatched++;
      else targets.push({ itemId, tags: [...c.tags] });
    }
    return { targets, unmatched };
  }

  async function tags(): Promise<TagState> {
    const [sonarr, radarr, jf] = await Promise.all([
      Promise.all([deps.sonarr.tags(), deps.sonarr.titleTags()]),
      Promise.all([deps.radarr.tags(), deps.radarr.titleTags()]),
      jellyfinTargets(),
    ]);
    return {
      items: deps.library.allItems().items,
      classifications: deps.classification.all(),
      apps: { sonarr: { tags: sonarr[0], titleTags: sonarr[1] }, radarr: { tags: radarr[0], titleTags: radarr[1] } },
      jellyfin: jf ? { matched: jf.targets.length, unmatched: jf.unmatched } : null,
      writesOn: deps.writesOn,
    };
  }

  return { folders, quality, tags, jellyfinTargets };
}

export type StateService = ReturnType<typeof createStateService>;
