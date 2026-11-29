import { copyFile, lstat, mkdir, realpath, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';

/**
 * The helper's two media-tree actions (parent design "File writes"): create a section (or title) folder and remove
 * Jellyfin metadata files. Nothing else can be done through it. Every path is checked before anything changes, and one
 * refused path refuses the whole call.
 */

export class HelperError extends Error {
  constructor(message: string, readonly status: 400 | 404 = 400) {
    super(message);
    this.name = 'HelperError';
  }
}

const METADATA_NAME =
  /^(tvshow|movie|season|episode)?[^/]*\.nfo$|-thumb\.jpg$|^(poster|fanart|banner|folder|landscape|logo|clearart|clearlogo|backdrop\d*)\.(jpg|jpeg|png)$|^season(\d{2}|-specials)(-poster|-banner|-fanart|-landscape)?\.(jpg|jpeg|png)$/i;
/** Media the helper never touches: the admin's video list (check-rules) plus discs, audio tracks and every subtitle format. */
const VIDEO = /\.(mkv|mk3d|mp4|m4v|avi|ts|m2ts|mts|webm|wmv|asf|mov|mpg|mpeg|m2v|vob|flv|ogm|divx|xvid|3gp|rmvb|iso|mka|flac|mp3|aac|ac3|eac3|dts|m4a|opus|ogg|wav|thd)$/i;
const SUBTITLE = /\.(srt|ass|ssa|sub|idx|vtt|sup|smi|sami|ttml|dfxp|usf|xml)$/i;
const IMAGE = /\.(jpg|jpeg|png|webp)$/i;
export const MAX_PATHS = 200;

/** Jellyfin metadata by name; never a video or subtitle file even when the name would match. */
export function isMetadataName(name: string): boolean {
  if (VIDEO.test(name) || SUBTITLE.test(name)) return false;
  return METADATA_NAME.test(name);
}

/** Jellyfin's extrafanart folder: images only. */
const isExtrafanartImage = (path: string): boolean => path.split(sep).includes('extrafanart') && IMAGE.test(path);

async function realRoots(roots: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const r of roots) {
    try {
      out.push(await realpath(r));
    } catch {
      // A root that isn't mounted can't hold anything.
    }
  }
  return out;
}

/** The real path of `path`'s parent joined with its name, if it sits strictly under one of `roots` (all real). */
async function placeUnder(path: string, roots: string[]): Promise<{ real: string; root: string }> {
  if (!isAbsolute(path) || path.split(/[\\/]/).includes('..') || path.includes('\0')) throw new HelperError('path must be absolute, without ..');
  let parent: string;
  try {
    parent = await realpath(dirname(path));
  } catch {
    throw new HelperError('parent folder not found', 404);
  }
  const real = join(parent, basename(path));
  for (const root of roots) {
    const rel = relative(root, real);
    if (rel && !rel.startsWith('..') && !isAbsolute(rel)) return { real, root };
  }
  throw new HelperError('path is outside the media roots');
}

export async function mkdirSection(path: string, roots: string[], o: { dryRun: boolean }): Promise<{ path: string; created: boolean; dryRun: boolean }> {
  const { real, root } = await placeUnder(path, await realRoots(roots));
  const depth = relative(root, real).split(sep).length;
  if (depth > 3) throw new HelperError('only a section folder or a title folder inside one');
  let exists = false;
  try {
    const st = await lstat(real);
    if (!st.isDirectory()) throw new HelperError('a file is in the way');
    exists = true;
  } catch (e) {
    if (e instanceof HelperError) throw e;
  }
  if (exists) return { path: real, created: false, dryRun: o.dryRun };
  if (!o.dryRun) await mkdir(real, { mode: 0o775 });
  return { path: real, created: true, dryRun: o.dryRun };
}

export async function removeMetadata(
  paths: string[], roots: string[], backupDir: string, o: { dryRun: boolean; now: Date },
): Promise<{ removed: string[]; backedUp: string[]; dryRun: boolean }> {
  if (paths.length === 0) throw new HelperError('no paths');
  if (paths.length > MAX_PATHS) throw new HelperError(`at most ${MAX_PATHS} paths per call`);
  const real = await realRoots(roots);
  const checked: string[] = [];
  for (const p of paths) {
    const { real: r } = await placeUnder(p, real);
    const name = basename(r);
    if (VIDEO.test(name) || SUBTITLE.test(name)) throw new HelperError(`not a metadata file: ${name}`);
    if (!isMetadataName(name) && !isExtrafanartImage(r)) throw new HelperError(`not a metadata file: ${name}`);
    let st;
    try {
      st = await lstat(r);
    } catch {
      throw new HelperError(`not found: ${name}`, 404);
    }
    if (!st.isFile()) throw new HelperError(`not a plain file: ${name}`);
    checked.push(r);
  }
  if (o.dryRun) return { removed: checked, backedUp: [], dryRun: true };
  const day = o.now.toISOString().slice(0, 10);
  const backedUp: string[] = [];
  for (const r of checked) {
    const dest = join(backupDir, day, r.replace(/^\/+/, ''));
    await mkdir(dirname(dest), { recursive: true });
    await copyFile(r, dest);
    backedUp.push(dest);
  }
  for (const r of checked) await unlink(r);
  return { removed: checked, backedUp, dryRun: false };
}
