// Plain wording for one release the app's search found (Pick another release).
import type { Release } from '@brigarr/contracts';

const MB = 1024 ** 2;
const GB = 1024 ** 3;

export function releaseAge(days: number): string {
  const d = Math.max(0, Math.floor(days));
  return d === 0 ? 'today' : d === 1 ? '1 day old' : `${d} days old`;
}

export function releaseSize(bytes: number): string {
  return bytes >= GB ? `${(bytes / GB).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / MB))} MB`;
}

/** e.g. "3 days old · English · 1080p WEB-DL · 2.1 GB". */
export function simpleReleaseLine(r: Release): string {
  const languages = r.languages.length > 0 ? r.languages.join(' + ') : 'language not listed';
  return [releaseAge(r.ageDays), languages, r.quality, releaseSize(r.sizeBytes)].join(' · ');
}

export const rejectedLine = (r: Release): string => `Won't be picked: ${r.rejections.length > 0 ? r.rejections.join('; ') : 'the app refuses it'}`;
