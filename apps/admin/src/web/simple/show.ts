// The show page's plain wording: season lines, file lines, episode status.
import type { EpisodeFileView, EpisodeStatus, EpisodeView, MovieFileView, SeasonView, ShowHistoryEvent } from '@brigarr/contracts';
import { releaseSize } from './releases';

export const seasonName = (n: number) => (n === 0 ? 'Specials' : `Season ${n}`);

/** "3 of 4" (episodes on disk of those aired), or "Not aired yet". */
export function seasonCount(s: SeasonView): string {
  return s.aired === 0 ? 'Not aired yet' : `${s.onDisk} of ${s.aired}`;
}

/** "E14–E16" for a file holding several episodes, null for a one-episode file. */
export function fileRange(file: EpisodeFileView, episodes: EpisodeView[]): string | null {
  const nums = episodes.filter((e) => file.episodeIds.includes(e.id)).map((e) => e.episode).sort((a, b) => a - b);
  if (nums.length < 2) return null;
  return `E${nums[0]}–E${nums[nums.length - 1]}`;
}

/** "WEBDL-480p · 768x576 · 200 MB"; Advanced adds the release group. */
export function fileLine(file: EpisodeFileView | MovieFileView, advanced: boolean): string {
  return [file.quality, file.resolution, releaseSize(file.sizeBytes), advanced ? file.releaseGroup : null].filter(Boolean).join(' · ');
}

export function statusText(s: EpisodeStatus): string | null {
  if (!s) return null;
  if (s.kind === 'downloading') return s.percent === null ? 'Downloading' : `Downloading ${s.percent}%`;
  if (s.kind === 'importing') return 'Importing';
  return 'Held in Brigarr';
}

export function airDate(iso: string | null): string {
  if (!iso) return 'No air date';
  return new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

const EVENT: Record<ShowHistoryEvent['kind'], string> = {
  grabbed: 'Grabbed', imported: 'Imported', failed: 'Failed', deleted: 'Deleted', renamed: 'Renamed', ignored: 'Ignored', other: 'Other',
};
export const eventName = (k: ShowHistoryEvent['kind']) => EVENT[k];

/** What a finished Search or Refresh says. */
export function commandText(kind: 'search' | 'refresh', state: 'running' | 'done' | 'failed'): string {
  if (kind === 'search') return state === 'running' ? 'Searching…' : state === 'done' ? 'Search finished' : 'The search did not work. Try again.';
  return state === 'running' ? 'Refreshing…' : state === 'done' ? 'Refresh finished' : 'The refresh did not work. Try again.';
}
