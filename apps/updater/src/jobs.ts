import { appVersionOf, labelOf, type Health, type JobStep, type RegistryCheck, type ServiceStatus, type StepName, type UpdateJob } from '@brigarr/contracts';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ContainerInfo, Docker } from './docker';
import { checkService, UpdaterError } from './names';

/** Phase 7a: one update (or roll back) at a time, each step recorded and saved, dry run by default. */
export class Busy extends UpdaterError {}

const GB = 1024 ** 3;
const JELLYFIN_EXCLUDE = ['metadata', 'cache', 'transcodes', 'data/subtitles'];
const CONFIG_TARGETS = ['/config', '/app/config'];
const KEEP_JOBS = 50;

export interface JobsDeps {
  docker: Pick<Docker, 'inspectContainer' | 'inspectImage' | 'pull' | 'tag' | 'stop' | 'start' | 'health' | 'rollbackTags' | 'untag'>;
  remote(repo: string, tag: string): Promise<{ digest: string; appVersion: string | null }>;
  files: {
    backupDir(src: string, file: string, o: { exclude: string[] }): Promise<{ file: string; bytes: number }>;
    restoreDir(file: string, dest: string, keep?: string[]): Promise<void>;
    exists(path: string): Promise<boolean>;
    rotate(dir: string, service: string, keep?: number): Promise<string[]>;
    dirBytes(path: string, exclude?: string[]): Promise<number>;
    freeBytes(path?: string): Promise<number>;
  };
  recreate(service: string): Promise<void>;
  /** The image line in the compose file (pinned `@sha256` images are never updated here). */
  composeImage(service: string): string | null;
  services: string[];
  configRoot: string;
  backupDir: string;
  jobsFile: string;
  dryRun: boolean;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
}

type StoredJob = UpdateJob & { rollbackRef?: string | null; configDir?: string | null };

const splitImage = (image: string): { repo: string; tag: string; pinned: boolean } => {
  if (image.includes('@')) return { repo: image.split('@')[0]!, tag: '', pinned: true };
  const slash = image.lastIndexOf('/');
  const colon = image.lastIndexOf(':');
  return colon > slash ? { repo: image.slice(0, colon), tag: image.slice(colon + 1), pinned: false } : { repo: image, tag: 'latest', pinned: false };
};

export function createJobs(deps: JobsDeps) {
  const now = deps.now ?? (() => new Date());
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const limitSec = (service: string) => (service === 'jellyfin' ? 600 : 300);
  const iso = () => now().toISOString();
  const stamp = () => iso().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);

  let jobs: StoredJob[] = [];
  if (existsSync(deps.jobsFile)) {
    try {
      jobs = (JSON.parse(readFileSync(deps.jobsFile, 'utf8')) as { jobs: StoredJob[] }).jobs ?? [];
    } catch {
      jobs = [];
    }
  }
  const save = () => {
    const tmp = `${deps.jobsFile}.tmp`;
    writeFileSync(tmp, JSON.stringify({ jobs: jobs.slice(-KEEP_JOBS) }, null, 1));
    renameSync(tmp, deps.jobsFile);
  };
  // A job still "running" in the file was cut off (the updater restarted): say so instead of pretending it finished.
  let interrupted = false;
  for (const j of jobs) {
    if (j.state === 'running') {
      j.state = 'interrupted';
      j.endedAt = iso();
      j.error = `The updater restarted during this ${j.kind === 'update' ? 'update' : 'roll back'}. Please check ${labelOf(j.service)}.`;
      interrupted = true;
    }
  }
  if (interrupted) save();

  let running: Promise<void> | null = null;
  const finished = new Map<string, Promise<void>>();

  function configDirOf(c: ContainerInfo): string | null {
    const m = c.mounts.find((x) => CONFIG_TARGETS.includes(x.target));
    return m ? m.source : null;
  }

  function refusal(c: ContainerInfo, service: string): string | null {
    const image = deps.composeImage(service) ?? c.image;
    if (splitImage(image).pinned) return 'Its image is pinned to one version in the compose file, so it is not updated here.';
    const dir = configDirOf(c);
    if (!dir || !dir.startsWith(deps.configRoot)) return `Its config folder isn't under ${deps.configRoot}, so Brigarr can't back it up.`;
    return null;
  }

  async function status(): Promise<ServiceStatus[]> {
    const out: ServiceStatus[] = [];
    for (const service of deps.services) {
      try {
        const c = await deps.docker.inspectContainer(service);
        const image = deps.composeImage(service) ?? c.image;
        const { tag, pinned } = splitImage(image);
        const dir = configDirOf(c);
        const refused = refusal(c, service);
        out.push({
          service, image, tag, digest: c.repoDigest, versionLabel: c.versionLabel, appVersion: appVersionOf(c.versionLabel), health: c.health,
          createdAt: c.created, pinned, refused,
          configBytes: dir && !refused ? await deps.files.dirBytes(dir, service === 'jellyfin' ? JELLYFIN_EXCLUDE : []).catch(() => null) : null,
        });
      } catch {
        out.push({ service, image: '', tag: '', digest: null, versionLabel: null, appVersion: null, health: 'exited', createdAt: '', configBytes: null, pinned: false, refused: "It isn't running." });
      }
    }
    return out;
  }

  async function check(): Promise<RegistryCheck[]> {
    const out: RegistryCheck[] = [];
    for (const s of await status()) {
      if (s.pinned || !s.image) { out.push({ service: s.service, remoteDigest: null, remoteAppVersion: null, error: s.refused }); continue; }
      const { repo, tag } = splitImage(s.image);
      try {
        const r = await deps.remote(repo, tag);
        out.push({ service: s.service, remoteDigest: r.digest, remoteAppVersion: r.appVersion, error: null });
      } catch (e) {
        out.push({ service: s.service, remoteDigest: null, remoteAppVersion: null, error: e instanceof Error ? e.message : 'check failed' });
      }
    }
    return out;
  }

  function start(service: string, kind: 'update' | 'rollback', body: (j: StoredJob, step: Stepper) => Promise<void>): UpdateJob {
    checkService(service, deps.services);
    if (running) throw new Busy('Another update is still running.');
    const j: StoredJob = {
      id: randomUUID(), service, kind, dryRun: deps.dryRun, state: 'running', steps: [], oldDigest: null, newDigest: null,
      oldVersion: null, newVersion: null, backup: null, startedAt: iso(), endedAt: null, error: null,
    };
    jobs.push(j);
    save();
    const step = stepper(j);
    const p = body(j, step)
      .catch((e: unknown) => {
        if (j.state === 'running') { j.state = 'needs-you'; j.error = e instanceof Error ? e.message : 'failed'; }
      })
      .finally(() => { j.endedAt = iso(); save(); running = null; });
    running = p;
    finished.set(j.id, p);
    return { ...j };
  }

  interface Stepper {
    run<T>(name: StepName, fn: () => Promise<T>, note?: string): Promise<T>;
    skip(name: StepName, note: string): void;
    fail(name: StepName, note: string): void;
  }
  function stepper(j: StoredJob): Stepper {
    const add = (s: JobStep) => { j.steps.push(s); save(); return s; };
    return {
      async run(name, fn, note) {
        const s = add({ name, state: 'running', at: iso(), ...(note ? { note } : {}) });
        try {
          const r = await fn();
          s.state = 'ok';
          save();
          return r;
        } catch (e) {
          s.state = 'failed';
          s.note = e instanceof Error ? e.message : 'failed';
          save();
          throw e;
        }
      },
      skip(name, note) { add({ name, state: 'skipped', at: iso(), note }); },
      fail(name, note) { add({ name, state: 'failed', at: iso(), note }); },
    };
  }

  /** Healthy within the limit, or false. Unhealthy or exited fails at once; starting (or a Docker hiccup) counts until the limit. */
  async function waitHealthy(service: string): Promise<{ ok: boolean; note: string }> {
    const limit = limitSec(service);
    const t0 = now().getTime();
    let h: Health | 'unknown' = 'starting';
    while (now().getTime() - t0 < limit * 1000) {
      try {
        h = await deps.docker.health(service);
      } catch {
        h = 'unknown';
      }
      if (h === 'healthy') return { ok: true, note: `healthy after ${Math.round((now().getTime() - t0) / 1000)} s` };
      if (h === 'unhealthy' || h === 'exited') return { ok: false, note: `${h} (limit ${limit} s)` };
      if (h === 'none' && now().getTime() - t0 >= 60_000) return { ok: true, note: 'running (no health check)' };
      await sleep(5000);
    }
    return { ok: false, note: `still ${h} after ${limit} s` };
  }

  /** Stopped (or gone): only then may a config folder be restored. */
  async function isStopped(service: string): Promise<boolean> {
    try {
      return (await deps.docker.health(service)) === 'exited';
    } catch {
      return true; // no such container (a failed recreate removed it)
    }
  }

  function refuse(j: StoredJob, step: Stepper, why: string): void {
    step.fail('checks', why);
    j.state = 'refused';
    j.error = why;
  }

  const excludeOf = (service: string) => (service === 'jellyfin' ? JELLYFIN_EXCLUDE : []);

  /** Keeps the newest 3 roll-back tags per service; older ones are untagged (their images can then be pruned). */
  async function pruneTags(service: string): Promise<void> {
    try {
      const tags = await deps.docker.rollbackTags(service);
      for (const t of tags.slice(0, Math.max(0, tags.length - 3))) await deps.docker.untag(t).catch(() => undefined);
    } catch {
      // best effort
    }
  }

  function update(serviceIn: string): UpdateJob {
    return start(serviceIn, 'update', async (j, step) => {
      const service = j.service;
      const c = await deps.docker.inspectContainer(service);
      const image = deps.composeImage(service) ?? c.image;
      const { repo, tag } = splitImage(image);
      j.oldDigest = c.repoDigest;
      j.oldVersion = appVersionOf(c.versionLabel);
      const bad = refusal(c, service);
      if (bad) return refuse(j, step, bad);
      if (c.health !== 'healthy' && c.health !== 'none') return refuse(j, step, `${labelOf(service)} isn't healthy right now (${c.health}). Fix that first; updating a broken app is a different problem.`);
      const dir = configDirOf(c)!;
      j.configDir = dir;
      const exclude = excludeOf(service);
      const size = await deps.files.dirBytes(dir, exclude);
      const free = await deps.files.freeBytes(deps.backupDir);
      const need = Math.max(10 * GB, 2 * size);
      if (free < need) return refuse(j, step, `Not enough free space on the media server: ${(free / GB).toFixed(1)} GB free, ${(need / GB).toFixed(1)} GB needed.`);
      step.skip('checks', `healthy, ${(free / GB).toFixed(0)} GB free, backup about ${(size / 1024 ** 2).toFixed(0)} MB`);
      j.steps[j.steps.length - 1]!.state = 'ok';
      const ref = `brigarr-rollback/${service}:${stamp()}`;
      const file = join(deps.backupDir, `${service}-${stamp()}.tar.gz`);

      if (deps.dryRun) {
        const r = await deps.remote(repo, tag).catch(() => null);
        j.newDigest = r?.digest ?? null;
        j.newVersion = r?.appVersion ?? null;
        step.skip('pull', `would pull ${repo}:${tag}${r ? (r.digest === c.repoDigest ? ' (no newer image)' : ` (${r.appVersion ?? 'new build'})`) : ' (registry not reachable for the dry run)'}`);
        step.skip('record', `would keep the running image as ${ref}`);
        step.skip('stop', `would stop ${service}`);
        step.skip('backup', `would back up ${dir}${exclude.length ? ` without ${exclude.join(', ')}` : ''} to ${file}`);
        step.skip('recreate', `would recreate only ${service}`);
        step.skip('health', `would wait up to ${limitSec(service)} s for it to be healthy, else roll back`);
        j.state = r && r.digest === c.repoDigest ? 'up-to-date' : 'updated';
        return;
      }

      // Everything before stop: a failure means nothing changed and the app keeps running.
      let newDigest: string;
      try {
        newDigest = await step.run('pull', () => deps.docker.pull(repo, tag), `${repo}:${tag}`);
        j.newDigest = newDigest;
        if (newDigest === c.repoDigest) { j.state = 'up-to-date'; step.skip('done', 'already up to date'); return; }
        j.newVersion = appVersionOf((await deps.docker.inspectImage(`${repo}:${tag}`)).versionLabel);
        // The running container still uses the old image, so it can't be pruned between the pull and this tag.
        await step.run('record', () => deps.docker.tag(c.imageId, ref.split(':')[0]!, ref.split(':')[1]!), `old image kept as ${ref}`);
        j.rollbackRef = ref;
        await step.run('stop', () => deps.docker.stop(service));
      } catch (e) {
        if (!(await isStopped(service))) {
          j.state = 'refused';
          j.error = `Update didn't start: ${e instanceof Error ? e.message : 'error'}. ${labelOf(service)} is still running.`;
          return;
        }
        throw e;
      }

      // From here the app is stopped: every failure must bring the old version back.
      let recreating = false;
      try {
        const b = await step.run('backup', () => deps.files.backupDir(dir, file, { exclude }), file);
        j.backup = b.file;
        await deps.files.rotate(deps.backupDir, service, 3);
        recreating = true;
        await step.run('recreate', () => deps.recreate(service));
      } catch (e) {
        j.error = `Update stopped: ${e instanceof Error ? e.message : 'error'}.`;
        if (!recreating) {
          // Config untouched and the old container still exists: just start it again.
          try {
            await step.run('rollback', () => deps.docker.start(service), 'old container started again (settings untouched)');
          } catch (e2) {
            j.state = 'needs-you';
            j.error += ` Starting the old container failed: ${e2 instanceof Error ? e2.message : 'error'}.`;
            return;
          }
          return finishRollback(j, step);
        }
        return rollBack(j, step, { restoreConfig: !!j.backup, repo, tag, ref, dir, file: j.backup });
      }
      const h = await waitHealthy(service);
      if (h.ok) {
        step.skip('health', h.note);
        j.steps[j.steps.length - 1]!.state = 'ok';
        j.state = 'updated';
        await pruneTags(service);
        return;
      }
      step.fail('health', h.note);
      await rollBack(j, step, { restoreConfig: true, repo, tag, ref, dir, file: j.backup });
    });
  }

  async function finishRollback(j: StoredJob, step: Stepper): Promise<void> {
    const h = await waitHealthy(j.service);
    if (h.ok) {
      step.skip('health', h.note);
      j.steps[j.steps.length - 1]!.state = 'ok';
      j.state = 'rolled-back';
    } else {
      step.fail('health', h.note);
      j.state = 'needs-you';
      j.error = `${j.error ? `${j.error} ` : ''}${labelOf(j.service)} isn't healthy even on the old version. It needs a look.`;
    }
  }

  async function rollBack(j: StoredJob, step: Stepper, o: { restoreConfig: boolean; repo: string; tag: string; ref: string; dir: string; file: string | null }): Promise<void> {
    const service = j.service;
    try {
      await step.run('rollback', async () => {
        try {
          await deps.docker.stop(service);
        } catch {
          // checked just below
        }
        if (o.restoreConfig && o.file) {
          // Never write old files under a running app (that corrupts its databases).
          if (!(await isStopped(service))) throw new UpdaterError(`${labelOf(service)} didn't stop, so its settings were not restored`);
          await deps.files.restoreDir(o.file, o.dir, excludeOf(service));
        }
        await deps.docker.tag(o.ref, o.repo, o.tag);
        await deps.recreate(service);
      }, o.restoreConfig ? 'old image and settings back' : 'old image back (settings kept)');
    } catch (e) {
      j.state = 'needs-you';
      j.error = `${j.error ? `${j.error} ` : ''}Roll back failed: ${e instanceof Error ? e.message : 'error'}. ${labelOf(service)} needs a look.`;
      return;
    }
    await finishRollback(j, step);
  }

  function rollback(serviceIn: string, o: { restoreConfig: boolean }): UpdateJob {
    return start(serviceIn, 'rollback', async (j, step) => {
      const last = [...jobs].reverse().find((x) => x.service === j.service && x.kind === 'update' && x.state === 'updated' && !x.dryRun && x.rollbackRef && x.id !== j.id);
      if (!last || !last.rollbackRef) return refuse(j, step, `There's no earlier update of ${labelOf(j.service)} to roll back.`);
      const c = await deps.docker.inspectContainer(j.service);
      const { repo, tag } = splitImage(deps.composeImage(j.service) ?? c.image);
      j.oldDigest = c.repoDigest;
      j.oldVersion = appVersionOf(c.versionLabel);
      j.newDigest = last.oldDigest;
      j.newVersion = last.oldVersion;
      // Check before anything stops: the old image and (if asked) the old settings must still be there.
      try {
        await deps.docker.inspectImage(last.rollbackRef);
      } catch {
        return refuse(j, step, `The old image is gone (${last.rollbackRef}), so ${labelOf(j.service)} can't be rolled back.`);
      }
      if (o.restoreConfig && (!last.backup || !(await deps.files.exists(last.backup)))) {
        return refuse(j, step, `The settings backup from that update is gone, so only the image could be rolled back.`);
      }
      const dir = last.configDir ?? configDirOf(c) ?? '';
      if (deps.dryRun) {
        step.skip('rollback', `would put back ${last.rollbackRef}${o.restoreConfig ? ` and the settings from ${last.backup}` : ''}`);
        j.state = 'rolled-back';
        return;
      }
      if (o.restoreConfig) {
        // A safety copy of today's settings before they are replaced.
        try {
          await deps.docker.stop(j.service);
        } catch {
          // checked by isStopped
        }
        if (!(await isStopped(j.service))) return refuse(j, step, `${labelOf(j.service)} didn't stop, so nothing was changed.`);
        const safety = join(deps.backupDir, `${j.service}-${stamp()}.tar.gz`);
        try {
          await step.run('backup', () => deps.files.backupDir(dir, safety, { exclude: excludeOf(j.service) }), `today's settings saved to ${safety}`);
        } catch (e) {
          await deps.docker.start(j.service).catch(() => undefined);
          j.error = `Couldn't save today's settings first (${e instanceof Error ? e.message : 'error'}), so nothing was restored.`;
          j.state = 'refused';
          return;
        }
      }
      await rollBack(j, step, { restoreConfig: o.restoreConfig, repo, tag, ref: last.rollbackRef, dir, file: last.backup });
    });
  }

  /** The last job of every service (for the admin after a restart). */
  const lastAll = (): Record<string, UpdateJob> => {
    const out: Record<string, UpdateJob> = {};
    for (const s of deps.services) { const l = last(s); if (l) out[s] = l; }
    return out;
  };

  const job = (id: string): UpdateJob | null => {
    const j = jobs.find((x) => x.id === id);
    if (!j) return null;
    const { rollbackRef: _r, configDir: _c, ...pub } = j;
    return pub;
  };
  const last = (service: string): UpdateJob | null => {
    const j = [...jobs].reverse().find((x) => x.service === service);
    return j ? job(j.id) : null;
  };
  const current = (): UpdateJob | null => {
    const j = [...jobs].reverse().find((x) => x.state === 'running');
    return j ? job(j.id) : null;
  };
  const wait = async (id: string): Promise<void> => { await finished.get(id); };

  return { status, check, disk: async () => ({ freeBytes: await deps.files.freeBytes(deps.backupDir) }), update, rollback, job, last, lastAll, current, wait, dryRun: deps.dryRun };
}
export type Jobs = ReturnType<typeof createJobs>;
