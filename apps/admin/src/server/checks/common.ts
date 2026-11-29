import type { LibraryItem, ProblemFile, ProblemFinding, ProblemFix } from '@brigarr/contracts';
import { guessEpisodes, isVideoName } from '../check-rules';
import { normPath, type DiskFolder } from '../disk-scan';
import type { Snapshot } from '../snapshot';

export const APP_NAME = { sonarr: 'Sonarr', radarr: 'Radarr' } as const;

export const baseName = (p: string): string => p.replace(/\/+$/, '').split('/').pop() ?? '';
export const dirName = (p: string): string => p.replace(/\/+$/, '').split('/').slice(0, -1).join('/');
export const sortStrings = (a: string[]): string[] => [...a].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));

/** Title words only: lower case, no year in brackets, & = and, punctuation gone. */
export function normTitle(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/\(\d{4}\)/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export const folderTitle = (path: string): string => normTitle(baseName(path));
export const titleMatchesFolder = (item: LibraryItem): boolean => normTitle(item.title) === folderTitle(item.path);
export const isEpisodeName = (rel: string): boolean => guessEpisodes(baseName(rel)).episodes.length > 0;
export const videos = (f: DiskFolder | undefined): DiskFolder['files'] => (f ? f.files.filter((x) => isVideoName(x.rel)) : []);
export const fullPath = (f: DiskFolder, rel: string): string => `${f.path}/${rel}`;
export const appOf = (item: LibraryItem): 'sonarr' | 'radarr' => item.source;
export const label = (item: LibraryItem): string => `${APP_NAME[item.source]} ${item.kind === 'show' ? 'show' : 'movie'} "${item.title}"`;
export const titleSubject = (item: LibraryItem): string => `title:${item.key}`;
export const folderSubject = (path: string): string => `folder:${normPath(path)}`;

export const unlinkFix = (item: LibraryItem): ProblemFix => ({
  id: 'unlink', label: `Remove ${label(item)} from ${APP_NAME[item.source]} (keeps its files)`, target: { app: item.source, id: item.sourceId },
});

export function finding(f: Omit<ProblemFinding, 'deletable' | 'manualSteps'> & Partial<Pick<ProblemFinding, 'deletable' | 'manualSteps'>>): ProblemFinding {
  return { deletable: [], manualSteps: [], ...f };
}

/** Video files owned by `item`'s app (ids filled in when "Delete these files…" is previewed). */
export const ownedFiles = (item: LibraryItem, f: DiskFolder, rels: string[]): ProblemFile[] =>
  sortStrings(rels).map((rel) => ({ path: fullPath(f, rel), bytes: f.files.find((x) => x.rel === rel)?.bytes ?? 0, app: appOf(item), titleId: item.sourceId, fileId: null }));

/** Lookups shared by the checks, built once per run. */
export interface Index {
  s: Snapshot;
  disk: Map<string, DiskFolder>;
  byFolder: Map<string, LibraryItem[]>;
  titles: Map<string, LibraryItem[]>;
  shared: Set<string>;
}

export function buildIndex(s: Snapshot): Index {
  const disk = new Map(s.disk.map((f) => [normPath(f.path), f]));
  const byFolder = new Map<string, LibraryItem[]>();
  const titles = new Map<string, LibraryItem[]>();
  for (const item of s.items) {
    const k = normPath(item.path);
    byFolder.set(k, [...(byFolder.get(k) ?? []), item]);
    const t = normTitle(item.title);
    titles.set(t, [...(titles.get(t) ?? []), item]);
  }
  const shared = new Set([...byFolder].filter(([, v]) => v.length > 1).map(([k]) => k));
  return { s, disk, byFolder, titles, shared };
}

/**
 * A Sonarr entry sitting in a folder named after another library title, with episode files in it: the 11-17 case of an
 * unrelated show downloaded into a film's folder. Returns the episode files that belong to the wrong entry.
 */
export function wrongShowFiles(ix: Index, item: LibraryItem): string[] | null {
  if (item.source !== 'sonarr' || titleMatchesFolder(item)) return null;
  // Supporting evidence: the folder is named after a Radarr film, and when the folder has a year it is that film's year.
  const year = /\((\d{4})\)\s*$/.exec(baseName(item.path))?.[1];
  const others = (ix.titles.get(folderTitle(item.path)) ?? [])
    .filter((o) => o.key !== item.key && o.source === 'radarr' && (year === undefined || o.year === Number(year)));
  if (others.length === 0) return null;
  const eps = videos(ix.disk.get(normPath(item.path))).filter((x) => isEpisodeName(x.rel)).map((x) => x.rel);
  return eps.length ? eps : null;
}
