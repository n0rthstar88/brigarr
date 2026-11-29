import {
  JELLYFIN_LIBRARIES, SAME_PLACE, SECTION_APP, rootPath,
  type Classification, type Drive, type LibraryItem, type MovePlan, type MovePlanRow, type MoveRequest, type TargetSection,
} from '@brigarr/contracts';
import type { RootFolder } from '@brigarr/clients';
import { fingerprint } from './fingerprint';
import { WRITES_OFF, type WritesOn } from './writes';

export interface MoveState {
  items: Map<string, LibraryItem>;
  classifications: Map<string, Classification>;
  roots: Record<'sonarr' | 'radarr', RootFolder[]>;
  /** drive -> free bytes, from the roots' freeSpace; null or missing = unknown */
  free: Map<string, number | null>;
  /** True when a managed Jellyfin is configured: its watch history is saved by TMDB/TVDB id. */
  managedJellyfin: boolean;
  /** The managed Jellyfin's libraries, by name -> folder paths; empty when there is no managed Jellyfin. */
  jellyfinPaths: Map<string, string[]>;
  /** Per app, whether its host is in WRITE_HOSTS. */
  writesOn: WritesOn;
}

export const BACKFILL_BATCH_SIZE = 25;
/** Cross-drive copies to one drive may use at most this share of its free space. */
const FREE_SPACE_LIMIT = 0.9;

const APP_NAME = { sonarr: 'Sonarr', radarr: 'Radarr' } as const;
const NOT_SET_UP = (app: 'sonarr' | 'radarr') => `That folder isn't set up in ${APP_NAME[app]} yet. Set it up on Folders & drives first.`;
const NOT_IN_LIBRARY = 'Not in the library any more.';
export const NO_JELLYFIN_ID = "Brigarr can't match this title in Jellyfin (no TMDB/TVDB id), so it won't move it.";
const NO_SECTION = "Pick a section: this title isn't in one of the six yet.";
const ALREADY_THERE = 'Already there.';
const NEEDS_COPY_OK = 'This is a full copy to another drive. Tick “Allow copies to another drive” to include it.';
const NOT_IN_JELLYFIN = "That folder isn't in a Jellyfin library yet. Set it up on Folders & drives first.";
/** Both backfill waits (the app's root, the Jellyfin library) are fixed on Folders & drives. */
const WAITING_FOR_FOLDERS = "That folder isn't";

export function formatBytes(bytes: number): string {
  return bytes >= 1e12 ? `${(bytes / 1e12).toFixed(1)} TB` : `${(bytes / 1e9).toFixed(1)} GB`;
}

const lastSegment = (path: string) => path.split('/').filter(Boolean).pop() ?? '';
const trimSlash = (p: string) => p.replace(/\/+$/, '');
const parentOf = (path: string) => path.replace(/\/+$/, '').replace(/\/[^/]*$/, '');

export function planMoves(req: MoveRequest, state: MoveState): MovePlan {
  const rows: MovePlanRow[] = req.keys.map((key) => {
    const item = state.items.get(key);
    const base = { key, toRoot: null, toPath: null, crossDrive: false, blocked: null, warning: null };
    if (!item) return { ...base, title: key, kind: 'movie', fromPath: '', sizeOnDisk: 0, blocked: NOT_IN_LIBRARY };
    const row: MovePlanRow = { ...base, title: item.title, kind: item.kind, fromPath: item.path, sizeOnDisk: item.sizeOnDisk };
    if (state.managedJellyfin && (item.kind === 'movie' ? item.tmdbId : item.tvdbId) === null) return { ...row, blocked: NO_JELLYFIN_ID };

    const cls = state.classifications.get(key);
    const current = cls?.section ?? SAME_PLACE[item.section];
    const section: TargetSection | null = req.section ?? current;
    if (!section) return { ...row, blocked: NO_SECTION };

    const app = SECTION_APP[section];
    if (app === 'radarr' && item.kind === 'show') return { ...row, blocked: "Shows can't go into a Movies section." };
    if (app === 'sonarr' && item.kind === 'movie') return { ...row, blocked: "Movies can't go into a Shows section." };

    const drive = req.drive ?? item.drive;
    if (!drive) return { ...row, blocked: NOT_SET_UP(app) };
    const toRoot = rootPath(drive, section);
    if (!state.roots[app].some((r) => r.path === toRoot)) return { ...row, blocked: NOT_SET_UP(app) };
    if (state.managedJellyfin && !(state.jellyfinPaths.get(JELLYFIN_LIBRARIES[section].name) ?? []).some((p) => trimSlash(p) === toRoot)) {
      return { ...row, blocked: NOT_IN_JELLYFIN };
    }

    const toPath = `${toRoot}/${lastSegment(item.path)}`;
    const filled = { ...row, toRoot, toPath, crossDrive: drive !== item.drive };
    if (parentOf(item.path) === toRoot) return { ...filled, blocked: ALREADY_THERE };
    if (filled.crossDrive && !req.allowCrossDrive) return { ...filled, blocked: NEEDS_COPY_OK };
    // A move writes to the app and, with a managed Jellyfin, to it too (watch history).
    if (!state.writesOn[app] || (state.managedJellyfin && !state.writesOn.jellyfin)) return { ...filled, blocked: WRITES_OFF };

    if (req.section !== undefined && req.section !== current) {
      return { ...filled, warning: `This also pins it to ${JELLYFIN_LIBRARIES[req.section].name}.` };
    }
    return filled;
  });

  // Cross-drive copies: the sum per destination drive must fit in 90% of its free space.
  const bytesTo = new Map<Drive, number>();
  const driveOf = (r: MovePlanRow) => r.toRoot!.split('/')[1] as Drive;
  for (const r of rows) if (r.crossDrive && !r.blocked) bytesTo.set(driveOf(r), (bytesTo.get(driveOf(r)) ?? 0) + r.sizeOnDisk);
  const out = rows.map((r) => {
    if (!r.crossDrive || r.blocked) return r;
    const drive = driveOf(r);
    const free = state.free.get(drive) ?? null;
    if (free === null) return { ...r, blocked: `Brigarr can't see how much space is free on ${drive}, so it won't copy there.` };
    if (bytesTo.get(drive)! > free * FREE_SPACE_LIMIT) return { ...r, blocked: `Not enough free space on ${drive}.` };
    const copy = `Full copy to ${drive}: ${formatBytes(r.sizeOnDisk)} (${drive} has ${formatBytes(free)} free).`;
    return { ...r, warning: r.warning ? `${copy} ${r.warning}` : copy };
  });

  const movable = out.filter((r) => !r.blocked);
  return {
    rows: out,
    movable: movable.length,
    blocked: out.length - movable.length,
    totalBytes: movable.reduce((n, r) => n + r.sizeOnDisk, 0),
    fingerprint: fingerprint(out),
  };
}

export interface BackfillResult {
  next: MovePlan | null;
  titlesLeft: number;
  batchesLeft: number;
  waitingForFolders: number;
  needsReview: number;
}

/** Same-drive moves into the new section folders, 25 at a time. A title's drive never changes. */
export function backfillPlan(state: MoveState): BackfillResult {
  const candidates: { item: LibraryItem; section: TargetSection }[] = [];
  let needsReview = 0;
  for (const item of state.items.values()) {
    const cls = state.classifications.get(item.key);
    if (!cls || !item.drive) continue;
    if (cls.section === null) { needsReview++; continue; }
    if (SAME_PLACE[item.section] === cls.section) continue;
    candidates.push({ item, section: cls.section });
  }
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  // Titles leaving Kids go last (spec 8b: James decides on them before the last batches).
  const leavesKids = (c: { item: LibraryItem; section: TargetSection }) =>
    (c.item.section === 'kids-movies' || c.item.section === 'kids-shows') && c.section !== 'kids-movies' && c.section !== 'kids-shows' ? 1 : 0;
  candidates.sort((a, b) =>
    leavesKids(a) - leavesKids(b) ||
    cmp(a.item.drive!, b.item.drive!) || cmp(a.section, b.section) || cmp(a.item.sortTitle, b.item.sortTitle) || cmp(a.item.key, b.item.key));

  const all = planMoves({ keys: candidates.map((c) => c.item.key), allowCrossDrive: false }, state);
  const waitingForFolders = all.rows.filter((r) => r.blocked?.startsWith(WAITING_FOR_FOLDERS)).length;
  // With writes off the titles still count as left; the next batch's rows then say why they can't move.
  const keys = all.rows.filter((r) => !r.blocked || r.blocked === WRITES_OFF).map((r) => r.key);
  // A batch never mixes titles leaving Kids with other titles (live batch 5: Barbie filled the last slot).
  const leaving = new Set(candidates.filter((c) => leavesKids(c)).map((c) => c.item.key));
  const regular = keys.filter((k) => !leaving.has(k));
  const out = keys.filter((k) => leaving.has(k));
  const batch = regular.length ? regular : out;

  return {
    next: batch.length ? planMoves({ keys: batch.slice(0, BACKFILL_BATCH_SIZE), allowCrossDrive: false }, state) : null,
    titlesLeft: keys.length,
    batchesLeft: Math.ceil(regular.length / BACKFILL_BATCH_SIZE) + Math.ceil(out.length / BACKFILL_BATCH_SIZE),
    waitingForFolders,
    needsReview,
  };
}
