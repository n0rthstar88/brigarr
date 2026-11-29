import { z } from 'zod';
import { Drive, TargetSection } from './library';

/** Folder under /<drive>/Media-Server/ for each section. */
export const SECTION_FOLDERS: Record<TargetSection, string> = {
  movies: 'Movies/Movies',
  shows: 'Shows/Shows',
  'anime-movies': 'Anime Movies',
  'anime-shows': 'Anime Shows',
  'kids-movies': 'Kids/Movies',
  'kids-shows': 'Kids/Shows',
};
/** The old shared folder, used by both apps. */
export const LEGACY_ANIME_FOLDER = 'Anime';

export const SECTION_APP: Record<TargetSection, 'sonarr' | 'radarr'> = {
  movies: 'radarr',
  shows: 'sonarr',
  'anime-movies': 'radarr',
  'anime-shows': 'sonarr',
  'kids-movies': 'radarr',
  'kids-shows': 'sonarr',
};

export const JELLYFIN_LIBRARIES: Record<TargetSection, { name: string; collectionType: 'movies' | 'tvshows' }> = {
  movies: { name: 'Movies', collectionType: 'movies' },
  shows: { name: 'Shows', collectionType: 'tvshows' },
  'anime-movies': { name: 'Anime Movies', collectionType: 'movies' },
  'anime-shows': { name: 'Anime Shows', collectionType: 'tvshows' },
  'kids-movies': { name: 'Kids Movies', collectionType: 'movies' },
  'kids-shows': { name: 'Kids Shows', collectionType: 'tvshows' },
};
/** The old mixed Jellyfin library. */
export const LEGACY_ANIME_LIBRARY = 'Anime';

export function rootPath(drive: Drive, section: TargetSection): string {
  return `/${drive}/Media-Server/${SECTION_FOLDERS[section]}`;
}

export function legacyAnimeRoot(drive: Drive): string {
  return `/${drive}/Media-Server/${LEGACY_ANIME_FOLDER}`;
}

export const Layout = z
  .object({ drives: z.array(Drive).min(1), defaultDrive: Drive })
  .refine((l) => l.drives.includes(l.defaultDrive), { message: 'defaultDrive must be one of drives', path: ['defaultDrive'] })
  .refine((l) => new Set(l.drives).size === l.drives.length, { message: 'drives must not repeat', path: ['drives'] });
export type Layout = z.infer<typeof Layout>;

export const DEFAULT_LAYOUT: Layout = { drives: ['data', 'data2', 'data3'], defaultDrive: 'data3' };
