// Planner input states over the real client fixtures, shared by the planner tests and the Simple wording tests.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BRIGARR_FORMATS, DEFAULT_LAYOUT, rootPath, type Classification, type LibraryItem, type Tag } from '@brigarr/contracts';
import type { ArrTag, JfLibrary, QualityProfile, RootFolder } from '@brigarr/clients';
import type { FolderState } from '../src/server/folders-plan';
import { buildProfile, toFormat, type QualityState } from '../src/server/quality-plan';
import type { TagState } from '../src/server/tags-plan';
import { ALL_WRITES_ON } from '../src/server/writes';

export type App = 'sonarr' | 'radarr';

export const FIX = join(__dirname, '../../../packages/clients/test/fixtures');
export const roots = (f: string): RootFolder[] =>
  (JSON.parse(readFileSync(join(FIX, f), 'utf8')) as Array<Record<string, unknown>>).map((r) => ({
    id: r.id as number, path: r.path as string, freeSpace: r.freeSpace as number, accessible: r.accessible as boolean,
  }));

export const lib = (name: string, collectionType: string, paths: string[]): JfLibrary => ({ name, itemId: `id-${name}`, collectionType, paths });
export const todayLibs = (): JfLibrary[] => [
  lib('Movies', 'movies', ['/data/Media-Server/Movies/Movies']),
  lib('Shows', 'tvshows', ['/data/Media-Server/Shows/Shows']),
  lib('Kids Movies', 'movies', ['/data/Media-Server/Kids/Movies']),
  lib('Kids Shows', 'tvshows', ['/data/Media-Server/Kids/Shows']),
  lib('Anime', 'tvshows', ['/data/Media-Server/Anime']),
];

export function folderState(over: Partial<FolderState> = {}, opts: { folders?: boolean } = {}): FolderState {
  const sr = roots('sonarr-rootfolder.json');
  const rr = roots('radarr-rootfolder.json');
  const existing = (rs: RootFolder[]) => new Set(rs.map((r) => r.path));
  const s: FolderState = {
    layout: DEFAULT_LAYOUT,
    mounted: { data: true, data2: true, data3: true },
    apps: {
      sonarr: { roots: sr, existing: existing(sr), titlesByRoot: new Map([['/data/Media-Server/Anime', 20], ['/data2/Media-Server/Anime', 12]]) },
      radarr: { roots: rr, existing: existing(rr), titlesByRoot: new Map([['/data/Media-Server/Anime', 10], ['/data2/Media-Server/Anime', 3], ['/data3/Media-Server/Anime', 2]]) },
    },
    jellyfin: { libraries: todayLibs(), legacyItems: 4000 },
    writesOn: ALL_WRITES_ON,
    ...over,
  };
  if (opts.folders) {
    for (const d of s.layout.drives) {
      s.apps.radarr.existing.add(rootPath(d, 'anime-movies'));
      s.apps.sonarr.existing.add(rootPath(d, 'anime-shows'));
    }
  }
  return s;
}

export const json = <T,>(f: string): T => JSON.parse(readFileSync(join(FIX, f), 'utf8')) as T;
export const schemaOf = (app: App) => json<QualityProfile>(`${app}-qualityprofile-schema.json`);
export const fmtSchema = (app: App) => json<unknown[]>(`${app}-customformat-schema.json`);

export const stock = (app: App): QualityState => ({
  profiles: json<QualityProfile[]>(`${app}-qualityprofile.json`),
  formats: [],
  schema: schemaOf(app),
  titleProfiles: new Map(),
  titleIds: new Map(),
  writesOn: true,
});
export const formatIds = (extra: Record<string, number> = {}) =>
  new Map<string, number>([...BRIGARR_FORMATS.map((f, i) => [f.name, i + 1] as [string, number]), ...Object.entries(extra)]);

/** What the apps would hold after Brigarr applied its own plan. */
export function applied(app: App, extra: Partial<QualityState> = {}): QualityState {
  const formats = BRIGARR_FORMATS.map((f, i) => ({ ...toFormat(app, f, fmtSchema(app)), id: i + 1 }));
  const profile = { ...buildProfile(app, schemaOf(app), formatIds()), id: 77 };
  const s = stock(app);
  return { ...s, formats, profiles: [...s.profiles, profile], ...extra };
}


export const item = (source: 'sonarr' | 'radarr', sourceId: number): LibraryItem => ({
  key: `${source}:${sourceId}`, source, sourceId, kind: source === 'radarr' ? 'movie' : 'show',
  title: `T${sourceId}`, sortTitle: `t${sourceId}`, year: null, tmdbId: null, tvdbId: null, path: '/x', rootFolder: null,
  drive: null, section: 'movies', certification: null, genres: [], originalLanguage: null, sizeOnDisk: 0, hasFiles: true,
  posterUrl: null, keywords: [], seriesType: null, network: null, runtime: null, episodeCount: null, audioLanguages: null,
});
export const cls = (key: string, tags: Tag[]): Classification => ({
  key, stableId: key, current: 'movies', suggested: 'movies', section: 'movies', rating: 'unrated', tags,
  review: [], pinned: null, why: [],
});
export const empty = () => ({ tags: [] as ArrTag[], titleTags: new Map<number, number[]>() });

export function tagState(over: Partial<TagState> = {}): TagState {
  const items = [item('radarr', 1), item('radarr', 2), item('radarr', 3), item('sonarr', 10), item('sonarr', 11)];
  const classifications = new Map<string, Classification>([
    ['radarr:1', cls('radarr:1', ['movie', 'kids', 'g'])],
    ['radarr:2', cls('radarr:2', ['movie', 'r'])],
    ['radarr:3', cls('radarr:3', ['movie', 'needs-review', 'unrated'])],
    ['sonarr:10', cls('sonarr:10', ['show', 'tv-14'])],
    ['sonarr:11', cls('sonarr:11', ['show', 'kids', 'tv-y'])],
  ]);
  return { items, classifications, apps: { sonarr: empty(), radarr: empty() }, jellyfin: { matched: 5, unmatched: 0 }, writesOn: ALL_WRITES_ON, ...over };
}

