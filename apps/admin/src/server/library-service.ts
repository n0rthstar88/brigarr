import { ClientError, type Mapped } from '@brigarr/clients';
import {
  normalizeForSearch, type Classification, type LibraryItem, type LibraryPage, type LibraryQuery, type LibraryRow,
  type SourceStatus,
} from '@brigarr/contracts';
import type { Database } from './db';

type App = SourceStatus['app'];
const APPS: readonly App[] = ['sonarr', 'radarr'];

export interface LibraryDeps {
  sonarr: { getSeries(): Promise<Mapped> };
  radarr: { getMovies(): Promise<Mapped> };
  db: Database;
  now?: () => Date;
  classifications?: { all(): Map<string, Classification> };
}

function compareItems(a: LibraryItem, b: LibraryItem): number {
  if (a.sortTitle !== b.sortTitle) return a.sortTitle < b.sortTitle ? -1 : 1;
  if (a.year !== b.year) {
    if (a.year === null) return 1;
    if (b.year === null) return -1;
    return a.year - b.year;
  }
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

export function createLibraryService(deps: LibraryDeps) {
  const now = deps.now ?? (() => new Date());
  const fetchers: Record<App, () => Promise<Mapped>> = {
    sonarr: () => deps.sonarr.getSeries(),
    radarr: () => deps.radarr.getMovies(),
  };
  // Each title is searchable both with spaces ("spider man") and squashed ("spiderman").
  let cache: { items: LibraryItem[]; words: Map<string, { spaced: string; compact: string }> } | null = null;

  function loadCache() {
    if (!cache) {
      const rows = deps.db.prepare('SELECT json FROM library_items').all() as Array<{ json: string }>;
      const items = rows.map((r) => JSON.parse(r.json) as LibraryItem).sort(compareItems);
      cache = {
        items,
        words: new Map(items.map((i) => {
          const spaced = normalizeForSearch(i.title);
          return [i.key, { spaced, compact: spaced.replace(/ /g, '') }];
        })),
      };
    }
    return cache;
  }

  function saveItems(app: App, items: LibraryItem[]) {
    const insert = deps.db.prepare('INSERT INTO library_items (key, source, json) VALUES (?, ?, ?)');
    deps.db.exec('BEGIN');
    try {
      deps.db.prepare('DELETE FROM library_items WHERE source = ?').run(app);
      for (const item of items) insert.run(item.key, app, JSON.stringify(item));
      deps.db.exec('COMMIT');
    } catch (e) {
      deps.db.exec('ROLLBACK');
      throw e;
    }
  }

  function sources(): SourceStatus[] {
    const rows = deps.db.prepare('SELECT app, ok, message, refreshed_at, skipped FROM source_status').all() as Array<{
      app: App; ok: number; message: string | null; refreshed_at: string | null; skipped: number;
    }>;
    return APPS.map((app) => {
      const r = rows.find((row) => row.app === app);
      return r
        ? { app, ok: r.ok === 1, message: r.message, refreshedAt: r.refreshed_at, skipped: r.skipped }
        : { app, ok: false, message: 'not refreshed yet', refreshedAt: null, skipped: 0 };
    });
  }

  function setStatus(app: App, ok: boolean, message: string | null, skipped: number | null = null) {
    const at = ok ? now().toISOString() : null;
    // On failure keep the time of the last good refresh.
    deps.db
      .prepare(
        `INSERT INTO source_status (app, ok, message, refreshed_at, skipped) VALUES (?, ?, ?, ?, COALESCE(?, 0))
         ON CONFLICT(app) DO UPDATE SET ok = excluded.ok, message = excluded.message,
           refreshed_at = COALESCE(excluded.refreshed_at, source_status.refreshed_at),
           skipped = COALESCE(?, source_status.skipped)`,
      )
      .run(app, ok ? 1 : 0, message, at, skipped, skipped);
  }

  async function refresh(): Promise<SourceStatus[]> {
    const results = await Promise.allSettled(APPS.map((app) => fetchers[app]()));
    results.forEach((result, i) => {
      const app = APPS[i]!;
      if (result.status === 'fulfilled') {
        saveItems(app, result.value.items);
        setStatus(app, true, null, result.value.skipped);
      } else {
        const message = result.reason instanceof ClientError ? result.reason.message : `${app}: unexpected error`;
        setStatus(app, false, message);
      }
    });
    cache = null;
    return sources();
  }

  function allItems(): { items: LibraryItem[]; skipped: number } {
    return { items: loadCache().items, skipped: sources().reduce((n, s) => n + s.skipped, 0) };
  }

  function query(q: LibraryQuery): LibraryPage {
    const { items, words } = loadCache();
    const classes = deps.classifications?.all() ?? new Map<string, Classification>();
    const terms = q.search ? normalizeForSearch(q.search).split(' ').filter(Boolean) : [];
    const rows: LibraryRow[] = items.map((i) => ({ ...i, classification: classes.get(i.key) ?? null }));
    const matches = rows.filter(
      (i) =>
        (!q.target || i.classification?.section === q.target) &&
        (!q.tag || (i.classification?.tags.includes(q.tag) ?? false)) &&
        (!q.review || (i.classification !== null && i.classification.review.length > 0 && !i.classification.pinned)) &&
        (!q.section || i.section === q.section) &&
        (!q.drive || i.drive === q.drive) &&
        (!q.kind || i.kind === q.kind) &&
        terms.every((t) => {
          const w = words.get(i.key)!;
          return w.spaced.includes(t) || w.compact.includes(t);
        }),
    );
    return { items: matches.slice(q.offset, q.offset + q.limit), total: matches.length, sources: sources() };
  }

  return { refresh, query, allItems };
}

export type LibraryService = ReturnType<typeof createLibraryService>;

const RETRY_MS = 30_000;

/** Next refresh: soon after a failure (an app may still be starting), otherwise the normal interval. */
export function nextRefreshDelayMs(sources: SourceStatus[], normalMinutes: number): number {
  return sources.length === 0 || sources.some((s) => !s.ok) ? RETRY_MS : normalMinutes * 60_000;
}
