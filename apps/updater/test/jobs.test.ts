import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Health, UpdateJob } from '@brigarr/contracts';
import { describe, expect, it } from 'vitest';
import { composeImages } from '../src/compose';
import { createJobs, type JobsDeps } from '../src/jobs';

const GB = 1024 ** 3;

function world(o: {
  dryRun?: boolean; health?: Health; after?: Health[]; rollbackHealth?: Health[]; free?: number; configBytes?: number;
  sameDigest?: boolean; mount?: string; image?: string; jobsFile?: string; service?: string;
  failBackup?: boolean; failRecreate?: boolean; failPull?: boolean; failStop?: boolean; healthThrows?: number; missingRef?: boolean; rollbackTags?: string[];
} = {}) {
  const calls: string[] = [];
  let clock = Date.parse('2026-11-26T12:00:00Z');
  const service = o.service ?? 'sonarr';
  let phase: 'before' | 'after' | 'rollback' = 'before';
  let stopped = false;
  let stopFailed = false;
  const after = [...(o.after ?? ['starting', 'healthy'])];
  const rb = [...(o.rollbackHealth ?? ['healthy'])];
  const image = o.image ?? 'ghcr.io/linuxserver/sonarr:latest';
  const docker: JobsDeps['docker'] = {
    inspectContainer: async (name) => ({
      name, image, imageId: 'sha256:old', repoDigest: 'ghcr.io/linuxserver/sonarr@sha256:old', versionLabel: 'version:- 4.0.16.2944-ls290',
      labels: {}, mounts: [{ source: o.mount ?? `/opt/docker/${name}/config`, target: '/config' }], health: o.health ?? 'healthy', created: '2026-11-02T18:57:21Z',
    }),
    inspectImage: async (ref) => { if (o.missingRef && ref.startsWith('brigarr-rollback/')) throw new Error('No such image'); return { repoDigests: [], versionLabel: 'version:- 4.0.17.2952-ls291' }; },
    start: async (name) => { calls.push(`start ${name}`); phase = 'rollback'; stopped = false; },
    rollbackTags: async () => o.rollbackTags ?? [],
    untag: async (ref) => { calls.push(`untag ${ref}`); },
    pull: async (repo, tag) => { calls.push(`pull ${repo}:${tag}`); if (o.failPull) throw new Error('manifest unknown'); return o.sameDigest ? 'ghcr.io/linuxserver/sonarr@sha256:old' : 'ghcr.io/linuxserver/sonarr@sha256:new'; },
    tag: async (src, repo, tag) => { calls.push(`tag ${src} ${repo}:${tag}`); },
    stop: async (name) => { calls.push(`stop ${name}`); if (o.failStop && phase !== 'before') { stopFailed = true; throw new Error('docker: timeout'); } stopped = true; },
    health: async () => {
      if (o.healthThrows && o.healthThrows-- > 0) throw new Error('docker: socket hang up');
      if (stopped) return 'exited';
      if (stopFailed) return 'healthy';
      if (phase === 'after') return after.length > 1 ? after.shift()! : after[0]!;
      if (phase === 'rollback') return rb.length > 1 ? rb.shift()! : rb[0]!;
      return o.health ?? 'healthy';
    },
  };
  const deps: JobsDeps = {
    docker,
    remote: async () => ({ digest: 'ghcr.io/linuxserver/sonarr@sha256:new', appVersion: '4.0.17.2952' }),
    files: {
      backupDir: async (src, file, x) => { calls.push(`backup ${src} -> ${file.split('/').pop()} exclude=${x.exclude.join(',')}`); if (o.failBackup) throw new Error('tar: No space left on device'); return { file, bytes: 10 }; },
      restoreDir: async (file, dest) => { calls.push(`restore ${file.split('/').pop()} -> ${dest}`); },
      exists: async () => true,
      rotate: async () => { calls.push('rotate'); return []; },
      dirBytes: async () => o.configBytes ?? 100 * 1024 ** 2,
      freeBytes: async () => o.free ?? 200 * GB,
    },
    recreate: async (svc) => {
      calls.push(`recreate ${svc}`);
      const first = phase === 'before';
      phase = first ? 'after' : 'rollback';
      stopped = false;
      if (o.failRecreate && first) throw new Error('compose: exit 1');
    },
    composeImage: () => image,
    services: ['sonarr', 'jellyfin', 'bazarr'], configRoot: '/opt/docker/', backupDir: '/backups',
    jobsFile: o.jobsFile ?? join(mkdtempSync(join(tmpdir(), 'jobs-')), 'jobs.json'),
    dryRun: o.dryRun ?? false,
    now: () => new Date(clock),
    sleep: async (ms) => { clock += ms; },
  };
  const jobs = createJobs(deps);
  const finish = async (j: UpdateJob) => { await jobs.wait(j.id); return jobs.job(j.id)!; };
  return { jobs, calls, finish, deps, setPhase: (p: typeof phase) => { phase = p; } };
}

describe('updater jobs', () => {
  it('dry run changes nothing', async () => {
    const w = world({ dryRun: true });
    const j = await w.finish(w.jobs.update('sonarr'));
    expect(w.calls).toEqual([]);
    expect(j.dryRun).toBe(true);
    expect(j.steps.filter((s) => s.state === 'skipped').map((s) => s.name)).toEqual(['pull', 'record', 'stop', 'backup', 'recreate', 'health']);
    expect(j.steps.find((s) => s.name === 'pull')!.note).toMatch(/would pull/i);
  });

  it('refuses an unhealthy service', async () => {
    const w = world({ health: 'unhealthy' });
    const j = await w.finish(w.jobs.update('sonarr'));
    expect(j.state).toBe('refused');
    expect(j.error).toMatch(/isn't healthy/);
    expect(w.calls).toEqual([]);
  });

  it('refuses when free space is below max(10 GB, 2× config)', async () => {
    const low = world({ free: 9 * GB });
    expect((await low.finish(low.jobs.update('sonarr'))).state).toBe('refused');
    const w = world({ free: 25 * GB, configBytes: 13 * GB });
    expect((await w.finish(w.jobs.update('sonarr'))).error).toMatch(/space/);
  });

  it('same digest after pull → up-to-date, nothing stopped, no rollback tag left', async () => {
    const w = world({ sameDigest: true });
    const j = await w.finish(w.jobs.update('sonarr'));
    expect(j.state).toBe('up-to-date');
    expect(w.calls.some((c) => c.startsWith('stop') || c.startsWith('tag'))).toBe(false);
  });

  it('pull failure before stop → refused "didn\'t start", app still running', async () => {
    const w = world({ failPull: true });
    const j = await w.finish(w.jobs.update('sonarr'));
    expect(j.state).toBe('refused');
    expect(j.error).toMatch(/didn't start.*still running/);
    expect(w.calls.some((c) => c.startsWith('stop'))).toBe(false);
  });

  it('backup fails after stop → old container started again, nothing restored', async () => {
    const w = world({ failBackup: true });
    const j = await w.finish(w.jobs.update('sonarr'));
    expect(j.state).toBe('rolled-back');
    expect(j.error).toMatch(/tar: No space left/);
    expect(w.calls).toContain('start sonarr');
    expect(w.calls.some((c) => c.startsWith('restore'))).toBe(false);
  });

  it('recreate fails → roll back with the backup', async () => {
    const w = world({ failRecreate: true });
    const j = await w.finish(w.jobs.update('sonarr'));
    expect(j.state).toBe('rolled-back');
    expect(w.calls).toContain('restore sonarr-20261126-120000.tar.gz -> /opt/docker/sonarr/config');
  });

  it('a health call that throws counts as starting until the limit', async () => {
    const w = world({ healthThrows: 2 });
    expect((await w.finish(w.jobs.update('sonarr'))).state).toBe('updated');
  });

  it('roll back refuses to restore when the app did not stop', async () => {
    const w = world({ after: ['unhealthy'], failStop: true });
    const j = await w.finish(w.jobs.update('sonarr'));
    expect(j.state).toBe('needs-you');
    expect(w.calls.some((c) => c.startsWith('restore'))).toBe(false);
  });

  it('old rollback tags beyond 3 are removed after an update', async () => {
    const w = world({ rollbackTags: ['brigarr-rollback/sonarr:20261101-000000', 'brigarr-rollback/sonarr:20261110-000000', 'brigarr-rollback/sonarr:20261120-000000', 'brigarr-rollback/sonarr:20261126-120000'] });
    await w.finish(w.jobs.update('sonarr'));
    expect(w.calls.filter((c) => c.startsWith('untag'))).toEqual(['untag brigarr-rollback/sonarr:20261101-000000']);
  });

  it('happy path order: record, tag rollback, pull, stop, backup, rotate, recreate, healthy → updated', async () => {
    const w = world();
    const j = await w.finish(w.jobs.update('sonarr'));
    expect(j.state).toBe('updated');
    expect(w.calls).toEqual([
      'pull ghcr.io/linuxserver/sonarr:latest', 'tag sha256:old brigarr-rollback/sonarr:20261126-120000', 'stop sonarr',
      'backup /opt/docker/sonarr/config -> sonarr-20261126-120000.tar.gz exclude=', 'rotate', 'recreate sonarr',
    ]);
    expect(j).toMatchObject({ oldVersion: '4.0.16.2944', newVersion: '4.0.17.2952', newDigest: 'ghcr.io/linuxserver/sonarr@sha256:new' });
  });

  it('jellyfin backups leave out metadata, cache, transcodes and subtitles', async () => {
    const w = world({ service: 'jellyfin' });
    await w.finish(w.jobs.update('jellyfin'));
    expect(w.calls.find((c) => c.startsWith('backup'))).toContain('exclude=metadata,cache,transcodes,data/subtitles');
  });

  it('unhealthy after recreate → stop, restore, retag old digest, recreate → rolled-back', async () => {
    const w = world({ after: ['starting', 'unhealthy'] });
    const j = await w.finish(w.jobs.update('sonarr'));
    expect(j.state).toBe('rolled-back');
    expect(w.calls.slice(6)).toEqual([
      'stop sonarr', 'restore sonarr-20261126-120000.tar.gz -> /opt/docker/sonarr/config',
      'tag brigarr-rollback/sonarr:20261126-120000 ghcr.io/linuxserver/sonarr:latest', 'recreate sonarr',
    ]);
  });

  it('roll back also unhealthy → needs-you', async () => {
    const w = world({ after: ['unhealthy'], rollbackHealth: ['exited'] });
    expect((await w.finish(w.jobs.update('sonarr'))).state).toBe('needs-you');
  });

  it('starting until the limit counts as unhealthy', async () => {
    const w = world({ after: ['starting'] });
    const j = await w.finish(w.jobs.update('sonarr'));
    expect(j.state).toBe('rolled-back');
    const h = j.steps.find((s) => s.name === 'health')!;
    expect(h.note).toMatch(/300 s/);
    const jf = world({ after: ['starting'], service: 'jellyfin' });
    expect((await jf.finish(jf.jobs.update('jellyfin'))).steps.find((s) => s.name === 'health')!.note).toMatch(/600 s/);
  });

  it('one at a time: second update → Busy', async () => {
    const w = world();
    w.jobs.update('sonarr');
    expect(() => w.jobs.update('bazarr')).toThrow(/still running/);
  });

  it('only listed services', () => {
    const w = world();
    expect(() => w.jobs.update('tdarr')).toThrow();
    expect(() => w.jobs.update('../x')).toThrow();
  });

  it('rollback image only by default; restoreConfig restores the backup', async () => {
    const w = world();
    await w.finish(w.jobs.update('sonarr'));
    w.calls.length = 0;
    w.setPhase('after');
    const r = await w.finish(w.jobs.rollback('sonarr', { restoreConfig: false }));
    expect(r.state).toBe('rolled-back');
    expect(w.calls).toEqual(['stop sonarr', 'tag brigarr-rollback/sonarr:20261126-120000 ghcr.io/linuxserver/sonarr:latest', 'recreate sonarr']);
    w.calls.length = 0;
    w.setPhase('after');
    await w.finish(w.jobs.rollback('sonarr', { restoreConfig: true }));
    expect(w.calls).toContain('restore sonarr-20261126-120000.tar.gz -> /opt/docker/sonarr/config');
  });

  it('manual roll back checks the old image first', async () => {
    const w = world({ missingRef: true });
    await w.finish(w.jobs.update('sonarr'));
    w.calls.length = 0;
    const r = await w.finish(w.jobs.rollback('sonarr', { restoreConfig: false }));
    expect(r.state).toBe('refused');
    expect(r.error).toMatch(/old image is gone/);
    expect(w.calls).toEqual([]);
  });

  it('manual roll back with restoreConfig backs up the current settings first', async () => {
    const w = world();
    await w.finish(w.jobs.update('sonarr'));
    w.calls.length = 0;
    w.setPhase('after');
    await w.finish(w.jobs.rollback('sonarr', { restoreConfig: true }));
    const i = w.calls.findIndex((c) => c.startsWith('backup'));
    expect(i).toBeGreaterThan(-1);
    expect(i).toBeLessThan(w.calls.findIndex((c) => c.startsWith('restore')));
  });

  it('rollback uses the last real update (not up-to-date or dry run)', async () => {
    const w = world();
    await w.finish(w.jobs.update('sonarr'));
    const before = w.jobs.last('sonarr')!;
    expect(before.state).toBe('updated');
    w.deps.dryRun = false;
    const w2 = world({ jobsFile: w.deps.jobsFile, sameDigest: true });
    await w2.finish(w2.jobs.update('sonarr'));
    w2.setPhase('after');
    const r = await w2.finish(w2.jobs.rollback('sonarr', { restoreConfig: true }));
    expect(r.state).toBe('rolled-back');
    expect(w2.calls).toContain('restore sonarr-20261126-120000.tar.gz -> /opt/docker/sonarr/config');
  });

  it('rollback without an earlier update is refused', async () => {
    const w = world();
    expect((await w.finish(w.jobs.rollback('bazarr', { restoreConfig: false }))).state).toBe('refused');
  });

  it('config folder outside /opt/docker → refused', async () => {
    const w = world({ mount: '/etc' });
    expect((await w.finish(w.jobs.update('sonarr'))).error).toMatch(/config folder/);
    expect((await w.jobs.status()).find((s) => s.service === 'sonarr')!.refused).toMatch(/config folder/);
  });

  it('pinned image (@sha256 in compose image) → refused "pinned"', async () => {
    const w = world({ image: 'ghcr.io/linuxserver/sonarr@sha256:abc' });
    expect((await w.finish(w.jobs.update('sonarr'))).error).toMatch(/pinned/);
    expect((await w.jobs.status())[0]!.pinned).toBe(true);
  });

  it('an interrupted job is reported after restart', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'jobs-')), 'jobs.json');
    writeFileSync(file, JSON.stringify({ jobs: [{ id: 'j1', service: 'sonarr', kind: 'update', dryRun: false, state: 'running', steps: [], oldDigest: null, newDigest: null, oldVersion: null, newVersion: null, backup: null, startedAt: '2026-11-26T11:00:00Z', endedAt: null, error: null }] }));
    const w = world({ jobsFile: file });
    expect(w.jobs.job('j1')).toMatchObject({ state: 'interrupted' });
    expect(w.jobs.last('sonarr')!.error).toMatch(/check Sonarr/);
    expect(JSON.parse(readFileSync(file, 'utf8')).jobs[0].state).toBe('interrupted');
  });

  it('status and check report versions and remote digests', async () => {
    const w = world();
    const s = await w.jobs.status();
    expect(s.map((x) => x.service)).toEqual(['sonarr', 'jellyfin', 'bazarr']);
    expect(s[0]).toMatchObject({ appVersion: '4.0.16.2944', tag: 'latest', health: 'healthy', pinned: false, refused: null });
    expect((await w.jobs.check())[0]).toEqual({ service: 'sonarr', remoteDigest: 'ghcr.io/linuxserver/sonarr@sha256:new', remoteAppVersion: '4.0.17.2952', error: null });
  });
});

describe('compose file images', () => {
  it('reads each service image line', () => {
    const text = `services:\n  sabnzbd:\n    image: ghcr.io/linuxserver/sabnzbd:latest\n    container_name: sabnzbd\n  metube:\n    container_name: metube\n    image: "ghcr.io/alexta69/metube"\n  pinned:\n    image: x/y@sha256:abc\n`;
    expect(composeImages(text)).toEqual({ sabnzbd: 'ghcr.io/linuxserver/sabnzbd:latest', metube: 'ghcr.io/alexta69/metube', pinned: 'x/y@sha256:abc' });
  });
});
