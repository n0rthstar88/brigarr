import { createHash } from 'node:crypto';
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import type { ArrWriter, SabClient } from '@brigarr/clients';
import { NZO_ID, type HeldFile, type HeldJob } from '@brigarr/contracts';
import { SYSTEM, type Lock } from './apply-service';
import { isHarmlessName, jobVerdict } from './check-rules';
import type { Database } from './db';
import { createDownloadsDb } from './downloads-db';
import { APP_NAME, MARKER, cleanupHeld, deleteHeldFiles, errText, isInsideHeld, planImport, type App, type ImportPlan } from './held-files';
import type { HookService } from './hook-service';
import type { SabRoots } from './probe';
import type { WritesOn } from './writes';

export { MARKER };
const IN_PLACE_PREFIX = '.brigarr-unchecked-';
/** R30: a held folder younger than this may still be between the hook's rename and its insert. */
const ADOPT_MIN_AGE_MS = 2 * 60_000;
const MAX_MARKER_BYTES = 64 * 1024;
const LABEL = 'Importing held downloads';
const DELETE_LABEL = 'Deleting bad held downloads';

export interface WorkerLog {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

export type ReleaseArr = Pick<ArrWriter, 'backup' | 'manualImportCandidates' | 'manualImport' | 'removeFromQueue' | 'queue'>;

export interface ReleaseWorkerDeps {
  db: Database;
  hook: Pick<HookService, 'evaluate'>;
  arr: Record<App, ReleaseArr>;
  /** Clears an untracked job from SABnzbd history after its import; null when no SABnzbd is configured. */
  sab: Pick<SabClient, 'deleteHistory'> | null;
  roots: SabRoots;
  lock: Lock;
  writesOn: () => WritesOn;
  /** The `downloads.autoDelete` setting: while true, bad held jobs are deleted, blocklisted and searched again (R6). */
  autoDelete: () => boolean;
  log: WorkerLog;
  now?: () => Date;
}

export interface RunResult {
  adopted: number;
  rechecked: number;
  imported: number;
}

export interface ReleaseWorker {
  /** One pass: adopt, re-check, auto-delete (while switched on), import. Never throws; a call while a pass is still going does nothing. */
  runOnce(): Promise<RunResult>;
}

interface Marker {
  nzoId: string | null;
  name: string | null;
  category: string | null;
}

const synthetic = (path: string): string => `unchecked-${createHash('sha256').update(path).digest('hex').slice(0, 16)}`;

async function readMarker(path: string): Promise<Marker | null> {
  try {
    const st = await lstat(path);
    if (!st.isFile() || st.size > MAX_MARKER_BYTES) return null;
    const o = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
    const s = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : null);
    return { nzoId: s(o.nzoId, 64), name: s(o.name, 1024), category: s(o.category, 256) };
  } catch {
    return null;
  }
}

async function entriesOf(dir: string) {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

/** How long a held job in an app's category may wait for its app to list it before it counts as unknown. */
const UNCLAIMED_MS = 15 * 60_000;

export function createReleaseWorker(deps: ReleaseWorkerDeps): ReleaseWorker {
  const now = deps.now ?? (() => new Date());
  const db = createDownloadsDb(deps.db);
  const log = deps.log;
  const heldRoots = [...new Set(Object.values(deps.roots.held))];
  const allRoots = [...deps.roots.complete, ...heldRoots];
  let running = false;
  let recovered = false;

  function logChange(row: HeldJob, before: unknown, after: unknown): void {
    deps.db
      .prepare('INSERT INTO change_log (at, who_sub, who_name, action, target, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(now().toISOString(), SYSTEM.sub, SYSTEM.name, 'downloads.release', `held:${row.nzoId}`, JSON.stringify(before), JSON.stringify(after));
  }

  // ---- (1) adopt ----

  function adoptRow(key: string, name: string, category: string, path: string): void {
    db.insertHeld({
      nzoId: key, name, category, app: null, downloadId: null, queueId: null, title: null, reason: 'unchecked', status: 'waiting',
      path, files: [], heldAt: now().toISOString(), approvedAt: null, wouldAutoDelete: false,
    });
    log.info({ nzoId: key, path }, 'adopted held download with no record');
  }

  const oldEnough = (mtimeMs: number): boolean => now().getTime() - mtimeMs >= ADOPT_MIN_AGE_MS;

  async function adopt(): Promise<number> {
    const known = new Set(db.listHeld().map((r) => resolve(r.path)));
    let adopted = 0;
    // held/<nzo>/<job>: renamed by the hook (crash before its insert) or by the script with its marker.
    for (const root of heldRoots) {
      for (const d of await entriesOf(root)) {
        if (!d.isDirectory()) continue;
        const parent = join(root, d.name);
        const st = await lstat(parent).catch(() => null);
        if (!st?.isDirectory() || !oldEnough(st.mtimeMs)) continue;
        const inside = (await entriesOf(parent)).filter((e) => e.name !== MARKER);
        if (inside.length === 0) continue;
        const only = inside.length === 1 ? inside[0]! : null;
        const path = only ? join(parent, only.name) : parent;
        const key = NZO_ID.test(d.name) ? d.name : synthetic(resolve(parent));
        if (db.getByNzo(key) || known.has(resolve(path)) || known.has(resolve(parent))) continue;
        const marker = (only?.isDirectory() ? await readMarker(join(path, MARKER)) : null) ?? (await readMarker(join(parent, MARKER)));
        adoptRow(key, marker?.name ?? (only ? only.name : d.name), marker?.category ?? '', path);
        known.add(resolve(path));
        adopted++;
      }
    }
    // complete/<cat>/.brigarr-unchecked-<job>: the script couldn't write held/ and renamed the job in place.
    for (const root of deps.roots.complete) {
      for (const cat of await entriesOf(root)) {
        if (!cat.isDirectory()) continue;
        for (const e of await entriesOf(join(root, cat.name))) {
          if (!e.name.startsWith(IN_PLACE_PREFIX) || e.name.length === IN_PLACE_PREFIX.length) continue;
          const path = join(root, cat.name, e.name);
          const st = await lstat(path).catch(() => null);
          if (!st || !oldEnough(st.mtimeMs) || known.has(resolve(path))) continue;
          const marker = st.isDirectory() ? await readMarker(join(path, MARKER)) : null;
          // Without a marker carrying the nzo id there is no SABnzbd job to name it by: a stable key from its path.
          const key = marker?.nzoId && NZO_ID.test(marker.nzoId) ? marker.nzoId : synthetic(resolve(path));
          if (db.getByNzo(key)) continue;
          adoptRow(key, marker?.name ?? e.name.slice(IN_PLACE_PREFIX.length), marker?.category ?? cat.name, path);
          known.add(resolve(path));
          adopted++;
        }
      }
    }
    return adopted;
  }

  // ---- (2) re-check ----

  async function recheck(): Promise<number> {
    let rechecked = 0;
    for (const row of db.listHeld('waiting')) {
      // A synthetic key names no SABnzbd job, so no app or manual entry can be found for it: it stays for James.
      if (row.reason !== 'unchecked' || !NZO_ID.test(row.nzoId)) continue;
      // A row James has decided on is his: a re-check would wipe his decisions.
      if (row.files.some((f) => f.decision !== 'none')) continue;
      try {
        const ev = await deps.hook.evaluate({ nzoId: row.nzoId, name: row.name, category: row.category, dir: row.path });
        if (ev.reason === 'unchecked') {
          // No app has claimed it after a while (the apps answered): it was never an app's grab, so James names it.
          if (ev.waitingForApp && now().getTime() - Date.parse(row.heldAt) > UNCLAIMED_MS) {
            db.updateHeld({ ...row, reason: 'unknown-title' });
            rechecked++;
            log.info({ nzoId: row.nzoId }, 'held download not claimed by any app: unknown title');
          }
          continue;
        }
        // The script's marker is ours, not part of the download.
        const real = await realpath(row.path).catch(() => row.path);
        const files = ev.files.filter((f) => !(f.name === MARKER && dirname(f.path) === real));
        const { verdict, reason } = files.length === ev.files.length || ev.files.length === 0 ? ev : jobVerdict(files);
        const ready = verdict === 'pass' && ev.app !== null;
        const next: HeldJob = {
          ...row,
          app: ev.app,
          downloadId: ev.queueItem?.downloadId ?? null,
          queueId: ev.queueItem?.id ?? null,
          title: ev.queueItem?.title ?? null,
          reason: ready ? 'passed' : (reason ?? 'unknown-title'),
          status: ready ? 'ready' : 'waiting',
          files: files.map((f) => ({ ...f, decision: 'none' as const })),
          wouldAutoDelete: !ready && reason === 'bad',
        };
        db.updateHeld(next);
        rechecked++;
        log.info({ nzoId: row.nzoId, status: next.status, reason: next.reason }, 'held download re-checked');
      } catch (e: unknown) {
        log.warn({ nzoId: row.nzoId, err: errText(e) }, 'held download could not be re-checked');
      }
    }
    return rechecked;
  }

  // ---- (3) import ----

  /** Back to waiting, never a silent partial import; `note` goes on the named files (all importable files when none). */
  function refuse(row: HeldJob, note: string, names: readonly string[] = []): void {
    const hit = (f: HeldFile) => (names.length ? names.includes(f.name) : !isHarmlessName(f.name));
    const files = row.files.map((f) => (hit(f) ? { ...f, notes: [...f.notes, note] } : f));
    db.updateHeld({ ...row, status: 'waiting', reason: 'not-verified', files });
    logChange(row, { status: row.status, reason: row.reason }, { status: 'waiting', reason: 'not-verified', note });
    log.warn({ nzoId: row.nzoId, note }, 'held download not imported');
  }

  type Plan = ImportPlan;

  async function plan(row: HeldJob, app: App): Promise<Plan> {
    // Re-verify from the row: every file a checked pass, and a job that passes as a whole.
    if (row.files.length === 0) return { ok: false, note: 'No checked files on record' };
    const unchecked = row.files.filter((f) => f.verdict !== 'pass').map((f) => f.name);
    if (unchecked.length) return { ok: false, note: 'Not every file passed the check', names: unchecked };
    if (jobVerdict(row.files).verdict !== 'pass') return { ok: false, note: 'The job did not pass the check' };
    return planImport({ arr: deps.arr, db, allRoots }, row, app, row.files);
  }

  const cleanup = (row: HeldJob) => cleanupHeld(row, heldRoots);

  async function importReady(): Promise<number> {
    const ready = db.listHeld('ready');
    if (ready.length === 0) return 0;
    const writes = deps.writesOn();
    const go = ready.filter((r) => r.app !== null && writes[r.app]);
    const off = ready.filter((r) => r.app !== null && !writes[r.app]);
    if (off.length) log.info({ jobs: off.length }, 'writes are off: held downloads ready to import are waiting');
    for (const r of ready.filter((x) => x.app === null)) refuse(r, 'No app on record for this download');
    if (go.length === 0) return 0;

    const release = deps.lock.tryAcquire({ kind: 'downloads', planKind: null, label: LABEL });
    if (!release) {
      log.info({ jobs: go.length }, 'another change is running: held downloads import next run');
      return 0;
    }
    let imported = 0;
    try {
      const backedUp = new Set<App>();
      const backupFailed = new Set<App>();
      for (const row of go) {
        const app = row.app!;
        if (backupFailed.has(app)) continue;
        const p = await plan(row, app).catch((e: unknown): Plan => ({ ok: 'later', why: errText(e) }));
        if (p.ok === 'later') {
          log.warn({ nzoId: row.nzoId, err: p.why }, 'held download import put off to the next run');
          continue;
        }
        if (!p.ok) {
          refuse(row, p.note, p.names);
          continue;
        }
        let backup: string | null = null;
        if (!backedUp.has(app)) {
          try {
            backup = (await deps.arr[app].backup()).name;
            backedUp.add(app);
          } catch (e: unknown) {
            backupFailed.add(app);
            log.error({ app, err: errText(e) }, 'backup failed: no held downloads imported into this app this run');
            continue;
          }
        }
        const before = { status: 'ready', path: row.path, files: p.files.map((f) => basename(f.path)) };
        db.updateHeld({ ...row, status: 'importing' });
        try {
          await deps.arr[app].manualImport(p.files);
        } catch (e: unknown) {
          const note = `${APP_NAME[app]} import failed; check ${APP_NAME[app]} before trying again`;
          const files = row.files.map((f) => (isHarmlessName(f.name) ? f : { ...f, notes: [...f.notes, note] }));
          db.updateHeld({ ...row, status: 'waiting', reason: 'not-verified', files });
          logChange(row, before, { status: 'waiting', reason: 'not-verified', failed: errText(e) });
          log.error({ nzoId: row.nzoId, err: errText(e) }, 'held download import failed');
          continue;
        }
        db.updateHeld({ ...row, status: 'done' });
        logChange(row, before, { status: 'done', app, files: p.files.length, ...(backup ? { backup } : {}) });
        imported++;
        log.info({ nzoId: row.nzoId, app, files: p.files.length }, 'held download imported');
        await cleanup(row).catch(() => {});
        // Untracked jobs: no app will clear SABnzbd's history entry, so Brigarr does (files kept).
        if (row.downloadId === null && NZO_ID.test(row.nzoId) && deps.sab && writes.sabnzbd) {
          await deps.sab.deleteHistory(row.nzoId, false).catch((e: unknown) => {
            log.warn({ nzoId: row.nzoId, err: errText(e) }, 'SABnzbd history entry could not be removed');
          });
        }
      }
    } finally {
      release();
    }
    return imported;
  }

  // ---- auto-delete (R6): only while the switch is on ----

  function logDelete(row: HeldJob, after: unknown): void {
    deps.db
      .prepare('INSERT INTO change_log (at, who_sub, who_name, action, target, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(now().toISOString(), SYSTEM.sub, SYSTEM.name, 'downloads.auto-delete', `held:${row.nzoId}`,
        JSON.stringify({ status: row.status, reason: row.reason, path: row.path, files: row.files.map((f) => ({ name: f.name, reasons: f.reasons })) }),
        JSON.stringify(after));
  }

  async function autoDeleteBad(): Promise<number> {
    if (!deps.autoDelete()) return 0;
    // Never a job James has started deciding (some files approved or rejected).
    const bad = db.listHeld('waiting').filter((r) => r.reason === 'bad' && r.wouldAutoDelete && r.files.every((f) => f.decision === 'none'));
    if (bad.length === 0) return 0;
    const writes = deps.writesOn();
    const release = deps.lock.tryAcquire({ kind: 'downloads', planKind: null, label: DELETE_LABEL });
    if (!release) {
      log.info({ jobs: bad.length }, 'another change is running: bad held downloads are deleted next run');
      return 0;
    }
    let deleted = 0;
    const backedUp = new Map<App, string>();
    const backupFailed = new Set<App>();
    try {
      for (const row of bad) {
        const tracked = row.queueId !== null;
        const clearHistory = !tracked && NZO_ID.test(row.nzoId) && deps.sab !== null;
        // R44: every delete needs writes on: the app for a tracked job; SABnzbd (and its app, if any) for an untracked one.
        const writesOk = tracked
          ? row.app !== null && writes[row.app]
          : writes.sabnzbd && (row.app === null || writes[row.app]);
        if (!writesOk) {
          log.info({ nzoId: row.nzoId }, 'writes are off: bad held download not deleted');
          continue;
        }
        if (row.files.length === 0) {
          log.info({ nzoId: row.nzoId }, 'bad held download lists no files: left for the owner');
          continue;
        }
        // Only what Brigarr holds: every file (and the job) inside a held root, no links on the way.
        const inside = await Promise.all([row.path, ...row.files.map((f) => f.path)].map((p) => isInsideHeld(p, heldRoots)));
        if (!inside.every(Boolean)) {
          log.warn({ nzoId: row.nzoId }, 'bad download is not inside a held folder: not deleted');
          continue;
        }
        if (tracked) {
          const app = row.app!;
          if (backupFailed.has(app)) continue;
          if (!backedUp.has(app)) {
            try {
              backedUp.set(app, (await deps.arr[app].backup()).name);
            } catch (e: unknown) {
              backupFailed.add(app);
              log.error({ app, err: errText(e) }, 'backup failed: no bad held downloads deleted from this app this run');
              continue;
            }
          }
          try {
            await deps.arr[app].removeFromQueue(row.queueId!, { blocklist: true, search: true });
          } catch (e: unknown) {
            log.warn({ nzoId: row.nzoId, err: errText(e) }, 'bad held download could not be removed from the queue: not deleted');
            continue;
          }
        }
        const res = await deleteHeldFiles(row.files.map((f) => f.path), row.path, heldRoots);
        await cleanupHeld(row, heldRoots).catch(() => {});
        if (clearHistory) {
          await deps.sab!.deleteHistory(row.nzoId, false).catch((e: unknown) => {
            log.warn({ nzoId: row.nzoId, err: errText(e) }, 'SABnzbd history entry could not be removed');
          });
        }
        const keptNames = new Set(res.kept);
        // Something still in the held folder (a file that wasn't listed, a folder that couldn't go) counts as kept.
        const left = res.deleted.length === 0 || (await lstat(row.path).then(() => true, () => false));
        const note = keptNames.size ? 'Could not be deleted automatically; delete it by hand' : 'Files are left in the held folder; delete them by hand';
        // Never twice: the queue item is gone, so a row with files left is James's to finish, not the switch's.
        const next: HeldJob = keptNames.size || left
          ? {
              ...row, queueId: null, wouldAutoDelete: false,
              files: row.files.map((f) => (keptNames.size === 0 || keptNames.has(f.path) ? { ...f, notes: [...f.notes, note] } : f)),
            }
          : { ...row, status: 'deleted' };
        db.updateHeld(next);
        logDelete(row, {
          status: next.status, ...(tracked ? { app: row.app, queueId: row.queueId, blocklist: true, search: true, backup: backedUp.get(row.app!) } : {}),
          deleted: res.deleted.map((p) => basename(p)), ...(res.kept.length ? { kept: res.kept.map((p) => basename(p)) } : {}),
        });
        deleted++;
        log.info({ nzoId: row.nzoId, files: res.deleted.length, kept: res.kept.length }, 'bad held download deleted');
      }
    } finally {
      release();
    }
    return deleted;
  }

  /** R40: a row left `importing` by a crash may be half imported; it goes back to James, once, at worker start. */
  async function recover(): Promise<number> {
    const stuck = db.listHeld('importing');
    for (const row of stuck) {
      const note = `Import may be partial — check ${row.app ? APP_NAME[row.app] : 'Sonarr and Radarr'} before deciding`;
      const files = row.files.map((f) => (isHarmlessName(f.name) ? f : { ...f, notes: [...f.notes, note] }));
      db.updateHeld({ ...row, status: 'waiting', reason: 'not-verified', files });
      logChange(row, { status: 'importing', reason: row.reason }, { status: 'waiting', reason: 'not-verified', note });
      log.warn({ nzoId: row.nzoId }, 'held download was importing when Brigarr stopped');
    }
    return stuck.length;
  }

  async function step(name: string, fn: () => Promise<number>): Promise<number> {
    try {
      return await fn();
    } catch (e: unknown) {
      log.error({ step: name, err: errText(e) }, 'release worker step failed');
      return 0;
    }
  }

  return {
    async runOnce() {
      const res: RunResult = { adopted: 0, rechecked: 0, imported: 0 };
      if (running) return res;
      running = true;
      try {
        if (!recovered) {
          recovered = true;
          await step('recover', recover);
        }
        res.adopted = await step('adopt', adopt);
        res.rechecked = await step('recheck', recheck);
        await step('auto-delete', autoDeleteBad);
        res.imported = await step('import', importReady);
      } finally {
        running = false;
      }
      return res;
    },
  };
}
