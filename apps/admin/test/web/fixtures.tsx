import { vi } from 'vitest';
import type { Classification, ClassificationReport, LibraryRow } from '@brigarr/contracts';

export function report(over: Partial<ClassificationReport> = {}): ClassificationReport {
  return {
    ranAt: '2026-11-22T12:00:00Z', total: 1444, noReview: 1381, needsReview: 63, pinned: 0, skipped: 0,
    noReviewShare: 1381 / 1444, meetsTarget: true,
    bySection: { movies: 900, shows: 100, 'anime-movies': 60, 'anime-shows': 30, 'kids-movies': 250, 'kids-shows': 41 },
    byReason: { 'unrated-kidish': 60, 'kids-rating-adult-genre': 0, 'anime-conflict': 3, 'looks-like-movie': 0, 'no-match': 0 },
    moves: [{ from: 'anime', to: 'anime-movies', count: 34 }],
    corrections: 2, orphanPins: [], tmdb: { enabled: true, ok: true, message: null },
    ...over,
  };
}

export function classification(over: Partial<Classification>): Classification {
  return {
    key: 'sonarr:2', stableId: 'tvdb:71663', current: 'shows', suggested: 'shows', section: null, rating: 'unrated',
    tags: ['show', 'unrated', 'needs-review'], review: ['unrated-kidish'], pinned: null,
    why: ['No US rating, and it may be for kids'], ...over,
  };
}

export function row(over: Partial<LibraryRow>): LibraryRow {
  return {
    key: 'sonarr:2', source: 'sonarr', sourceId: 2, kind: 'show', title: 'The Simpsons', sortTitle: 'simpsons', year: 1989,
    tmdbId: 456, tvdbId: 71663, path: '/data/Media-Server/Shows/Shows/The Simpsons', rootFolder: '/data/Media-Server/Shows/Shows',
    drive: 'data', section: 'shows', certification: 'TV-PG', genres: ['Animation', 'Comedy'], originalLanguage: 'English',
    sizeOnDisk: 1, hasFiles: true, posterUrl: null, keywords: [], seriesType: 'standard', network: 'FOX', runtime: 22,
    episodeCount: 700, audioLanguages: null, classification: classification({}), ...over,
  };
}

// ---- Phase 3: folders, quality, apply ----
import type { ApplyRun, Change, ChangePlan } from '@brigarr/contracts';

export const FP = 'a'.repeat(64);
export const FP2 = 'b'.repeat(64);

export function change(over: Partial<Change> & { id: string }): Change {
  return {
    target: 'sonarr', action: 'add-root', summary: `Summary of ${over.id}`, detail: {}, blockedBy: null, ...over,
  };
}

export function plan(over: Partial<ChangePlan> = {}): ChangePlan {
  return { kind: 'folders', changes: [], manualSteps: [], notes: [], fingerprint: FP, ...over };
}

export function run(over: Partial<ApplyRun> = {}): ApplyRun {
  return {
    id: 7, kind: 'folders', startedAt: '2026-11-22T12:00:00Z', finishedAt: null, who: 'James', status: 'running',
    backups: [], done: [], skipped: [], failed: null, ...over,
  };
}

const SECTIONS = ['movies', 'shows', 'anime-movies', 'anime-shows', 'kids-movies', 'kids-shows'] as const;
const APPS = { movies: 'radarr', shows: 'sonarr', 'anime-movies': 'radarr', 'anime-shows': 'sonarr', 'kids-movies': 'radarr', 'kids-shows': 'sonarr' } as const;

/** 6 sections x 3 drives; Anime Shows on data3 has no folder yet, so a root add is planned for it. */
export function foldersView(over: { changes?: Change[]; manualSteps?: string[]; notes?: string[]; fingerprint?: string } = {}) {
  const drives = ['data', 'data2', 'data3'];
  const cells = drives.flatMap((drive) => SECTIONS.map((section) => {
    const missing = section === 'anime-shows' && drive === 'data3';
    return { section, drive, folder: !missing, root: !missing, jellyfin: missing ? false : true };
  }));
  const changes = over.changes ?? [change({ id: 'sonarr:add-root:/data3/Media-Server/Anime Shows', summary: 'Add /data3/Media-Server/Anime Shows as a root folder in Sonarr' })];
  return {
    layout: { drives, defaultDrive: 'data3' },
    cells,
    legacy: { sonarr: 32, radarr: 15, jellyfin: null },
    plan: plan({ kind: 'folders', changes, manualSteps: over.manualSteps ?? [], notes: over.notes ?? [], fingerprint: over.fingerprint ?? FP }),
  };
}
export { APPS as SECTION_APPS };

export function qualityView(over: { sonarrDiffers?: boolean; changes?: Change[]; fingerprint?: string } = {}) {
  return {
    definition: {
      profile: { name: 'Brigarr 1080p', upgradeAllowed: true, minFormatScore: 0, cutoffFormatScore: 10, minUpgradeFormatScore: 1 },
      allowed720: ['HDTV-720p', 'WEBRip-720p', 'WEBDL-720p', 'Bluray-720p'],
      cutoffGroup: { name: 'Brigarr 1080p', qualities: ['HDTV-1080p'] },
      formats: [
        { name: 'Brigarr: English audio', score: 100, specs: [] },
        { name: 'Brigarr: Dual audio', score: 90, specs: [] },
        { name: 'Brigarr: Original language', score: 10, specs: [] },
        { name: 'Brigarr: Other language', score: -10000, specs: [] },
      ],
    },
    apps: {
      sonarr: over.sonarrDiffers === false
        ? { matches: true, differences: [], usage: [{ profile: 'Brigarr 1080p', titles: 139 }] }
        : { matches: false, differences: ['The Brigarr 1080p profile is missing'], usage: [{ profile: 'HD-1080p', titles: 139 }, { profile: 'Any', titles: 1 }] },
      radarr: { matches: true, differences: [], usage: [{ profile: 'Brigarr 1080p', titles: 52 }] },
    },
    plan: plan({
      kind: 'quality', fingerprint: over.fingerprint ?? FP,
      changes: over.changes ?? [change({ id: 'sonarr:create-profile', action: 'create-profile', summary: 'Create the Brigarr 1080p profile in Sonarr' })],
    }),
  };
}

/** Routes by "METHOD /path?query" prefix; returns each handler's [status, body]. */
export function mockFetch(routes: Record<string, (init?: RequestInit) => [number, unknown]>) {
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${url}`;
    const hit = Object.entries(routes).find(([k]) => key === k);
    if (!hit) throw new Error(`unmocked fetch ${key}`);
    const [status, body] = hit[1](init);
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}

// ---- Phase 3: moves ----
import type { BatchStep, MoveBatch, MovePlan, MovePlanRow } from '@brigarr/contracts';

export const STEP_NAMES = ['backup', 'save-watch', 'move', 'rescan', 'restore', 'verify'] as const;

export function moveRow(over: Partial<MovePlanRow> & { key: string }): MovePlanRow {
  return {
    title: `Title ${over.key}`, kind: 'movie', fromPath: '/data3/Media-Server/Movies/Old', toRoot: '/data3/Media-Server/Anime Movies',
    toPath: '/data3/Media-Server/Anime Movies/Old', crossDrive: false, sizeOnDisk: 1_000_000_000, blocked: null, warning: null, ...over,
  };
}

export function movePlan(over: Partial<MovePlan> = {}): MovePlan {
  const rows = over.rows ?? [moveRow({ key: 'radarr:2', title: "Kiki's Delivery Service" })];
  const movable = rows.filter((r) => !r.blocked);
  return {
    rows, movable: movable.length, blocked: rows.length - movable.length,
    totalBytes: movable.reduce((n, r) => n + r.sizeOnDisk, 0), fingerprint: FP, ...over,
  };
}

export function steps(statuses: Array<BatchStep['status']>, messages: Array<string | null> = []): BatchStep[] {
  return STEP_NAMES.map((name, i) => ({ name, status: statuses[i] ?? 'pending', message: messages[i] ?? null, at: null }));
}

export function batch(over: Partial<MoveBatch> = {}): MoveBatch {
  return {
    id: 5, createdAt: '2026-11-22T12:00:00Z', who: 'James', mode: 'backfill', keys: ['radarr:2'], titles: ["Kiki's Delivery Service"],
    status: 'done', steps: steps(['ok', 'ok', 'ok', 'ok', 'ok', 'ok']), backups: [], snapshotNote: 'snap-2026-11-22', watch: null,
    acknowledgedBy: null, ...over,
  };
}

export const WATCH_SENTENCE =
  "Watch history didn't match after this batch: 41 of 43 entries restored for 3 users. Missing: Akira, Heat. The backfill is paused until you check it.";

export function stoppedBatch(over: Partial<MoveBatch> = {}): MoveBatch {
  return batch({
    id: 9, status: 'stopped', steps: steps(['ok', 'ok', 'ok', 'ok', 'ok', 'failed'], [null, null, null, null, null, WATCH_SENTENCE]),
    watch: { saved: 43, restored: 41, users: 3, missing: ['Akira', 'Heat'] }, backups: [{ app: 'radarr', name: 'radarr_backup.zip' }], ...over,
  });
}

export function backfillView(over: Partial<{ next: MovePlan | null; titlesLeft: number; batchesLeft: number; waitingForFolders: number; needsReview: number }> = {}) {
  return { next: movePlan(), titlesLeft: 60, batchesLeft: 3, waitingForFolders: 4, needsReview: 2, ...over };
}

// ---- UI polish: Simple mode ----
import { render as rtlRender, type RenderResult } from '@testing-library/react';
import type { ReactElement } from 'react';
import { ViewModeProvider } from '../../src/web/view-mode';

/** Renders inside the app's provider in Simple mode (pages rendered without it show Advanced). */
export function renderSimple(ui: ReactElement): RenderResult {
  return rtlRender(<ViewModeProvider initial="simple">{ui}</ViewModeProvider>);
}
