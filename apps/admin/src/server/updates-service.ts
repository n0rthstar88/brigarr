import {
  compareVersions, GITHUB_REPOS, labelOf,
  type AppUpdateRow, type GitHubRelease, type RegistryCheck, type RowState, type ServiceStatus, type UpdateJob, type UpdatesView,
} from '@brigarr/contracts';
import { UpdaterBusy, type GitHubReleases, type UpdaterClient } from '@brigarr/clients';
import { ConflictError, type createLock } from './apply-service';
import type { Database } from './db';

/** Phase 7a: what the Updates page shows, and one update at a time through the updater on the media host. */
export class NotConfiguredError extends Error {}

type Updater = Pick<UpdaterClient, 'health' | 'status' | 'check' | 'disk' | 'update' | 'rollback' | 'job' | 'current' | 'lastJobs'>;
type Lock = ReturnType<typeof createLock>;

export interface UpdatesDeps {
  db: Database;
  updater: Updater | null;
  github: Pick<GitHubReleases, 'newer' | 'newest'>;
  lock: Lock;
  brigarr: { version: string; repo: string | null };
  now?: () => Date;
  pollMs?: number;
  /** Give up following a job after this long (the updater's own limits are 10 min + backup). */
  followLimitMs?: number;
}

const sameVersion = (j: UpdateJob): boolean => j.oldVersion !== null && j.oldVersion === j.newVersion;
const DONE_TEXT: Partial<Record<UpdateJob['state'], (j: UpdateJob) => string>> = {
  updated: (j) => sameVersion(j) ? `✅ Updated ${labelOf(j.service)} ${j.newVersion} (new build)` : `✅ Updated ${labelOf(j.service)} ${j.oldVersion ?? '?'} → ${j.newVersion ?? '?'}`,
  'rolled-back': (j) => j.kind === 'rollback' ? `↩️ ${labelOf(j.service)} rolled back to ${j.newVersion ?? 'the earlier version'}`
    : `⚠️ ${labelOf(j.service)}: Update failed — rolled back ${sameVersion(j) ? '(same version, older build).' : `to ${j.oldVersion ?? 'the old version'}.`} ${j.error ?? ''}`.trim(),
  'needs-you': (j) => `🛑 ${labelOf(j.service)}: Roll back failed — needs you. ${j.error ?? ''}`.trim(),
  interrupted: (j) => `🛑 ${labelOf(j.service)}: the update was interrupted. ${j.error ?? ''}`.trim(),
};
/** The Discord line for a finished job (null for states that post nothing). */
export const doneText = (j: UpdateJob): string | null => DONE_TEXT[j.state]?.(j) ?? null;

export function createUpdatesService(deps: UpdatesDeps) {
  const { db } = deps;
  db.exec(`
    CREATE TABLE IF NOT EXISTS update_announced (service TEXT NOT NULL, version TEXT NOT NULL, PRIMARY KEY (service, version));
    CREATE TABLE IF NOT EXISTS update_alerts (key TEXT PRIMARY KEY, content TEXT NOT NULL, posted INTEGER NOT NULL DEFAULT 0, at TEXT NOT NULL);
  `);
  // Phase 7b: the apps a "versions" alert is about (one Update button each).
  if (!(db.prepare("SELECT 1 FROM pragma_table_info('update_alerts') WHERE name = 'services'").get())) db.exec('ALTER TABLE update_alerts ADD COLUMN services TEXT');
  const now = deps.now ?? (() => new Date());
  const pollMs = deps.pollMs ?? 2000;
  const followLimitMs = deps.followLimitMs ?? 30 * 60_000;
  const SYSTEM = { sub: 'brigarr', name: 'Brigarr' };
  const log = db.prepare('INSERT INTO change_log (at, who_sub, who_name, action, target, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const alert = db.prepare('INSERT OR IGNORE INTO update_alerts (key, content, at, services) VALUES (?, ?, ?, ?)');

  let status: ServiceStatus[] = [];
  let checks = new Map<string, RegistryCheck>();
  let notes = new Map<string, { releases: GitHubRelease[]; error: string | null }>();
  let freeBytes: number | null = null;
  let checkedAt: string | null = null;
  let error: string | null = null;
  let dryRun = true;
  let brigarrNewest: GitHubRelease | null = null;
  const lastJobs = new Map<string, UpdateJob>();
  let running: UpdateJob | null = null;

  function stateOf(s: ServiceStatus): { state: RowState; newVersion: string | null } {
    if (s.pinned) return { state: 'pinned', newVersion: null };
    if (s.refused) return { state: 'refused', newVersion: null };
    const c = checks.get(s.service);
    if (!c || c.error || !c.remoteDigest) return { state: 'unknown', newVersion: null };
    if (c.remoteDigest !== s.digest) {
      const differs = c.remoteAppVersion && s.appVersion ? compareVersions(c.remoteAppVersion, s.appVersion) !== 0 : false;
      return differs ? { state: 'update', newVersion: c.remoteAppVersion } : { state: 'rebuild', newVersion: c.remoteAppVersion };
    }
    const newest = notes.get(s.service)?.releases[0];
    if (newest?.version && s.appVersion && compareVersions(newest.version, s.appVersion) > 0) return { state: 'released-not-ready', newVersion: newest.version };
    return { state: 'up-to-date', newVersion: null };
  }

  function rows(): AppUpdateRow[] {
    return status.map((s) => {
      const { state, newVersion } = stateOf(s);
      const n = notes.get(s.service);
      return {
        service: s.service, label: labelOf(s.service), running: s.appVersion, state, newVersion,
        releases: n?.releases ?? [], notesError: n?.error ?? null, lastJob: lastJobs.get(s.service) ?? null,
        configBytes: s.configBytes, health: s.health, refused: s.refused,
      };
    });
  }

  function view(): UpdatesView {
    return {
      configured: deps.updater !== null, dryRun, checkedAt, error, freeBytes, rows: rows(), running,
      brigarr: deps.brigarr.repo ? { running: deps.brigarr.version, newest: brigarrNewest } : null,
    };
  }

  async function checkNow(): Promise<UpdatesView> {
    if (!deps.updater) return view();
    try {
      dryRun = (await deps.updater.health()).dryRun;
      const s = await deps.updater.status();
      const c = await deps.updater.check();
      freeBytes = (await deps.updater.disk()).freeBytes;
      status = s;
      checks = new Map(c.map((x) => [x.service, x]));
      error = null;
      // After an admin restart: the last result per app, and any job still running on the updater.
      for (const [svc, j] of Object.entries(await deps.updater.lastJobs().catch(() => ({} as Record<string, UpdateJob>)))) {
        const mine = lastJobs.get(svc);
        if (!mine || mine.id === j.id || (mine.endedAt ?? '') < (j.endedAt ?? '')) lastJobs.set(svc, j);
      }
      if (!running) {
        const cur = (await deps.updater.current().catch(() => ({ job: null }))).job;
        if (cur && cur.state === 'running') adopt(cur);
      }
    } catch (e) {
      error = e instanceof Error ? e.message : 'check failed';
      return view();
    }
    const next = new Map<string, { releases: GitHubRelease[]; error: string | null }>();
    for (const s of status) {
      const repo = GITHUB_REPOS[s.service];
      if (repo) next.set(s.service, await deps.github.newer(repo, s.appVersion));
    }
    notes = next;
    if (deps.brigarr.repo) brigarrNewest = await deps.github.newest(deps.brigarr.repo).catch(() => brigarrNewest);
    checkedAt = now().toISOString();
    // One grouped Discord message per check for app versions not announced before.
    const fresh = rows().filter((r) => r.state === 'update' && r.newVersion)
      .filter((r) => db.prepare('INSERT OR IGNORE INTO update_announced (service, version) VALUES (?, ?)').run(r.service, r.newVersion).changes > 0);
    if (fresh.length) alert.run(`versions:${checkedAt}`, `🔔 Updates available: ${fresh.map((r) => `${r.label} ${r.newVersion}`).join(', ')} — see Updates in Brigarr.`, checkedAt, JSON.stringify(fresh.map((r) => r.service)));
    return view();
  }

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  /** Starts a job on the updater and follows it to the end (lock already held by the caller). */
  async function follow(start: () => Promise<UpdateJob>, who: { sub: string; name: string }): Promise<{ started: UpdateJob; done: Promise<UpdateJob> }> {
    const updater = deps.updater!;
    const started = await start();
    running = started;
    const done = (async () => {
      let j = started;
      const t0 = Date.now();
      while (j.state === 'running') {
        if (Date.now() - t0 > followLimitMs) {
          // The updater went quiet: say so and free the lock instead of waiting forever.
          j = { ...j, state: 'interrupted', endedAt: now().toISOString(), error: `Lost contact with the updater during the ${labelOf(j.service)} ${j.kind === 'update' ? 'update' : 'roll back'}. Check ${labelOf(j.service)}.` };
          break;
        }
        await sleep(pollMs);
        try { j = await updater.job(started.id); } catch { /* keep polling until the limit */ }
        running = j;
      }
      running = null;
      lastJobs.set(j.service, j);
      log.run(now().toISOString(), who.sub, who.name, `updates.${j.kind}`, `service:${j.service}`,
        JSON.stringify({ version: j.oldVersion, digest: j.oldDigest }),
        JSON.stringify({ from: j.oldVersion, to: j.newVersion, digest: j.newDigest, result: j.state, dryRun: j.dryRun }));
      const text = DONE_TEXT[j.state]?.(j);
      // A Discord tap shows its result in the tapped message, so no second message.
      if (text && !j.dryRun && !who.sub.startsWith('discord:')) alert.run(`job:${j.id}`, text, now().toISOString(), null);
      void checkNow().catch(() => undefined);
      return j;
    })();
    done.catch(() => { running = null; }); // never an unhandled rejection
    return { started, done };
  }

  function take(label: string): () => void {
    if (!deps.updater) throw new NotConfiguredError('The updater is not set up.');
    const release = deps.lock.tryAcquire({ kind: 'updates', planKind: null, label });
    if (!release) throw new ConflictError('Another change is still running.', deps.lock.holder());
    return release;
  }

  async function startOne(service: string, who: { sub: string; name: string }, run: () => Promise<UpdateJob>, label: string): Promise<UpdateJob> {
    const release = take(label);
    try {
      const { started, done } = await follow(run, who);
      done.then(release, release);
      return started;
    } catch (e) {
      release();
      running = null;
      if (e instanceof UpdaterBusy) throw new ConflictError(e.message, null);
      throw e;
    }
  }

  /** Follow a job the updater is already running (the admin restarted mid-update). */
  function adopt(j: UpdateJob): void {
    const release = deps.lock.tryAcquire({ kind: 'updates', planKind: null, label: `Updating ${labelOf(j.service)}` });
    if (!release) return;
    void follow(async () => j, SYSTEM).then(({ done }) => done.then(release, release), release);
  }

  /** Phase 7b (Discord): start an update and resolve with the finished job. */
  async function updateAndWait(service: string, who: { sub: string; name: string }): Promise<UpdateJob> {
    const release = take(`Updating ${labelOf(service)}`);
    try {
      const { done } = await follow(() => deps.updater!.update(service), who);
      return await done;
    } catch (e) {
      running = null;
      if (e instanceof UpdaterBusy) throw new ConflictError(e.message, null);
      throw e;
    } finally {
      release();
    }
  }

  const update = (service: string, who: { sub: string; name: string }) =>
    startOne(service, who, () => deps.updater!.update(service), `Updating ${labelOf(service)}`);
  const rollback = (service: string, restoreConfig: boolean, who: { sub: string; name: string }) =>
    startOne(service, who, () => deps.updater!.rollback(service, restoreConfig), `Rolling back ${labelOf(service)}`);

  async function updateAll(who: { sub: string; name: string }): Promise<{ queued: string[] }> {
    const queued = rows().filter((r) => r.state === 'update').map((r) => r.service);
    if (!queued.length) return { queued };
    const release = take(`Updating ${queued.length} apps`);
    void (async () => {
      try {
        for (const s of queued) {
          const { done } = await follow(() => deps.updater!.update(s), who);
          const j = await done;
          if (j.state !== 'updated' && j.state !== 'up-to-date') break; // stop at the first failure
        }
      } catch {
        running = null;
      } finally {
        release();
      }
    })();
    return { queued };
  }

  const job = (id: string) => {
    if (!deps.updater) throw new NotConfiguredError('The updater is not set up.');
    return deps.updater.job(id);
  };

  const pendingAlerts = () => (db.prepare('SELECT key, content, services FROM update_alerts WHERE posted = 0 ORDER BY at, key').all() as { key: string; content: string; services: string | null }[])
    .map((a) => ({ key: a.key, content: a.content, ...(a.services ? { services: JSON.parse(a.services) as string[] } : {}) }));
  const markAlerted = (key: string) => { db.prepare('UPDATE update_alerts SET posted = 1 WHERE key = ?').run(key); };

  return { view, checkNow, update, updateAndWait, updateAll, rollback, job, pendingAlerts, markAlerted };
}
export type UpdatesService = ReturnType<typeof createUpdatesService>;
