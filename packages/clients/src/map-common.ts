import type { LibraryItem } from '@brigarr/contracts';
import { ClientError, type ReadOnlyFetchOptions } from './http';

export interface ArrClientOptions {
  baseUrl: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
}

export function arrRequest(app: 'sonarr' | 'radarr', opts: ArrClientOptions, path: string): ReadOnlyFetchOptions {
  return {
    app,
    baseUrl: opts.baseUrl,
    path,
    headers: { 'X-Api-Key': opts.apiKey },
    secrets: [opts.apiKey],
    fetchImpl: opts.fetchImpl,
  };
}

/** Shape fields shared by Sonarr series and Radarr movies. Everything optional: upstream data is often sparse. */
export interface ArrCommon {
  id: number;
  title: string;
  sortTitle?: string | null;
  year?: number | null;
  tmdbId?: number | null;
  path: string;
  rootFolderPath?: string | null;
  certification?: string | null;
  genres?: string[] | null;
  originalLanguage?: { name?: string | null } | null;
  images?: Array<{ coverType?: string | null }> | null;
  runtime?: number | null;
}

/** 0, negative or missing ids/years from the *arr apps mean "unknown". */
export function positiveOrNull(n: number | null | undefined): number | null {
  return typeof n === 'number' && Number.isInteger(n) && n > 0 ? n : null;
}

export function emptyToNull(s: string | null | undefined): string | null {
  const t = s?.trim();
  return t ? t : null;
}

export function stripTrailingSlash(p: string | null | undefined): string | null {
  const t = emptyToNull(p);
  return t ? t.replace(/\/+$/, '') || '/' : null;
}

export function hasPoster(images: ArrCommon['images']): boolean {
  return (images ?? []).some((i) => i.coverType === 'poster');
}

export interface Mapped {
  items: LibraryItem[];
  skipped: number;
}

function usable(r: unknown): boolean {
  if (typeof r !== 'object' || r === null) return false;
  const o = r as { id?: unknown; title?: unknown; path?: unknown };
  return (
    typeof o.id === 'number' && Number.isInteger(o.id) && o.id > 0 &&
    typeof o.title === 'string' && o.title.trim() !== '' &&
    typeof o.path === 'string' && o.path.trim() !== ''
  );
}

/** Maps every usable record; one bad record is skipped and counted, never fails the whole list. */
export function mapAll<T>(app: 'sonarr' | 'radarr', raw: unknown, map: (r: T) => LibraryItem): Mapped {
  if (!Array.isArray(raw)) throw new ClientError(app, 'invalid JSON');
  const items: LibraryItem[] = [];
  let skipped = 0;
  for (const r of raw) {
    if (!usable(r)) {
      skipped++;
      continue;
    }
    try {
      items.push(map(r as T));
    } catch {
      skipped++;
    }
  }
  return { items, skipped };
}

/** Language names from an *arr language list, without 'Unknown'. */
export function languageNames(langs: Array<{ name?: string | null }> | null | undefined): string[] {
  return (langs ?? []).map((l) => emptyToNull(l?.name)).filter((n): n is string => n !== null && n !== 'Unknown');
}

/** Non-empty text values only; anything else in an upstream list is dropped. */
export function textList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim()) : [];
}
