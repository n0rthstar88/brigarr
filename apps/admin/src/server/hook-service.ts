import { lstat, mkdir, realpath, rename as fsRename, rmdir } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { ArrWriter, EpisodeInfo, QueueItem } from '@brigarr/clients';
import type { Expectation, FileCheck, HeldJob, HeldReason, HookRequest, HookResponse, JobVerdict, ProbeFile } from '@brigarr/contracts';
import { checkFile, guessEpisodes, isHarmlessName, isJunkName, jobVerdict } from './check-rules';
import type { DownloadsDb } from './downloads-db';
import { PathError, heldDirFor, listJob, resolveInRoots, type JobEntry, type SabRoots } from './probe';

type App = 'sonarr' | 'radarr';
const APPS: readonly App[] = ['sonarr', 'radarr'];

export interface Evaluation {
  verdict: JobVerdict;
  reason: HeldReason | null;
  files: FileCheck[];
  app: App | null;
  queueItem: QueueItem | null;
  /** The apps answered but none lists this download yet (it can finish before the app's next poll of SABnzbd). */
  waitingForApp?: boolean;
}

export interface HookJob {
  nzoId: string;
  name: string;
  category: string;
  dir: string;
}

export interface HookService {
  /** Check a finished SABnzbd job; anything that isn't a clean pass of a tracked job is moved into held/ and recorded. */
  handle(req: HookRequest): Promise<HookResponse>;
  /** The check alone: no rename, no row. Never throws once `dir` is inside a complete or held root (fails closed instead). */
  evaluate(job: HookJob): Promise<Evaluation>;
  /** The same file checks for a job path inside a complete or held root, against a given expectation (the Import screen). */
  check(path: string, exp: CheckExpectation): Promise<FileCheck[]>;
}

/** What the files of a job should be. `facts` null = title unknown (no runtime, no original language). */
export interface CheckExpectation {
  kind: Expectation['kind'];
  facts: { runtimeMin: number | null; originalLanguage: string | null } | null;
  /** Episodes in one file; default from its name (guessEpisodes), at least 1. */
  episodesInFile?: (path: string, name: string) => number | undefined;
  /** Sonarr's own runtime for the episodes in one file, summed; undefined falls back to runtimeMin x episodes. */
  fileRuntimeMin?: (path: string, name: string) => number | undefined;
}

/** Summed Sonarr runtime of these episodes; undefined unless every one is found with a runtime. */
export function runtimeOfEpisodes(all: readonly EpisodeInfo[], ids: readonly number[]): number | undefined {
  if (ids.length === 0) return undefined;
  let total = 0;
  for (const id of ids) {
    const r = all.find((e) => e.id === id)?.runtimeMin;
    if (typeof r !== 'number' || r <= 0) return undefined;
    total += r;
  }
  return total;
}

/** The same, for a file name's SxxEyy guess (no season, or an episode Sonarr doesn't list: undefined). */
export function runtimeFromName(all: readonly EpisodeInfo[], name: string): number | undefined {
  const g = guessEpisodes(name);
  if (g.season === null || g.episodes.length === 0) return undefined;
  const ids: number[] = [];
  for (const n of g.episodes) {
    const e = all.find((x) => x.season === g.season && x.episode === n);
    if (!e) return undefined;
    ids.push(e.id);
  }
  return runtimeOfEpisodes(all, ids);
}

export interface HookServiceDeps {
  db: DownloadsDb;
  probe: (path: string) => Promise<ProbeFile>;
  /** `episodes` (Sonarr) gives per-episode runtimes; without it the series runtime is used. */
  arr: Record<App, Pick<ArrWriter, 'queue' | 'title'> & Partial<Pick<ArrWriter, 'episodes'>>>;
  roots: SabRoots;
  /** Same-drive rename only; never copy + delete. */
  rename?: (from: string, to: string) => Promise<void>;
  /** Wait between rename tries (tests pass a no-op). */
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
}

/**
 * Errors a CIFS share gives while SABnzbd (another SMB client, on 103) still has the job folder open (live 2026-11-28,
 * Home Alone: EACCES). Tried again a few times; after that the hook script moves the job itself (same client as SABnzbd).
 */
const SHARE_BUSY = new Set(['EACCES', 'EBUSY', 'EPERM']);
const RENAME_TRIES = 5;
const RENAME_WAIT_MS = 3000;

/** SABnzbd's category for downloads James adds by hand (Add a download); every other category is an app's. */
const MANUAL_CATEGORY = 'manual';

const held = (reason: HeldReason, rest: Partial<Evaluation> = {}): Evaluation => ({
  verdict: 'held', reason, files: [], app: null, queueItem: null, ...rest,
});

const UNREADABLE = 'The file could not be read (ffprobe failed), so nothing about it is confirmed';
const NOT_A_FILE = 'link or special file not checked';

/** A job folder is complete/<cat>/<job> (or deeper): never a complete root or a category folder (R34). */
function assertJobDepth(dir: string, roots: SabRoots): void {
  for (const c of roots.complete) {
    const rel = relative(resolve(c), dir);
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) continue;
    if (rel.split(sep).length >= 2) return;
  }
  throw new PathError(`Not a job folder (must be complete/<category>/<job>): ${dir}`);
}

/** The configured complete roots by their real paths (as resolveInRoots compares), each with its held root. */
async function realRoots(roots: SabRoots): Promise<SabRoots> {
  const out: SabRoots = { complete: [], held: {} };
  for (const c of roots.complete) {
    const r = await realpath(c).catch(() => null);
    if (r === null || roots.held[c] === undefined) continue;
    out.complete.push(r);
    out.held[r] = roots.held[c]!;
  }
  return out;
}

interface Located {
  path: string;
  kind: 'dir' | JobEntry['kind'];
}

/**
 * What is at the job path, inside `roots`. A symlink at the job path is never followed: its parent must be inside a
 * root and the link itself is what gets checked (not-verified) and moved. A folder is walked; a single file is the job.
 */
async function locate(path: string, roots: readonly string[]): Promise<Located> {
  const p = path.length > 1 ? path.replace(/\/+$/, '') : path;
  const st = await lstat(p).catch(() => null);
  if (st?.isSymbolicLink()) {
    return { path: join(await resolveInRoots(dirname(p), roots), basename(p)), kind: 'link' };
  }
  const real = await resolveInRoots(p, roots);
  const rs = await lstat(real);
  return { path: real, kind: rs.isDirectory() ? 'dir' : rs.isFile() ? 'file' : 'other' };
}

async function entries(loc: Located): Promise<JobEntry[]> {
  if (loc.kind === 'dir') return listJob(loc.path);
  const bytes = loc.kind === 'file' ? (await lstat(loc.path)).size : 0;
  return [{ path: loc.path, name: basename(loc.path), bytes, kind: loc.kind }];
}

export function createHookService(deps: HookServiceDeps): HookService {
  const rename = deps.rename ?? fsRename;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  /** true = moved; false = the share kept refusing (nothing moved). Any other error is thrown. */
  async function renameWhenFree(from: string, to: string): Promise<boolean> {
    for (let i = 1; ; i++) {
      try {
        await rename(from, to);
        return true;
      } catch (e) {
        if (!SHARE_BUSY.has((e as NodeJS.ErrnoException).code ?? '')) throw e;
        if (i >= RENAME_TRIES) return false;
        await sleep(RENAME_WAIT_MS);
      }
    }
  }
  const now = deps.now ?? (() => new Date());
  const allRoots = [...deps.roots.complete, ...Object.values(deps.roots.held)];

  /** The app tracking this download; 'unknown' when it isn't found and a queue couldn't be read. */
  async function findTracked(nzoId: string): Promise<{ app: App; item: QueueItem } | null | 'unknown'> {
    const id = nzoId.toLowerCase();
    const queues = await Promise.allSettled(APPS.map((a) => deps.arr[a].queue()));
    for (const [i, q] of queues.entries()) {
      if (q.status !== 'fulfilled') continue;
      const item = q.value.find((x) => x.downloadId !== null && x.downloadId.toLowerCase() === id);
      if (item) return { app: APPS[i]!, item };
    }
    return queues.some((q) => q.status === 'rejected') ? 'unknown' : null;
  }

  /** Every entry of the job through the check rules (R16). All but known side files and junk are probed; a probe failure holds the file. */
  async function checkAll(loc: Located, app: App, titleId: number): Promise<FileCheck[]> {
    const facts = await deps.arr[app].title(titleId);
    if (app !== 'sonarr') return checkEntries(loc, { kind: 'movie', facts });
    // Per-episode runtimes when Sonarr gives them; a failed read only means the series runtime is used.
    const list = await deps.arr.sonarr.episodes?.(titleId).catch(() => [] as EpisodeInfo[]) ?? [];
    return checkEntries(loc, { kind: 'episode', facts, fileRuntimeMin: (_p, name) => runtimeFromName(list, name) });
  }

  async function checkEntries(loc: Located, want: CheckExpectation): Promise<FileCheck[]> {
    const out: FileCheck[] = [];
    for (const f of await entries(loc)) {
      const exp: Expectation = {
        kind: want.kind,
        runtimeMin: want.facts?.runtimeMin ?? null,
        episodesInFile: want.kind === 'episode' ? want.episodesInFile?.(f.path, f.name) || guessEpisodes(f.name).episodes.length || 1 : 1,
        fileRuntimeMin: want.kind === 'episode' ? want.fileRuntimeMin?.(f.path, f.name) ?? null : null,
        originalLanguage: want.facts?.originalLanguage ?? null,
      };
      const stub: ProbeFile = { path: f.path, name: f.name, bytes: f.bytes, durationSec: null, streams: [] };
      if (f.kind !== 'file') {
        // Never followed or probed (R33): a link could point anywhere, a fifo could hang ffprobe.
        out.push({ ...checkFile(stub, exp), verdict: 'not-verified', reasons: [], language: 'not-verified', notes: [NOT_A_FILE] });
        continue;
      }
      // Known side files and junk are decided by name; every other file is probed (R32).
      if (isHarmlessName(f.name) || isJunkName(f.name)) {
        out.push(checkFile(stub, exp));
        continue;
      }
      let probed: ProbeFile | null = null;
      try {
        probed = await deps.probe(f.path);
      } catch {
        probed = null;
      }
      if (probed) {
        out.push(checkFile(probed, exp));
      } else {
        const c = checkFile(stub, exp);
        out.push({ ...c, verdict: c.verdict === 'pass' ? 'not-verified' : c.verdict, language: 'not-verified', notes: [...c.notes, UNREADABLE] });
      }
    }
    return out;
  }

  async function evaluate(job: HookJob): Promise<Evaluation> {
    const loc = await locate(job.dir, allRoots);
    let app: App | null = null;
    let queueItem: QueueItem | null = null;
    try {
      const tracked = await findTracked(job.nzoId);
      if (tracked === 'unknown') return held('unchecked');
      let titleId: number;
      if (tracked) {
        app = tracked.app;
        queueItem = tracked.item;
        if (queueItem.titleId === null) return held('unknown-title', { app, queueItem });
        titleId = queueItem.titleId;
      } else {
        const manual = deps.db.getManual(job.nzoId);
        // A job in an app's category that no app lists yet: the app grabbed it but hasn't polled SABnzbd since (a fast
        // download finishes first). Unchecked, so the worker checks it again; only a hand-added job is unknown.
        if (!manual?.intended) return job.category === MANUAL_CATEGORY ? held('unknown-title') : held('unchecked', { waitingForApp: true });
        app = manual.intended.app;
        titleId = manual.intended.id;
      }
      const files = await checkAll(loc, app, titleId);
      const { verdict, reason } = jobVerdict(files);
      return { verdict, reason, files, app, queueItem };
    } catch {
      // Fail closed: an app or the disk failing mid-check never lets a job through.
      return held('unchecked', { app, queueItem });
    }
  }

  async function handle(req: HookRequest): Promise<HookResponse> {
    // SABnzbd/app failure handling stays as it is for failed jobs.
    if (req.ppStatus !== 0) return { decision: 'pass' };
    const existing = deps.db.getByNzo(req.nzoId);
    if (existing) return { decision: 'held', reason: existing.reason, heldPath: existing.path };

    const roots = await realRoots(deps.roots);
    const dir = (await locate(req.dir, roots.complete)).path;
    assertJobDepth(dir, roots);
    const heldRoot = heldDirFor(dir, roots);
    const ev = await evaluate({ nzoId: req.nzoId, name: req.name, category: req.category, dir });
    if (ev.verdict === 'pass' && ev.queueItem) return { decision: 'pass' };

    // A passing manual job is still held: no app tracks it, so Brigarr imports it (status ready, reason passed).
    const reason: HeldReason = ev.verdict === 'pass' ? 'passed' : (ev.reason ?? 'unknown-title');
    const status: HeldJob['status'] = ev.verdict === 'pass' ? 'ready' : 'waiting';
    const parent = join(heldRoot, req.nzoId);
    const target = join(parent, basename(dir));
    await mkdir(parent, { recursive: true });
    const taken = await lstat(target).then(() => true, () => false);
    if (taken) throw new Error(`held target already exists: ${target}`);
    // The rename happens before the row: a crash in between leaves a folder the release worker adopts.
    // Still refused after the tries: answer held with no row and no path. The hook then finds the job still there and
    // moves it into held/ itself with the unchecked marker; the release worker adopts it and checks it again.
    if (!(await renameWhenFree(dir, target))) {
      await rmdir(parent).catch(() => {}); // only if still empty
      return { decision: 'held', reason };
    }
    const moved = (p: string): string => (p === dir || p.startsWith(dir + sep) ? target + p.slice(dir.length) : p);
    const row = deps.db.insertHeld({
      nzoId: req.nzoId,
      name: req.name,
      category: req.category,
      app: ev.app,
      downloadId: ev.queueItem?.downloadId ?? null,
      queueId: ev.queueItem?.id ?? null,
      title: ev.queueItem?.title ?? null,
      reason,
      status,
      path: target,
      files: ev.files.map((f) => ({ ...f, path: moved(f.path), decision: 'none' as const })),
      heldAt: now().toISOString(),
      approvedAt: null,
      wouldAutoDelete: reason === 'bad',
    });
    return { decision: 'held', reason: row.reason, heldPath: row.path };
  }

  async function check(path: string, exp: CheckExpectation): Promise<FileCheck[]> {
    return checkEntries(await locate(path, allRoots), exp);
  }

  return { handle, evaluate, check };
}
