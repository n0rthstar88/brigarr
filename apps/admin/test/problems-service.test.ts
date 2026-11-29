import { describe, expect, it } from 'vitest';
import { openDb } from '../src/server/db';
import type { DiskFolder } from '../src/server/disk-scan';
import { createProblemsService, nextNightly } from '../src/server/problems-service';
import type { Snapshot } from '../src/server/snapshot';
import { james, makeItem } from './helpers';

const ANIME = '/data/Media-Server/Anime';
const folder = (path: string, files: string[]): DiskFolder => ({ path, root: ANIME, files: files.map((rel) => ({ rel, bytes: 1 })) });

/** A world the test edits between runs. */
function world() {
  const w = {
    disk: [folder(`${ANIME}/Akira (1988)`, ['Akira.ITA.mkv'])] as DiskFolder[],
    items: [makeItem({ kind: 'movie', sourceId: 1, title: 'Lo', path: `${ANIME}/Lo (2009)` })],
    failed: [] as Snapshot['failed'],
    holder: null as null | { id: number },
    clock: new Date('2026-11-25T04:00:00Z'),
    snapshots: 0,
  };
  w.disk.push(folder(`${ANIME}/Lo (2009)`, ['lo.mkv']));
  const db = openDb(':memory:');
  const slept: number[] = [];
  const svc = createProblemsService({
    db,
    snapshot: async () => {
      w.snapshots++;
      return {
        takenAt: w.clock.toISOString(), items: w.items, disk: w.disk, roots: [ANIME], unreadable: [], jellyfin: [], classifications: new Map(),
        quality: { sonarr: { differences: [] }, radarr: { differences: [] } }, failed: w.failed, indexers: null,
      };
    },
    lock: { holder: () => w.holder as never },
    now: () => w.clock,
    sleep: async (ms) => { slept.push(ms); w.clock = new Date(w.clock.getTime() + ms); },
  });
  return { w, db, svc, slept };
}

describe('problems service', () => {
  it('new finding opens', async () => {
    const { svc } = world();
    const run = await svc.run('manual');
    expect(run.counts).toEqual({ 'unowned-folder': 1 });
    const [p] = svc.list('open');
    expect(p).toMatchObject({ kind: 'unowned-folder', state: 'open', reopened: false, firstSeen: '2026-11-25T04:00:00.000Z' });
    expect(svc.openCount()).toBe(1);
  });

  it('dismissed stays dismissed on same fingerprint', async () => {
    const { svc, db } = world();
    await svc.run('manual');
    const id = svc.list('open')[0]!.id;
    svc.dismiss(id, 'extras', james);
    await svc.run('nightly');
    expect(svc.get(id)).toMatchObject({ state: 'dismissed', dismissedBy: 'James', dismissNote: 'extras' });
    expect(svc.openCount()).toBe(0);
    expect(svc.list('dismissed').map((p) => p.id)).toEqual([id]);
    const log = db.prepare("SELECT action FROM change_log WHERE action LIKE 'problems.%'").all();
    expect(log).toEqual([{ action: 'problems.dismiss' }]);
  });

  it('dismissed reopens on changed fingerprint with reopened flag', async () => {
    const { svc, w } = world();
    await svc.run('manual');
    const id = svc.list('open')[0]!.id;
    svc.dismiss(id, undefined, james);
    w.disk[0] = folder(`${ANIME}/Akira (1988)`, ['Akira.ITA.mkv', 'Akira.ENG.mkv']);
    await svc.run('nightly');
    expect(svc.get(id)).toMatchObject({ state: 'open', reopened: true });
  });

  it('undismiss shows it again', async () => {
    const { svc } = world();
    await svc.run('manual');
    const id = svc.list('open')[0]!.id;
    svc.dismiss(id, undefined, james);
    expect(svc.undismiss(id, james).state).toBe('open');
  });

  it('not found marks gone, and it opens again if it comes back', async () => {
    const { svc, w } = world();
    await svc.run('manual');
    const id = svc.list('open')[0]!.id;
    const akira = w.disk.shift()!;
    await svc.run('manual');
    expect(svc.get(id).state).toBe('gone');
    w.disk.unshift(akira);
    await svc.run('manual');
    expect(svc.get(id).state).toBe('open');
  });

  it('skipped source keeps open problems', async () => {
    const { svc, w } = world();
    await svc.run('manual');
    const id = svc.list('open')[0]!.id;
    w.disk = [];
    w.failed = [{ source: 'disk', why: 'cannot read /data/Media-Server/Anime' }];
    const run = await svc.run('nightly');
    expect(svc.get(id).state).toBe('open');
    expect(run.skipped).toContainEqual({ check: 'unowned-folder', why: 'cannot read /data/Media-Server/Anime' });
    expect(svc.latestRun()?.id).toBe(run.id);
  });

  it('run waits while the lock is held and gives up after 30 min', async () => {
    const { svc, w, slept } = world();
    w.holder = { id: 7 };
    const run = await svc.run('nightly');
    expect(slept.every((ms) => ms === 10_000)).toBe(true);
    expect(slept.length).toBe(180);
    expect(run.skipped).toEqual([{ check: 'all', why: 'a change was running' }]);
    expect(w.snapshots).toBe(0);
    expect(svc.list('all')).toEqual([]);
  });

  it('run waits for the lock and then runs', async () => {
    const { svc, w, slept } = world();
    w.holder = { id: 7 };
    const p = svc.run('nightly');
    await Promise.resolve();
    w.holder = null;
    const run = await p;
    expect(slept.length).toBeGreaterThanOrEqual(1);
    expect(run.counts).toEqual({ 'unowned-folder': 1 });
  });

  it('second run while running returns the same run', async () => {
    const { svc, w } = world();
    const [a, b] = await Promise.all([svc.run('nightly'), svc.run('manual')]);
    expect(a.id).toBe(b.id);
    expect(w.snapshots).toBe(1);
    expect(svc.running()).toBe(false);
  });

  it('recheck answers the fresh finding for one problem', async () => {
    const { svc, w } = world();
    await svc.run('manual');
    const id = svc.list('open')[0]!.id;
    const before = await svc.recheck(id);
    expect(before.fingerprint).toBe(svc.get(id).fingerprint);
    w.disk.shift();
    expect(await svc.recheck(id)).toEqual({ finding: null, fingerprint: null, skipped: null });
  });

  it('afterFix marks fixed when gone, keeps it open with a note when not', async () => {
    const { svc } = world();
    await svc.run('manual');
    const id = svc.list('open')[0]!.id;
    expect(svc.afterFix(id, null).state).toBe('fixed');
    await svc.run('manual');
    const again = svc.list('open')[0]!;
    const fresh = (await svc.recheck(again.id)).finding!;
    expect(svc.afterFix(again.id, fresh, 'Still found after the fix').note).toBe('Still found after the fix');
    expect(svc.get(again.id).state).toBe('open');
  });

  it('runIfStale runs only when the last run is older than the limit', async () => {
    const { svc, w } = world();
    await svc.runIfStale(24 * 3_600_000);
    expect(w.snapshots).toBe(1);
    w.clock = new Date(w.clock.getTime() + 3_600_000);
    await svc.runIfStale(24 * 3_600_000);
    expect(w.snapshots).toBe(1);
  });
});

describe('nextNightly', () => {
  it('next nightly time is 04:00 in Europe/London across a DST change', () => {
    // Clocks go forward on Sunday 29 March 2026: 04:00 BST is 03:00 UTC.
    expect(nextNightly(new Date('2026-03-28T12:00:00Z'), 'Europe/London').toISOString()).toBe('2026-03-29T03:00:00.000Z');
    expect(nextNightly(new Date('2026-03-29T03:30:00Z'), 'Europe/London').toISOString()).toBe('2026-03-30T03:00:00.000Z');
    // Back on Sunday 25 October 2026: 04:00 GMT is 04:00 UTC.
    expect(nextNightly(new Date('2026-10-24T12:00:00Z'), 'Europe/London').toISOString()).toBe('2026-10-25T04:00:00.000Z');
    expect(nextNightly(new Date('2026-11-25T03:59:00Z'), 'Europe/London').toISOString()).toBe('2026-11-25T04:00:00.000Z');
    expect(nextNightly(new Date('2026-11-25T04:00:00Z'), 'Europe/London').toISOString()).toBe('2026-11-26T04:00:00.000Z');
    expect(nextNightly(new Date('2026-11-25T12:00:00Z'), 'America/New_York').toISOString()).toBe('2026-11-26T09:00:00.000Z');
  });
});
