import { BaseTag, TARGET_NAMES, type ClassificationReport, type Section, type SourceStatus, type Tag, type TargetSection } from '@brigarr/contracts';

/** Where a title's folder is today. */
export const SECTION_LABELS: Record<Section, string> = {
  movies: 'Movies',
  shows: 'Shows',
  anime: 'Anime (shared folder)',
  'anime-movies': 'Anime Movies',
  'anime-shows': 'Anime Shows',
  'kids-movies': 'Kids Movies',
  'kids-shows': 'Kids Shows',
  other: 'Other',
};

export const TARGET_LABELS: Record<TargetSection, string> = TARGET_NAMES;

export const SECTIONS_FOR: Record<'movie' | 'show', TargetSection[]> = {
  movie: ['movies', 'anime-movies', 'kids-movies'],
  show: ['shows', 'anime-shows', 'kids-shows'],
};

export const TAG_LABELS: Record<BaseTag, string> = {
  movie: 'Movie', show: 'Show', anime: 'Anime', kids: 'Kids',
  g: 'G', pg: 'PG', pg13: 'PG-13', r: 'R', nc17: 'NC-17', 'tv-y': 'TV-Y', 'tv-y7': 'TV-Y7', 'tv-g': 'TV-G',
  'tv-pg': 'TV-PG', 'tv-14': 'TV-14', 'tv-ma': 'TV-MA', unrated: 'Unrated',
  'en-dub': 'English audio', 'dual-audio': 'Dual audio', subbed: 'Subtitled',
  'needs-review': 'Needs review', held: 'Held', pinned: 'Pinned',
};

/** Drive tags are shown as their own name. */
export function tagLabel(tag: Tag): string {
  const base = BaseTag.safeParse(tag);
  return base.success ? TAG_LABELS[base.data] : tag;
}

const APP_LABELS: Record<SourceStatus['app'], string> = { sonarr: 'Sonarr', radarr: 'Radarr' };

export function sourceWarning(s: SourceStatus): string {
  const tail = s.refreshedAt ? 'showing titles from the last refresh' : 'no titles yet';
  return `${APP_LABELS[s.app]} unreachable — ${tail}`;
}

export function skippedWarning(s: SourceStatus): string {
  return `${s.skipped.toLocaleString()} ${s.skipped === 1 ? 'title' : 'titles'} skipped (bad data in ${APP_LABELS[s.app]})`;
}

/** Sidebar counts: each section, All, and Review. */
export function sidebarCounts(report: ClassificationReport | null): Partial<Record<string, number>> {
  if (!report || report.ranAt === null) return {};
  return { ...report.bySection, all: report.total, review: report.needsReview };
}

export function tmdbWarning(report: ClassificationReport): string | null {
  if (!report.tmdb.enabled) return 'TMDB off, using Sonarr/Radarr data only';
  return report.tmdb.ok ? null : report.tmdb.message;
}

/** Same units the server uses in its own sentences (1 GB = 10^9 bytes). */
export function formatBytes(bytes: number): string {
  return bytes >= 1e12 ? `${(bytes / 1e12).toFixed(1)} TB` : `${(bytes / 1e9).toFixed(1)} GB`;
}
