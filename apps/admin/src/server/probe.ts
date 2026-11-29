import { execFile } from 'node:child_process';
import { lstat, readdir, realpath, stat } from 'node:fs/promises';
import { basename, join, resolve, sep } from 'node:path';
import type { ProbeFile, ProbeStream } from '@brigarr/contracts';

/** Runs a program with arguments. No shell: every argument reaches the program as given. */
export type Runner = (file: string, args: string[], opts: { timeoutMs: number }) => Promise<string>;

export const defaultRunner: Runner = (file, args, { timeoutMs }) =>
  new Promise((res, rej) => {
    execFile(file, args, { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, encoding: 'utf8' }, (err, stdout) => {
      if (err) rej(err);
      else res(stdout);
    });
  });

const PROBE_TIMEOUT_MS = 30_000;

interface RawStream {
  index?: number;
  codec_name?: string;
  codec_type?: string;
  width?: number;
  height?: number;
  disposition?: { forced?: number; attached_pic?: number };
  tags?: Record<string, string>;
}

function tag(tags: Record<string, string> | undefined, key: string): string | null {
  if (!tags) return null;
  // ffprobe tag keys are not consistently cased across containers.
  const k = Object.keys(tags).find((t) => t.toLowerCase() === key);
  const v = k === undefined ? undefined : tags[k];
  return v === undefined || v === '' ? null : v;
}

function streamType(t: string | undefined): ProbeStream['type'] {
  return t === 'video' || t === 'audio' || t === 'subtitle' ? t : 'other';
}

export async function probeFile(path: string, run: Runner = defaultRunner): Promise<ProbeFile> {
  // `--` ends option parsing so a name that starts with a dash is still a path.
  const out = await run('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file', '-print_format', 'json', '-show_format', '-show_streams', '--', path], {
    timeoutMs: PROBE_TIMEOUT_MS,
  });
  const json = JSON.parse(out) as { streams?: RawStream[]; format?: { duration?: string } };
  const bytes = (await stat(path)).size;
  const duration = json.format?.duration === undefined ? NaN : Number(json.format.duration);
  const streams = (json.streams ?? []).map(
    (s, i): ProbeStream => ({
      index: s.index ?? i,
      // Cover art in audio files and posters are "video" streams to ffprobe; they are pictures, not video.
      type: s.disposition?.attached_pic === 1 ? 'other' : streamType(s.codec_type),
      codec: s.codec_name ?? 'unknown',
      // A missing tag stays null (the check treats null as und); never invent 'und'.
      language: tag(s.tags, 'language'),
      title: tag(s.tags, 'title'),
      forced: s.disposition?.forced === 1,
      width: typeof s.width === 'number' ? s.width : null,
      height: typeof s.height === 'number' ? s.height : null,
    }),
  );
  return { path, name: basename(path), bytes, durationSec: Number.isFinite(duration) ? duration : null, streams };
}

export interface JobEntry {
  path: string;
  name: string;
  bytes: number;
  /** 'link' = a symlink (never followed); 'other' = fifo, socket, device. Only 'file' can be checked. */
  kind: 'file' | 'link' | 'other';
}

/** Every entry under `dir`, recursively. Symlinks are reported, never followed; real directories are walked. */
export async function listJob(dir: string): Promise<JobEntry[]> {
  const out: JobEntry[] = [];
  const walk = async (d: string): Promise<void> => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isSymbolicLink()) out.push({ path: p, name: e.name, bytes: 0, kind: 'link' });
      else if (e.isDirectory()) await walk(p);
      else if (e.isFile()) out.push({ path: p, name: e.name, bytes: (await lstat(p)).size, kind: 'file' });
      else out.push({ path: p, name: e.name, bytes: 0, kind: 'other' });
    }
  };
  await walk(dir);
  return out;
}

export class PathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PathError';
  }
}

const within = (p: string, root: string): boolean => p === root || p.startsWith(root.endsWith(sep) ? root : root + sep);

/** The real path of `path`, which must be a root or inside one once symlinks are resolved. */
export async function resolveInRoots(path: string, roots: readonly string[]): Promise<string> {
  let real: string;
  try {
    real = await realpath(path);
  } catch {
    throw new PathError(`Path does not exist or cannot be resolved: ${path}`);
  }
  for (const r of roots) {
    let realRoot: string;
    try {
      realRoot = await realpath(r);
    } catch {
      continue;
    }
    if (within(real, realRoot)) return real;
  }
  throw new PathError(`Path is outside the configured folders: ${path}`);
}

export interface SabRoots {
  complete: string[];
  /** complete root → held root on the same drive */
  held: Record<string, string>;
}

/** The held folder on the same drive as a job under one of the complete roots. */
export function heldDirFor(jobDir: string, roots: SabRoots): string {
  const job = resolve(jobDir);
  for (const c of roots.complete) {
    const root = resolve(c);
    if (job !== root && within(job, root)) {
      const held = roots.held[c];
      if (held === undefined) throw new PathError(`No held folder configured for ${c}`);
      return held;
    }
  }
  throw new PathError(`Job folder is not under a complete folder: ${jobDir}`);
}
