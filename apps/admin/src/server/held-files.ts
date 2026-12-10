import { lstat, realpath, rmdir, unlink } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { ClientError, type ArrWriter, type ImportCandidate, type ManualImportFile, type QueueItem } from '@brigarr/clients';
import type { HeldFile, HeldJob } from '@brigarr/contracts';
import { isHarmlessName } from './check-rules';
import type { DownloadsDb } from './downloads-db';
import { PathError, resolveInRoots } from './probe';

/** Shared by the release worker and James's decisions on held copies: the only two ways a held file reaches the library. */

export type App = 'sonarr' | 'radarr';
export const APP_NAME: Record<App, string> = { sonarr: 'Sonarr', radarr: 'Radarr' };
/** The script's fallback marker (deploy/sabnzbd/brigarr_hook.py). */
export const MARKER = '.brigarr-unchecked.json';

/** Safe for the server log and the browser: our own messages, else just the error's name. */
export const errText = (e: unknown): string =>
  e instanceof ClientError || e instanceof PathError ? e.message : e instanceof Error ? e.name : 'error';

export interface PlanCtx {
  arr: Record<App, Pick<ArrWriter, 'queue' | 'manualImportCandidates'>>;
  db: Pick<DownloadsDb, 'getManual'>;
  /** Complete and held roots: the held path must still resolve inside one. */
  allRoots: readonly string[];
}

/**
 * The candidate rejections that only say the app could not tell which title or episode a file is (Sonarr v4 / Radarr
 * v5 texts, anchored). The candidates are always asked by folder alone: given a title id, Sonarr and Radarr ignore the
 * folder and list that title's library files instead (seen live 2026-12-04, which broke every named import). So when
 * James names the title, these rejections are expected and set aside (his title and episodes replace the app's
 * guess); any other rejection (sample, not an upgrade, …) still refuses the lot unless he chose Import all.
 */
export const PARSE_REJECTIONS: readonly RegExp[] = [
  /^Unknown Series$/i,
  /^Unknown Movie$/i,
  /^Unable to parse file$/i,
  /^Unable to parse episode info from file name$/i,
  /^Unable to identify correct episode\(s\) using release name and scene mapping$/i,
  /^Invalid season or episode$/i,
  /^Episode [^;]* was not found in the parsed episodes$/i,
];
export const isParseRejection = (r: string): boolean => PARSE_REJECTIONS.some((re) => re.test(r.trim()));

/** James named the title on the Import screen: these ids replace the queue item's or the manual record's. */
export interface ExplicitTarget {
  titleId: number;
  /** Sonarr: the season every picked episode is in, when they are all in one (sent as seasonNumber). */
  season?: number;
  /** Sonarr: episode ids per file, by resolved path. */
  episodes: ReadonlyMap<string, readonly number[]>;
  /** Attach the download's id (only when the target app is the one tracking it). */
  withDownloadId: boolean;
  /** R51: when James's title is the queue item's own title in the same app, the picks stay within its episodes. */
  allowedEpisodes?: ReadonlySet<number>;
  /**
   * Import all (James 2026-12-04: "overrides all restrictions"): the app's rejections, files it sees that Brigarr
   * didn't check, and the queue item's episode limit are all set aside. The files must still be offered by the app
   * (they are in the download's folder) and each Sonarr file still needs episodes.
   */
  override?: boolean;
}

export type ImportPlan =
  | { ok: true; files: ManualImportFile[]; titleId: number }
  /** `queueGone`: a tracked download its app no longer has in its queue. */
  | { ok: false; note: string; names?: string[]; queueGone?: boolean }
  | { ok: 'later'; why: string };

/**
 * The exact ManualImportFile list for `wanted` (harmless side files are left to the app), or a refusal on any doubt:
 * the app's queue item (tracked) or James's named title (manual) says who the files belong to; every candidate the
 * app sees in the folder must be a checked file of the job; every wanted file must be offered, unrejected, matched
 * to that title (and, in Sonarr, to episodes this download was for). Never a subset: one problem refuses the lot.
 */
export async function planImport(
  ctx: PlanCtx, row: HeldJob, app: App, wanted: readonly HeldFile[], explicit: ExplicitTarget | null = null,
): Promise<ImportPlan> {
  const real = await resolveInRoots(row.path, ctx.allRoots).catch(() => null);
  if (real === null) return { ok: false, note: 'The held files are no longer where Brigarr left them' };

  let titleId: number;
  let allowedEpisodes: Set<number> | null = null;
  let named: Map<string, number[]> = new Map();
  let withDownloadId = explicit?.withDownloadId ?? true;
  if (explicit) {
    titleId = explicit.titleId;
    allowedEpisodes = explicit.allowedEpisodes ? new Set(explicit.allowedEpisodes) : null;
    // Sonarr throws (NullReferenceException) on a download id it no longer tracks: send it only while it's queued.
    if (withDownloadId && row.downloadId !== null) {
      let queue: QueueItem[];
      try {
        queue = await ctx.arr[app].queue();
      } catch (e: unknown) {
        return { ok: 'later', why: errText(e) };
      }
      const id = row.downloadId.toLowerCase();
      withDownloadId = queue.some((q) => q.downloadId?.toLowerCase() === id);
    }
  } else if (row.downloadId !== null) {
    let queue: QueueItem[];
    try {
      queue = await ctx.arr[app].queue();
    } catch (e: unknown) {
      return { ok: 'later', why: errText(e) };
    }
    const id = row.downloadId.toLowerCase();
    const item = queue.find((q) => q.downloadId?.toLowerCase() === id);
    if (!item || item.titleId === null) {
      return { ok: false, note: `No longer in ${APP_NAME[app]}'s queue, so the title can't be confirmed`, queueGone: true };
    }
    titleId = item.titleId;
    allowedEpisodes = new Set(item.episodeIds);
  } else {
    const intended = ctx.db.getManual(row.nzoId)?.intended;
    if (!intended || intended.app !== app) return { ok: false, note: 'No title on record for this download' };
    titleId = intended.id;
    named = new Map(intended.files.filter((f) => f.episodeIds?.length).map((f) => [basename(f.path), f.episodeIds!]));
  }

  const st = await lstat(real);
  const folder = st.isDirectory() ? row.path : dirname(row.path);
  // By folder alone, always (see PARSE_REJECTIONS): with a title id the apps answer with the title's library files.
  const candidates = await ctx.arr[app].manualImportCandidates({ folder });
  const override = explicit?.override === true;
  const byPath = new Map<string, ImportCandidate>(candidates.map((c) => [resolve(c.path), c]));
  const checked = new Set(row.files.map((f) => resolve(f.path)));
  const stray = candidates.filter((c) => !checked.has(resolve(c.path))).map((c) => c.name);
  if (stray.length && !override) return { ok: false, note: `${APP_NAME[app]} sees files that were not checked: ${stray.join(', ')}` };

  const out: ManualImportFile[] = [];
  for (const f of wanted.filter((x) => !isHarmlessName(x.name))) {
    const c = byPath.get(resolve(f.path));
    if (!c && override) continue;
    if (!c) return { ok: false, note: `${APP_NAME[app]} does not offer this file for import`, names: [f.name] };
    const blocking = override ? [] : explicit ? c.rejections.filter((r) => !isParseRejection(r)) : c.rejections;
    if (blocking.length) return { ok: false, note: `${APP_NAME[app]} rejected it: ${blocking.join('; ')}`, names: [f.name] };
    // James's named title wins over whatever the app guessed from the name.
    if (!explicit) {
      if (c.titleId !== null && c.titleId !== titleId) return { ok: false, note: `${APP_NAME[app]} matched it to a different title`, names: [f.name] };
      if (row.downloadId !== null && c.titleId === null) return { ok: false, note: `${APP_NAME[app]} could not match it to the title`, names: [f.name] };
    }
    let episodeIds: number[] | undefined;
    if (app === 'sonarr') {
      const picked = explicit?.episodes.get(resolve(f.path));
      episodeIds = picked ? [...picked] : explicit ? [] : named.get(f.name) ?? (c.titleId === titleId ? c.episodeIds : []);
      if (episodeIds.length === 0) return { ok: false, note: 'Sonarr could not tell which episodes this is', names: [f.name] };
      if (allowedEpisodes && !override && !episodeIds.every((e) => allowedEpisodes!.has(e))) {
        return { ok: false, note: 'Sonarr matched it to episodes this download was not for', names: [f.name] };
      }
    }
    out.push({
      path: c.path, titleId, ...(episodeIds ? { episodeIds } : {}), quality: c.quality, languages: c.languages, releaseGroup: c.releaseGroup,
      ...(row.downloadId !== null && withDownloadId ? { downloadId: row.downloadId } : {}),
    });
  }
  if (out.length === 0) return { ok: false, note: 'Nothing to import' };
  return { ok: true, files: out, titleId };
}

/**
 * Where `p` really is when no part of it below its held root is a link, else null. Held roots may themselves be
 * links (as configured); nothing under them is followed.
 */
async function insideHeld(p: string, heldRoots: readonly string[]): Promise<string | null> {
  const abs = resolve(p);
  for (const h of heldRoots) {
    const root = resolve(h);
    if (!abs.startsWith(root + sep)) continue;
    const realRoot = await realpath(root).catch(() => null);
    const realDir = await realpath(dirname(abs)).catch(() => null);
    if (realRoot === null || realDir === null) return null;
    const expected = realRoot + abs.slice(root.length);
    // dirname(expected) must be the real parent: then no folder between the root and the file is a link.
    return realDir === dirname(expected) && expected !== realRoot ? expected : null;
  }
  return null;
}

/**
 * R9: delete one held file. Only inside a held root, and never through a link: a link is removed itself (its target
 * is untouched), a folder or anything else is left. Returns false when it was not deleted (gone counts as deleted).
 */
export async function deleteHeldFile(p: string, heldRoots: readonly string[]): Promise<boolean> {
  const real = await insideHeld(p, heldRoots);
  if (real === null) return false;
  const st = await lstat(real).catch(() => null);
  if (st === null) return true;
  if (!st.isFile() && !st.isSymbolicLink()) return false;
  return unlink(real).then(() => true, () => false);
}

/** Is `p` inside a held root with no link below that root (the folder itself may be the job)? */
export async function isInsideHeld(p: string, heldRoots: readonly string[]): Promise<boolean> {
  return (await insideHeld(p, heldRoots)) !== null;
}

/**
 * Deletes the given held files (deleteHeldFile rules), then the sub-folders of the job folder they leave empty
 * (deepest first, never recursive, never through a link). `kept` lists what could not be deleted.
 */
export async function deleteHeldFiles(paths: readonly string[], jobPath: string, heldRoots: readonly string[]): Promise<{ deleted: string[]; kept: string[] }> {
  const deleted: string[] = [];
  const kept: string[] = [];
  const top = resolve(jobPath);
  const dirs = new Set<string>();
  for (const p of paths) {
    ((await deleteHeldFile(p, heldRoots)) ? deleted : kept).push(p);
    for (let d = dirname(resolve(p)); d.startsWith(top + sep); d = dirname(d)) dirs.add(d);
  }
  for (const d of [...dirs].sort((a, b) => b.length - a.length)) {
    const real = await insideHeld(d, heldRoots);
    if (real === null || !(await lstat(real).catch(() => null))?.isDirectory()) continue;
    await rmdir(real).catch(() => {});
  }
  return { deleted, kept };
}

/** After a job is finished: remove our marker and the folders that are now empty. Never a recursive delete. */
export async function cleanupHeld(row: Pick<HeldJob, 'path'>, heldRoots: readonly string[]): Promise<void> {
  const realHeld = await Promise.all(heldRoots.map((h) => realpath(h).catch(() => null)));
  const parent = dirname(row.path);
  const parentReal = await realpath(parent).catch(() => null);
  if (parentReal === null || !realHeld.includes(dirname(parentReal))) return; // only inside held/<x>/
  const tryRm = async (fn: () => Promise<void>) => fn().catch(() => {});
  const st = await lstat(row.path).catch(() => null);
  if (st?.isDirectory()) {
    if ((await lstat(join(row.path, MARKER)).catch(() => null))?.isFile()) await tryRm(() => unlink(join(row.path, MARKER)));
    await tryRm(() => rmdir(row.path));
  }
  if (parent !== row.path && (await lstat(join(parent, MARKER)).catch(() => null))?.isFile()) await tryRm(() => unlink(join(parent, MARKER)));
  await tryRm(() => rmdir(parent));
}
