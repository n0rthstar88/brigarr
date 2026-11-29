import { Drive, type Section } from '@brigarr/contracts';

function segments(path: string): string[] {
  return path.split('/').filter((s) => s.length > 0);
}

/** Drive from an absolute container path, matching whole path segments only (so /data2 is never "data"). */
export function driveFromPath(path: string | null): Drive | null {
  if (!path || !path.startsWith('/')) return null;
  const first = segments(path)[0];
  const parsed = Drive.safeParse(first);
  return parsed.success ? parsed.data : null;
}

const SECTIONS: Record<string, Section> = {
  'Movies/Movies': 'movies',
  'Shows/Shows': 'shows',
  Anime: 'anime',
  'Anime Movies': 'anime-movies',
  'Anime Shows': 'anime-shows',
  'Kids/Movies': 'kids-movies',
  'Kids/Shows': 'kids-shows',
};

/** Section from a Sonarr/Radarr root folder like /data3/Media-Server/Kids/Shows. Case-sensitive. */
export function sectionFromRoot(rootFolder: string | null, _kind: 'movie' | 'show'): Section {
  if (!rootFolder || driveFromPath(rootFolder) === null) return 'other';
  const parts = segments(rootFolder);
  if (parts[1] !== 'Media-Server') return 'other';
  return SECTIONS[parts.slice(2).join('/')] ?? 'other';
}
