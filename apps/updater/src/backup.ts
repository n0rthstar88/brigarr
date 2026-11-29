import { execFile } from 'node:child_process';
import { readdir, rm, stat, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** tar with an argument list (never a shell); owners and modes kept. */
export async function backupDir(src: string, file: string, o: { exclude: string[] }): Promise<{ file: string; bytes: number }> {
  const ex = o.exclude.map((e) => `--exclude=./${e.replace(/^\.?\/*/, '').replace(/\/+$/, '')}`);
  try {
    await run('tar', ['-czpf', file, '--numeric-owner', ...ex, '-C', src, '.'], { maxBuffer: 8 * 1024 * 1024 });
  } catch (e) {
    await rm(file, { force: true }); // never leave a partial backup that rotation would count
    throw e;
  }
  return { file, bytes: (await stat(file)).size };
}

/** Removes everything under `dir` except the `keep` paths (relative, e.g. "metadata", "data/subtitles"). */
async function cleanExcept(dir: string, keep: string[], rel = ''): Promise<void> {
  for (const e of await readdir(join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (keep.includes(r)) continue;
    if (e.isDirectory() && keep.some((k) => k.startsWith(`${r}/`))) await cleanExcept(dir, keep, r);
    else await rm(join(dir, r), { recursive: true, force: true });
  }
}

/**
 * Puts the folder back exactly as backed up: everything not in the backup is removed first (e.g. a newer SQLite WAL the new
 * version left), except the folders the backup leaves out on purpose (`keep`, e.g. Jellyfin's metadata).
 */
export async function restoreDir(file: string, dest: string, keep: string[] = []): Promise<void> {
  await stat(file); // the backup must exist before anything is removed
  await cleanExcept(dest, keep.map((k) => k.replace(/^\.?\/*/, '').replace(/\/+$/, '')));
  await run('tar', ['-xzpf', file, '--numeric-owner', '-C', dest], { maxBuffer: 8 * 1024 * 1024 });
}

export async function rotate(dir: string, service: string, keep = 3): Promise<string[]> {
  const re = new RegExp(`^${service.replace(/[^a-z0-9_-]/g, '')}-\\d{8}-\\d{6}\\.tar\\.gz$`);
  const mine = (await readdir(dir)).filter((f) => re.test(f));
  const withTime = await Promise.all(mine.map(async (f) => ({ f, t: (await stat(join(dir, f))).mtimeMs })));
  const old = withTime.sort((a, b) => b.t - a.t).slice(keep).map((x) => x.f);
  for (const f of old) await rm(join(dir, f));
  return old;
}

/** Bytes under a folder; `exclude` = paths relative to it that a backup leaves out (e.g. Jellyfin's metadata). */
export async function dirBytes(path: string, exclude: string[] = [], rel = ''): Promise<number> {
  let total = 0;
  for (const e of await readdir(path, { withFileTypes: true })) {
    const p = join(path, e.name);
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (exclude.includes(r)) continue;
    if (e.isDirectory()) total += await dirBytes(p, exclude, r);
    else if (e.isFile()) total += (await stat(p)).size;
  }
  return total;
}

export async function freeBytes(path = '/'): Promise<number> {
  const s = await statfs(path);
  return s.bavail * s.bsize;
}

export async function exists(path: string): Promise<boolean> {
  return stat(path).then(() => true, () => false);
}
