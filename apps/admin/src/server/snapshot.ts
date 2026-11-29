import { TargetSection, legacyAnimeRoot, rootPath, type Classification, type Indexer, type IndexerHealth, type Layout, type LibraryItem } from '@brigarr/contracts';
import type { JfLibraryItem } from '@brigarr/clients';
import type { DiskFolder } from './disk-scan';

export type SnapshotSource = 'arr' | 'disk' | 'jellyfin' | 'quality' | 'prowlarr';

/** One look at everything the checks need, taken once per run. A source that failed is null / empty and named in `failed`. */
export interface Snapshot {
  takenAt: string;
  items: LibraryItem[];
  disk: DiskFolder[];
  /** The section roots that were scanned (an entry outside them can't be called missing). */
  roots: string[];
  /** Title folders that couldn't be read this run: no check judges them. */
  unreadable: string[];
  jellyfin: JfLibraryItem[] | null;
  classifications: Map<string, Classification>;
  /** Per app, what differs from Brigarr's quality rules (the Quality page's own comparison). */
  quality: Record<'sonarr' | 'radarr', { differences: string[] }> | null;
  /** Phase 8c: Prowlarr's indexers and its own status for them (read-only GETs). null when not read. */
  indexers: { list: Indexer[]; health: IndexerHealth[] } | null;
  failed: { source: SnapshotSource; why: string }[];
}

export interface SnapshotDeps {
  /** Sonarr/Radarr read now (a library refresh), never the cache: fixes judge by these. `failed` names apps that failed. */
  items: () => Promise<{ items: LibraryItem[]; failed: string[] }>;
  classifications: () => Map<string, Classification>;
  quality: () => Promise<Record<'sonarr' | 'radarr', { differences: string[] }>>;
  /** The managed Jellyfin, or null when there is none. */
  jellyfin: { items(): Promise<JfLibraryItem[]> } | null;
  scan: (roots: string[]) => Promise<{ folders: DiskFolder[]; errors: string[]; unreadable?: string[] }>;
  roots: () => string[];
  /** Prowlarr, or null when Brigarr has none. Only its read calls are used: the check never tests an indexer. */
  prowlarr: { indexers(): Promise<Indexer[]>; health(): Promise<IndexerHealth[]> } | null;
  now?: () => Date;
}

/** Every section folder and the old shared Anime folder, on every drive of the layout. */
/**
 * Every section folder, plus the old shared Anime folder while it still exists: once it is gone (removed after the 8b moves)
 * it is retired, not unreadable, so it must not make the whole-disk checks skip.
 */
export function problemRoots(layout: Layout, exists: (path: string) => boolean = () => true): string[] {
  return layout.drives.flatMap((d) => [
    ...TargetSection.options.map((s) => rootPath(d, s)),
    ...(exists(legacyAnimeRoot(d)) ? [legacyAnimeRoot(d)] : []),
  ]);
}

export async function takeSnapshot(deps: SnapshotDeps): Promise<Snapshot> {
  const failed: Snapshot['failed'] = [];
  const takenAt = (deps.now ?? (() => new Date()))().toISOString();
  let items: LibraryItem[] = [];
  try {
    const r = await deps.items();
    items = r.items;
    // A failed app leaves stale titles behind: every check that needs the apps is skipped, never run on old data.
    if (r.failed.length) failed.push({ source: 'arr', why: r.failed.join('; ') });
    else if (items.length === 0) failed.push({ source: 'arr', why: 'No titles from Sonarr or Radarr yet' });
  } catch {
    failed.push({ source: 'arr', why: "Sonarr and Radarr couldn't be read" });
  }

  let disk: DiskFolder[] = [];
  let unreadable: string[] = [];
  const roots = deps.roots();
  try {
    const r = await deps.scan(roots);
    disk = r.folders;
    unreadable = r.unreadable ?? [];
    // Any unreadable root makes "nobody owns" / "files missing" untrustworthy, so those checks are skipped this run.
    if (r.errors.length) failed.push({ source: 'disk', why: r.errors.join('; ') });
  } catch {
    failed.push({ source: 'disk', why: "The media folders couldn't be read" });
  }

  let jellyfin: JfLibraryItem[] | null = null;
  if (!deps.jellyfin) failed.push({ source: 'jellyfin', why: 'No managed Jellyfin is set up' });
  else {
    try {
      jellyfin = await deps.jellyfin.items();
    } catch {
      failed.push({ source: 'jellyfin', why: "Jellyfin couldn't be read" });
    }
  }

  let quality: Snapshot['quality'] = null;
  try {
    quality = await deps.quality();
  } catch {
    failed.push({ source: 'quality', why: "Quality settings couldn't be read" });
  }

  let indexers: Snapshot['indexers'] = null;
  if (!deps.prowlarr) failed.push({ source: 'prowlarr', why: 'No Prowlarr is set up' });
  else {
    try {
      const [list, health] = await Promise.all([deps.prowlarr.indexers(), deps.prowlarr.health()]);
      indexers = { list, health };
    } catch {
      failed.push({ source: 'prowlarr', why: "Prowlarr couldn't be read" });
    }
  }

  return { takenAt, items, disk, roots, unreadable, jellyfin, classifications: deps.classifications(), quality, indexers, failed };
}
