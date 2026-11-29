import { IMAGE_FILE, IMAGE_SIZES } from '@brigarr/clients';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** TMDB images fetched by the server and kept on disk, so guests' browsers only ever talk to our site. */
export function createImageCache(deps: { dir: string; maxBytes: number; tmdb: { image(size: string, file: string): Promise<{ contentType: string; body: Uint8Array }> } }) {
  let total: number | null = null;
  const inFlight = new Map<string, Promise<{ contentType: string; body: Uint8Array }>>();

  async function files(): Promise<{ path: string; size: number; mtime: number }[]> {
    const out: { path: string; size: number; mtime: number }[] = [];
    for (const size of IMAGE_SIZES) {
      let names: string[] = [];
      try { names = await readdir(join(deps.dir, size)); } catch { continue; }
      for (const n of names) {
        const p = join(deps.dir, size, n);
        try { const s = await stat(p); out.push({ path: p, size: s.size, mtime: s.mtimeMs }); } catch { /* gone */ }
      }
    }
    return out;
  }

  async function evict(): Promise<void> {
    if (total === null) total = (await files()).reduce((n, f) => n + f.size, 0);
    if (total <= deps.maxBytes) return;
    const all = (await files()).sort((a, b) => a.mtime - b.mtime);
    total = all.reduce((n, f) => n + f.size, 0);
    for (const f of all) {
      if (total <= deps.maxBytes) break;
      await unlink(f.path).catch(() => undefined);
      total -= f.size;
    }
  }

  async function get(size: string, file: string): Promise<{ contentType: string; body: Uint8Array }> {
    if (!IMAGE_SIZES.has(size) || !IMAGE_FILE.test(file)) throw new Error('image: not allowed');
    const name = file.slice(1);
    const path = join(deps.dir, size, name);
    const contentType = name.endsWith('.png') ? 'image/png' : 'image/jpeg';
    try {
      return { contentType, body: new Uint8Array(await readFile(path)) };
    } catch {
      // Not cached yet.
    }
    // One fetch per file at a time; written under a temporary name and renamed, so no reader sees half a file.
    let p = inFlight.get(path);
    if (!p) {
      p = (async () => {
        const img = await deps.tmdb.image(size, file);
        await mkdir(join(deps.dir, size), { recursive: true });
        const tmp = join(deps.dir, size, `.${name}.${randomBytes(6).toString('hex')}.tmp`);
        await writeFile(tmp, img.body);
        await rename(tmp, path);
        if (total !== null) total += img.body.length;
        await evict();
        return { contentType, body: img.body };
      })().finally(() => inFlight.delete(path));
      inFlight.set(path, p);
    }
    return p;
  }

  return { get };
}

export type ImageCache = ReturnType<typeof createImageCache>;
