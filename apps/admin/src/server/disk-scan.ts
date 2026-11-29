import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

/** A title-level folder under a section root, with every file in it (read only). */
export interface DiskFolder {
  path: string;
  root: string;
  /** Paths relative to `path`, sorted; symlinks are never followed or listed. */
  files: { rel: string; bytes: number }[];
}

/** Lower-case, no doubled or trailing slashes: for comparing paths only, never for showing them or calling an app. */
export function normPath(p: string): string {
  return p.replace(/\/{2,}/g, '/').replace(/\/+$/, '').toLowerCase();
}

/** Files at most this many path segments below a title folder (Season 1/Featurettes/x.mkv is 3). */
const MAX_SEGMENTS = 3;

async function walk(dir: string, rel: string, depth: number, out: { rel: string; bytes: number }[]): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    const childRel = rel ? `${rel}/${e.name}` : e.name;
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) {
      if (depth + 1 < MAX_SEGMENTS) await walk(join(dir, e.name), childRel, depth + 1, out);
    } else if (e.isFile()) {
      out.push({ rel: childRel, bytes: (await stat(join(dir, e.name))).size });
    }
  }
}

/**
 * Every direct child folder of each root. A root that can't be read is an error (the others are still scanned); a title
 * folder that can't be read is listed in `unreadable` and left out, so the checks can skip just that folder.
 */
export async function scanRoots(roots: string[]): Promise<{ folders: DiskFolder[]; errors: string[]; unreadable: string[] }> {
  const folders: DiskFolder[] = [];
  const errors: string[] = [];
  const unreadable: string[] = [];
  for (const root of roots) {
    let children;
    try {
      children = await readdir(root, { withFileTypes: true });
    } catch {
      errors.push(`cannot read ${root}`);
      continue;
    }
    for (const c of children) {
      if (!c.isDirectory() || c.isSymbolicLink()) continue;
      const path = join(root, c.name);
      const files: { rel: string; bytes: number }[] = [];
      try {
        await walk(path, '', 0, files);
      } catch {
        unreadable.push(path);
        continue;
      }
      files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
      folders.push({ path, root, files });
    }
  }
  folders.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { folders, errors, unreadable };
}
