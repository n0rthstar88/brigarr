import type { GitHubRelease, RegistryCheck, ServiceStatus, UpdateJob } from '@brigarr/contracts';
import { describe, expect, it } from 'vitest';
import { createLock } from '../src/server/apply-service';
import { openDb } from '../src/server/db';
import { createUpdatesService } from '../src/server/updates-service';

const WHO = { sub: 's', name: 'Admin' };
const st = (service: string, o: Partial<ServiceStatus> = {}): ServiceStatus => ({
  service, image: `ghcr.io/linuxserver/${service}:latest`, tag: 'latest', digest: `${service}@sha256:old`, versionLabel: null, appVersion: '1.0.0',
  health: 'healthy', createdAt: '', configBytes: 1000, pinned: false, refused: null, ...o,
});
const ck = (service: string, o: Partial<RegistryCheck> = {}): RegistryCheck => ({ service, remoteDigest: `${service}@sha256:old`, remoteAppVersion: '1.0.0', error: null, ...o });
const rel = (v: string): GitHubRelease => ({ tag: `v${v}`, version: v, name: v, publishedAt: '', notes: `notes ${v}`, url: '' });

function world(o: { status?: ServiceStatus[]; check?: RegistryCheck[]; jobEnd?: Record<string, UpdateJob['state']>; down?: boolean; busy?: boolean; github?: Record<string, GitHubRelease[]>; neverEnds?: boolean; current?: UpdateJob | null; last?: Record<string, UpdateJob> } = {}) {
  const db = openDb(':memory:');
  const lock = createLock();
  const calls: string[] = [];
  let n = 0;
  const jobs = new Map<string, UpdateJob>();
  const mk = (service: string, kind: 'update' | 'rollback'): UpdateJob => {
    const j: UpdateJob = { id: `j${++n}`, service, kind, dryRun: false, state: 'running', steps: [], oldDigest: `${service}@sha256:old`, newDigest: `${service}@sha256:new`, oldVersion: '1.0.0', newVersion: '1.1.0', backup: 'b', startedAt: '', endedAt: null, error: null };
    jobs.set(j.id, j);
    if (!o.neverEnds) setTimeout(() => { j.state = o.jobEnd?.[service] ?? 'updated'; j.endedAt = 'x'; }, 5);
    return { ...j };
  };
  const updater = {
    health: async () => ({ ok: true, version: '0.10.0', dryRun: false }),
    status: async () => { if (o.down) throw new Error("The updater isn't answering."); return o.status ?? [st('sonarr'), st('bazarr')]; },
    check: async () => o.check ?? [ck('sonarr'), ck('bazarr')],
    disk: async () => ({ freeBytes: 200e9 }),
    update: async (s: string) => { calls.push(`update ${s}`); if (o.busy) { const { UpdaterBusy } = await import('@brigarr/clients'); throw new UpdaterBusy('Another update is still running.'); } return mk(s, 'update'); },
    rollback: async (s: string, r: boolean) => { calls.push(`rollback ${s} ${r}`); return mk(s, 'rollback'); },
    job: async (id: string) => { if (o.neverEnds) throw new Error("The updater isn't answering."); return { ...jobs.get(id)! }; },
    current: async () => { const c = o.current ?? null; if (c) { jobs.set(c.id, c); setTimeout(() => { c.state = 'updated'; }, 5); } o.current = null; return { job: c }; },
    lastJobs: async () => o.last ?? {},
  };
  const github = { newer: async (repo: string, running: string | null) => ({ releases: (o.github ?? {})[repo] ?? [], error: null as string | null, running }), newest: async () => null };
  const svc = createUpdatesService({ db, updater, github, lock, brigarr: { version: '0.10.0', repo: null }, pollMs: 2, followLimitMs: 40 });
  return { svc, calls, db, lock };
}
const baseJob: UpdateJob = { id: 'x', service: 'sonarr', kind: 'update', dryRun: false, state: 'updated', steps: [], oldDigest: null, newDigest: null, oldVersion: null, newVersion: null, backup: null, startedAt: '', endedAt: null, error: null };
const settle = () => new Promise((r) => setTimeout(r, 60));

describe('updates service', () => {
  it('state per row: up-to-date / update / rebuild / released-not-ready / pinned', async () => {
    const w = world({
      status: [st('sonarr'), st('radarr'), st('bazarr'), st('prowlarr'), st('aura', { pinned: true, refused: 'pinned' })],
      check: [ck('sonarr'), ck('radarr', { remoteDigest: 'radarr@sha256:new', remoteAppVersion: '1.1.0' }), ck('bazarr', { remoteDigest: 'bazarr@sha256:new' }), ck('prowlarr'), ck('aura', { remoteDigest: null })],
      github: { 'Prowlarr/Prowlarr': [rel('1.2.0')], 'Radarr/Radarr': [rel('1.1.0')] },
    });
    const v = await w.svc.checkNow();
    expect(Object.fromEntries(v.rows.map((r) => [r.service, r.state]))).toEqual({ sonarr: 'up-to-date', radarr: 'update', bazarr: 'rebuild', prowlarr: 'released-not-ready', aura: 'pinned' });
    expect(v.rows.find((r) => r.service === 'radarr')).toMatchObject({ newVersion: '1.1.0', label: 'Radarr' });
    expect(v.rows.find((r) => r.service === 'radarr')!.releases.map((r) => r.version)).toEqual(['1.1.0']);
  });

  it('rebuild never in pendingAlerts and not in updateAll', async () => {
    const w = world({ check: [ck('sonarr', { remoteDigest: 'sonarr@sha256:new' }), ck('bazarr')] });
    await w.svc.checkNow();
    expect(w.svc.pendingAlerts()).toEqual([]);
    expect(await w.svc.updateAll(WHO)).toEqual({ queued: [] });
  });

  it('one grouped alert per check for new versions, each version once', async () => {
    const w = world({ check: [ck('sonarr', { remoteDigest: 'sonarr@sha256:new', remoteAppVersion: '1.1.0' }), ck('bazarr', { remoteDigest: 'bazarr@sha256:new', remoteAppVersion: '2.0.0' })] });
    await w.svc.checkNow();
    const a = w.svc.pendingAlerts();
    expect(a).toHaveLength(1);
    expect(a[0]!.content).toContain('Sonarr 1.1.0');
    expect(a[0]!.content).toContain('Bazarr 2.0.0');
    w.svc.markAlerted(a[0]!.key);
    await w.svc.checkNow();
    expect(w.svc.pendingAlerts()).toEqual([]);
  });

  it('finished jobs post once: updated, rolled back, needs you', async () => {
    const w = world({ jobEnd: { sonarr: 'updated', bazarr: 'rolled-back' } });
    await w.svc.checkNow();
    await w.svc.update('sonarr', WHO);
    await settle();
    await w.svc.update('bazarr', WHO);
    await settle();
    const texts = w.svc.pendingAlerts().map((x) => x.content);
    expect(texts[0]).toMatch(/Updated Sonarr 1\.0\.0 → 1\.1\.0/);
    expect(texts[1]).toMatch(/Update failed — rolled back/);
    for (const x of w.svc.pendingAlerts()) w.svc.markAlerted(x.key);
    expect(w.svc.pendingAlerts()).toEqual([]);
  });

  it('version alert lists its services (phase 7b buttons)', async () => {
    const w = world({ check: [ck('sonarr', { remoteDigest: 'sonarr@sha256:new', remoteAppVersion: '1.1.0' }), ck('bazarr', { remoteDigest: 'bazarr@sha256:new', remoteAppVersion: '2.0.0' })] });
    await w.svc.checkNow();
    expect(w.svc.pendingAlerts()[0]!.services).toEqual(['sonarr', 'bazarr']);
  });

  it('updateAndWait resolves with the finished job', async () => {
    const w = world({ jobEnd: { sonarr: 'rolled-back' } });
    await w.svc.checkNow();
    const j = await w.svc.updateAndWait('sonarr', WHO);
    expect(j.state).toBe('rolled-back');
    expect(w.lock.holder()).toBeNull();
  });

  it('a Discord update posts no second message (the alert itself shows the result)', async () => {
    const w = world();
    await w.svc.checkNow();
    await w.svc.updateAndWait('sonarr', { sub: 'discord:1', name: 'The owner (via Discord)' });
    expect(w.svc.pendingAlerts()).toEqual([]);
  });

  it('same-version wording says new build (7a try-out)', async () => {
    const { doneText } = await import('../src/server/updates-service');
    expect(doneText({ ...baseJob, service: 'bazarr', state: 'updated', oldVersion: '1.6.2', newVersion: '1.6.2' })).toBe('✅ Updated Bazarr 1.6.2 (new build)');
    expect(doneText({ ...baseJob, service: 'bazarr', state: 'rolled-back', oldVersion: '1.6.2', newVersion: '1.6.2' })).toBe('⚠️ Bazarr: Update failed — rolled back (same version, older build).');
    expect(doneText({ ...baseJob, service: 'sonarr', state: 'updated', oldVersion: '4.0.17', newVersion: '4.0.18' })).toBe('✅ Updated Sonarr 4.0.17 → 4.0.18');
  });

  it('one update at a time across the lock and the updater', async () => {
    const w = world();
    const release = w.lock.tryAcquire({ kind: 'move', planKind: null, label: 'Moving' })!;
    await expect(w.svc.update('sonarr', WHO)).rejects.toThrow(/still running/);
    release();
    const b = world({ busy: true });
    await expect(b.svc.update('sonarr', WHO)).rejects.toThrow('Another update is still running.');
    expect(b.lock.holder()).toBeNull();
  });

  it('the lock is held until the job ends', async () => {
    const w = world();
    await w.svc.update('sonarr', WHO);
    expect(w.lock.holder()).toMatchObject({ kind: 'updates', label: 'Updating Sonarr' });
    await settle();
    expect(w.lock.holder()).toBeNull();
  });

  it('update all runs one at a time and stops at the first failure', async () => {
    const w = world({
      status: [st('sonarr'), st('radarr'), st('bazarr')],
      check: ['sonarr', 'radarr', 'bazarr'].map((s) => ck(s, { remoteDigest: `${s}@sha256:new`, remoteAppVersion: '1.1.0' })),
      jobEnd: { sonarr: 'updated', radarr: 'rolled-back', bazarr: 'updated' },
    });
    await w.svc.checkNow();
    expect(await w.svc.updateAll(WHO)).toEqual({ queued: ['sonarr', 'radarr', 'bazarr'] });
    await new Promise((r) => setTimeout(r, 150));
    expect(w.calls).toEqual(['update sonarr', 'update radarr']);
  });

  it('change log gets updates.update / updates.rollback with old → new', async () => {
    const w = world();
    await w.svc.checkNow();
    await w.svc.update('sonarr', WHO);
    await settle();
    await w.svc.rollback('sonarr', false, WHO);
    await settle();
    const rows = w.db.prepare("SELECT action, target, after_json FROM change_log WHERE action LIKE 'updates.%' ORDER BY id").all() as { action: string; target: string; after_json: string }[];
    expect(rows.map((r) => r.action)).toEqual(['updates.update', 'updates.rollback']);
    expect(JSON.parse(rows[0]!.after_json)).toMatchObject({ from: '1.0.0', to: '1.1.0', result: 'updated' });
    expect(w.calls).toContain('rollback sonarr false');
  });

  it('lost contact after the poll limit releases the lock and posts', async () => {
    const w = world({ neverEnds: true });
    await w.svc.checkNow();
    await w.svc.update('sonarr', WHO);
    await new Promise((r) => setTimeout(r, 120));
    expect(w.lock.holder()).toBeNull();
    expect(w.svc.pendingAlerts().map((a) => a.content).join()).toMatch(/Lost contact with the updater during the Sonarr update/);
    expect(w.svc.view().rows.find((r) => r.service === 'sonarr')!.lastJob!.state).toBe('interrupted');
  });

  it('a running job on the updater is followed after a restart', async () => {
    const running: UpdateJob = { id: 'r1', service: 'bazarr', kind: 'update', dryRun: false, state: 'running', steps: [], oldDigest: null, newDigest: null, oldVersion: '1.0', newVersion: '1.1', backup: null, startedAt: '', endedAt: null, error: null };
    const w = world({ current: running });
    await w.svc.checkNow();
    expect(w.lock.holder()).toMatchObject({ kind: 'updates' });
    await settle();
    expect(w.lock.holder()).toBeNull();
    expect(w.svc.pendingAlerts().map((a) => a.content).join()).toMatch(/Updated Bazarr/);
  });

  it('last jobs come from the updater', async () => {
    const last: UpdateJob = { id: 'old', service: 'sonarr', kind: 'update', dryRun: false, state: 'interrupted', steps: [], oldDigest: null, newDigest: null, oldVersion: null, newVersion: null, backup: null, startedAt: '', endedAt: '', error: 'The updater restarted during this update. Please check Sonarr.' };
    const w = world({ last: { sonarr: last } });
    const v = await w.svc.checkNow();
    expect(v.rows.find((r) => r.service === 'sonarr')!.lastJob).toMatchObject({ state: 'interrupted' });
  });

  it('not configured → view.configured false, actions refused', async () => {
    const svc = createUpdatesService({ db: openDb(':memory:'), updater: null, github: { newer: async () => ({ releases: [], error: null }), newest: async () => null }, lock: createLock(), brigarr: { version: '0', repo: null } });
    expect(svc.view().configured).toBe(false);
    await expect(svc.update('sonarr', WHO)).rejects.toThrow(/not set up/);
  });

  it('a failing updater keeps the last view with an error', async () => {
    const w = world();
    await w.svc.checkNow();
    const down = world({ down: true });
    const v = await down.svc.checkNow();
    expect(v.error).toBe("The updater isn't answering.");
    expect((await w.svc.checkNow()).rows).toHaveLength(2);
  });
});
