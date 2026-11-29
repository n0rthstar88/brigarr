import type { UpdateJob } from '@brigarr/contracts';
import { describe, expect, it } from 'vitest';
import { ConflictError } from '../src/server/apply-service';
import { updateHandlers, updatesSource } from '../src/server/alerts/updates';
import { DISCORD_WHO } from '../src/server/discord-actions';

const job = (o: Partial<UpdateJob>): UpdateJob => ({ id: 'j', service: 'sonarr', kind: 'update', dryRun: false, state: 'updated', steps: [], oldDigest: null, newDigest: null, oldVersion: '4.0.17', newVersion: '4.0.18', backup: null, startedAt: '', endedAt: '', error: null, ...o });

function svc(o: { rows?: { service: string; state: string }[]; end?: UpdateJob; busy?: boolean } = {}) {
  const alerts = [{ key: 'versions:1', content: '🔔 Updates available: Sonarr 4.0.18, Radarr 7.0.3 — see Updates in Brigarr.', services: ['sonarr', 'radarr'] }, { key: 'job:1', content: '✅ Updated Sonarr' }];
  const calls: string[] = [];
  return {
    calls,
    pendingAlerts: () => alerts,
    markAlerted: () => {},
    view: () => ({ rows: o.rows ?? [{ service: 'sonarr', state: 'update' }, { service: 'radarr', state: 'update' }, { service: 'bazarr', state: 'update' }] }) as never,
    updateAndWait: async (s: string, who: { name: string }) => { calls.push(`${s} ${who.name}`); if (o.busy) throw new ConflictError('Another change is still running.'); return o.end ?? job({ service: s }); },
  };
}

describe('update alerts', () => {
  it('versions alert gets one Update button per app; job alerts get none', () => {
    const [a, b] = updatesSource(svc()).pending();
    expect(a).toMatchObject({ kind: 'updates', actions: { about: { type: 'update', services: ['sonarr', 'radarr'] }, buttons: ['update.one'] } });
    expect(b!.actions).toBeUndefined();
    expect(updateHandlers(svc())['update.one'].variants!({ type: 'update', services: ['sonarr', 'radarr'] })).toEqual([{ arg: 'sonarr', label: 'Update Sonarr' }, { arg: 'radarr', label: 'Update Radarr' }]);
  });

  it('update tap runs the update and ends with the result', async () => {
    const s = svc();
    const h = updateHandlers(s)['update.one'];
    expect(await h.run({ type: 'update', services: ['sonarr'] }, DISCORD_WHO('1'), { arg: 'sonarr' })).toBe('✅ Updated Sonarr 4.0.17 → 4.0.18');
    expect(s.calls).toEqual(['sonarr The owner (via Discord)']);
  });

  it('result lines: new build, rolled back, needs you, up to date', async () => {
    const run = (end: UpdateJob) => updateHandlers(svc({ end }))['update.one'].run({ type: 'update', services: ['bazarr'] }, DISCORD_WHO('1'), { arg: 'bazarr' });
    expect(await run(job({ service: 'bazarr', oldVersion: '1.6.2', newVersion: '1.6.2' }))).toBe('✅ Updated Bazarr 1.6.2 (new build)');
    expect(await run(job({ service: 'bazarr', state: 'rolled-back', oldVersion: '1.6.2', newVersion: '1.7.0' }))).toBe('⚠️ Bazarr: update failed — rolled back to 1.6.2');
    expect(await run(job({ service: 'bazarr', state: 'needs-you', error: 'container would not start' }))).toBe('🛑 Bazarr: container would not start — needs you');
    expect(await run(job({ service: 'bazarr', state: 'up-to-date' }))).toBe('Bazarr was already up to date');
  });

  it('update no longer on offer', () => {
    const h = updateHandlers(svc({ rows: [{ service: 'sonarr', state: 'up-to-date' }, { service: 'radarr', state: 'update' }] }))['update.one'];
    expect(h.stillValid({ type: 'update', services: ['sonarr', 'radarr'] }, 'sonarr')).toEqual({ ok: false, text: 'Sonarr is already up to date.' });
    expect(h.stillValid({ type: 'update', services: ['sonarr', 'radarr'] }, 'radarr')).toEqual({ ok: true });
  });

  it('update lock busy throws (buttons come back)', async () => {
    const h = updateHandlers(svc({ busy: true }))['update.one'];
    await expect(h.run({ type: 'update', services: ['sonarr'] }, DISCORD_WHO('1'), { arg: 'sonarr' })).rejects.toThrow('Another change is still running.');
  });
  it('no rows yet (restart) or a failed check keeps the button: run says still checking', async () => {
    for (const rows of [[], [{ service: 'sonarr', state: 'unknown' }]]) {
      const h = updateHandlers(svc({ rows }))['update.one'];
      expect(h.stillValid({ type: 'update', services: ['sonarr'] }, 'sonarr')).toEqual({ ok: true });
      await expect(h.run({ type: 'update', services: ['sonarr'] }, DISCORD_WHO('1'), { arg: 'sonarr' })).rejects.toThrow('Brigarr is still checking for updates — try again in a minute.');
    }
  });
});
