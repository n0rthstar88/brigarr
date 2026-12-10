import { describe, expect, it, vi } from 'vitest';
import { ClientError, type ArrRelease } from '@brigarr/clients';
import { WRITES_OFF } from '@brigarr/contracts';
import { ConflictError, createLock } from '../src/server/apply-service';
import type { AdminSession } from '../src/server/auth-types';
import { BadRequestError } from '../src/server/classification-service';
import { openDb } from '../src/server/db';
import { createReleaseService } from '../src/server/release-service';
import { ALL_WRITES_OFF, ALL_WRITES_ON, type WritesOn } from '../src/server/writes';

const NOW = new Date('2026-11-25T10:00:00Z');
const JAMES: AdminSession = { sub: 'u1', name: 'James', groups: ['brigarr-admins'], expiresAt: Number.MAX_SAFE_INTEGER };

const rel = (guid: string, over: Partial<ArrRelease> = {}): ArrRelease => ({
  guid, indexerId: 3, indexer: 'brigarr-fake-indexer', title: `Lo.2009.${guid}.1080p.WEB-DL-BRIGTEST`, ageDays: 3, sizeBytes: 2e9,
  quality: 'WEBDL-1080p', languages: ['English'], score: 0, formats: [], releaseGroup: 'BRIGTEST', allowed: true, rejections: [],
  qualityWeight: null, seriesId: null, episodeIds: [], ...over,
});

function setup(releases: () => ArrRelease[] | Promise<ArrRelease[]>, writesOn: WritesOn = ALL_WRITES_ON) {
  const db = openDb(':memory:');
  db.prepare('INSERT INTO library_items (key, source, json) VALUES (?, ?, ?)').run('radarr:420', 'radarr', JSON.stringify({ key: 'radarr:420', title: 'Lo' }));
  const mk = () => ({
    releases: vi.fn(async (_t: { titleId: number; season?: number; episodeId?: number }) => releases()),
    grab: vi.fn(async (_r: { guid: string; indexerId: number }) => {}),
  });
  const arr = { sonarr: mk(), radarr: mk() };
  const lock = createLock();
  const clock = { now: NOW.getTime() };
  const svc = createReleaseService({ arr, lock, writesOn: () => writesOn, db, now: () => new Date(clock.now) });
  const logs = () => db.prepare('SELECT who_sub, who_name, action, target, after_json FROM change_log ORDER BY id').all() as Array<{
    who_sub: string; who_name: string; action: string; target: string; after_json: string;
  }>;
  return { db, arr, lock, svc, logs, clock };
}

const MOVIE = { app: 'radarr', titleId: 420 } as const;

describe('release service list', () => {
  it('sorts allowed first then score then quality then newest', async () => {
    const s = setup(() => [
      rel('rejected-high', { allowed: false, score: 5000, rejections: ['Not English'] }),
      rel('old-1080', { score: 100, ageDays: 300 }),
      rel('new-720', { score: 100, quality: 'WEBDL-720p', ageDays: 1 }),
      rel('new-1080', { score: 100, ageDays: 2 }),
      rel('uhd', { score: 100, quality: 'WEBDL-2160p', ageDays: 50 }),
      rel('best-score', { score: 900, quality: 'HDTV-720p', ageDays: 900 }),
      rel('unknown', { score: 100, quality: 'Unknown', ageDays: 0 }),
    ]);
    const out = await s.svc.list(MOVIE);
    expect(out.map((r) => r.guid)).toEqual(['best-score', 'uhd', 'new-1080', 'old-1080', 'new-720', 'unknown', 'rejected-high']);
    // The app's own quality weight wins over the fixed rank when it sends one for every release.
    const w = setup(() => [rel('a', { quality: 'WEBDL-2160p', qualityWeight: 10 }), rel('b', { quality: 'WEBDL-720p', qualityWeight: 20 })]);
    expect((await w.svc.list(MOVIE)).map((r) => r.guid)).toEqual(['b', 'a']);
    // The weight is for sorting only; the answer is the Release contract.
    expect(Object.keys(out[0]!)).not.toContain('qualityWeight');
    expect(s.arr.radarr.releases).toHaveBeenCalledWith({ titleId: 420 });
  });

  it('a Sonarr search needs a season or an episode; an unreachable app is a fixed "try again" error', async () => {
    const s = setup(() => { throw new ClientError('sonarr', 'unreachable'); });
    await expect(s.svc.list({ app: 'sonarr', titleId: 125 })).rejects.toThrow(BadRequestError);
    expect(s.arr.sonarr.releases).not.toHaveBeenCalled();
    const err = await s.svc.list({ app: 'sonarr', titleId: 125, episodeId: 9001 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as Error).message).toBe('Sonarr could not search for releases. Try again.');
    expect(s.arr.sonarr.releases).toHaveBeenCalledWith({ titleId: 125, episodeId: 9001 });
  });

  it('an episodeId from another series is refused', async () => {
    const s = setup(() => [rel('a', { seriesId: 125, episodeIds: [9001] }), rel('b', { seriesId: 777, episodeIds: [9001] })]);
    const err = await s.svc.list({ app: 'sonarr', titleId: 125, episodeId: 9001 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadRequestError);
    expect((err as Error).message).toBe('That episode is not part of this show.');
    // Nor can it be grabbed under the wrong show.
    await expect(s.svc.grab({ app: 'sonarr', titleId: 125, episodeId: 9001 }, { guid: 'a', indexerId: 3 }, JAMES)).rejects.toThrow(BadRequestError);
    expect(s.arr.sonarr.grab).not.toHaveBeenCalled();
    const ok = setup(() => [rel('a', { seriesId: 125, episodeIds: [9001] })]);
    expect((await ok.svc.list({ app: 'sonarr', titleId: 125, episodeId: 9001 })).map((r) => r.guid)).toEqual(['a']);
    expect(Object.keys((await ok.svc.list({ app: 'sonarr', titleId: 125, episodeId: 9001 }))[0]!)).not.toContain('seriesId');
  });
});

describe('release service grab', () => {
  it('grab refuses a rejected or unknown guid', async () => {
    const s = setup(() => [rel('ok'), rel('nope', { allowed: false, rejections: ['Not English'] })]);
    for (const r of [{ guid: 'nope', indexerId: 3 }, { guid: 'missing', indexerId: 3 }, { guid: 'ok', indexerId: 99 }]) {
      const err = await s.svc.grab(MOVIE, r, JAMES).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(BadRequestError);
      expect((err as Error).message).toBe("This release can't be picked");
    }
    expect(s.arr.radarr.grab).not.toHaveBeenCalled();
    expect(s.logs()).toEqual([]);
    expect(s.lock.holder()).toBeNull();
  });

  it('grab refused with writes off', async () => {
    const s = setup(() => [rel('ok')], { ...ALL_WRITES_ON, radarr: false });
    await expect(s.svc.grab(MOVIE, { guid: 'ok', indexerId: 3 }, JAMES)).rejects.toThrow(WRITES_OFF);
    const off = setup(() => [rel('ok')], ALL_WRITES_OFF);
    await expect(off.svc.grab({ app: 'sonarr', titleId: 125, season: 1 }, { guid: 'ok', indexerId: 3 }, JAMES)).rejects.toThrow(BadRequestError);
    for (const x of [s, off]) {
      expect(x.arr.radarr.releases).not.toHaveBeenCalled();
      expect(x.arr.sonarr.releases).not.toHaveBeenCalled();
      expect(x.arr.radarr.grab).not.toHaveBeenCalled();
      expect(x.logs()).toEqual([]);
    }
  });

  it('grab validates against a recent list without searching again', async () => {
    const s = setup(() => [rel('ok')]);
    await s.svc.list(MOVIE);
    s.clock.now += 14 * 60_000;
    await s.svc.grab(MOVIE, { guid: 'ok', indexerId: 3 }, JAMES);
    expect(s.arr.radarr.releases).toHaveBeenCalledTimes(1);
    expect(s.arr.radarr.grab).toHaveBeenCalledWith({ guid: 'ok', indexerId: 3 });
  });

  it('grab re-searches without the lock when the cache is stale', async () => {
    let lockedDuringSearch: unknown = 'unset';
    const s = setup(() => { lockedDuringSearch = s.lock.holder(); return [rel('ok')]; });
    await s.svc.list(MOVIE);
    s.clock.now += 16 * 60_000;
    await s.svc.grab(MOVIE, { guid: 'ok', indexerId: 3 }, JAMES);
    expect(s.arr.radarr.releases).toHaveBeenCalledTimes(2);
    expect(lockedDuringSearch).toBeNull();
    expect(s.arr.radarr.grab).toHaveBeenCalledTimes(1);
  });

  it('a guid listed for one target can\'t be grabbed under another', async () => {
    let answer = [rel('ep1', { seriesId: 125 })];
    const s = setup(() => answer);
    await s.svc.list({ app: 'sonarr', titleId: 125, episodeId: 9001 });
    // The other target's own search doesn't offer it.
    answer = [rel('ep2', { seriesId: 125 })];
    for (const t of [{ app: 'sonarr', titleId: 125, episodeId: 9002 }, { app: 'sonarr', titleId: 125, season: 1 }] as const) {
      await expect(s.svc.grab(t, { guid: 'ep1', indexerId: 3 }, JAMES)).rejects.toThrow("This release can't be picked");
    }
    // The radarr side never saw it either.
    await expect(s.svc.grab(MOVIE, { guid: 'ep1', indexerId: 3 }, JAMES)).rejects.toThrow("This release can't be picked");
    expect(s.arr.sonarr.grab).not.toHaveBeenCalled();
    expect(s.arr.radarr.grab).not.toHaveBeenCalled();
  });

  it('the lock is held only for the POST', async () => {
    const seen: unknown[] = [];
    const s = setup(() => { seen.push(['search', s.lock.holder()]); return [rel('ok')]; });
    s.arr.radarr.grab.mockImplementation(async () => { seen.push(['grab', s.lock.holder()?.label ?? null]); });
    await s.svc.grab(MOVIE, { guid: 'ok', indexerId: 3 }, JAMES);
    expect(seen).toEqual([['search', null], ['grab', 'Picking a release']]);
    expect(s.lock.holder()).toBeNull();
  });

  it('grab takes the lock and writes change_log', async () => {
    let heldDuring: unknown = null;
    const s = setup(() => [rel('ok', { title: 'Lo.2009.MULTi.1080p.BluRay.x264-BRIGTEST', indexer: 'brigarr-fake-indexer' })]);
    s.arr.radarr.grab.mockImplementation(async () => { heldDuring = s.lock.holder(); });
    await s.svc.grab(MOVIE, { guid: 'ok', indexerId: 3 }, JAMES);
    expect(heldDuring).toMatchObject({ kind: 'downloads', planKind: null, label: 'Picking a release' });
    expect(s.lock.holder()).toBeNull();
    // A fresh search before the grab, then the grab itself.
    expect(s.arr.radarr.releases).toHaveBeenCalledTimes(1);
    expect(s.arr.radarr.grab).toHaveBeenCalledWith({ guid: 'ok', indexerId: 3 });
    const rows = s.logs();
    expect(rows).toMatchObject([{ who_sub: 'u1', who_name: 'James', action: 'downloads.grab', target: 'radarr:420' }]);
    // Exactly these fields: never the guid or a download link.
    expect(JSON.parse(rows[0]!.after_json)).toEqual({
      app: 'radarr', title: 'Lo', release: 'Lo.2009.MULTi.1080p.BluRay.x264-BRIGTEST', indexer: 'brigarr-fake-indexer',
    });
  });

  it('grab refuses while another change holds the lock, and a failed grab is logged and answered plainly', async () => {
    const s = setup(() => [rel('ok')]);
    const release = s.lock.tryAcquire({ kind: 'apply', planKind: 'folders', label: 'Applying folders' })!;
    await expect(s.svc.grab(MOVIE, { guid: 'ok', indexerId: 3 }, JAMES)).rejects.toThrow(ConflictError);
    expect(s.arr.radarr.grab).not.toHaveBeenCalled();
    release();

    s.arr.radarr.grab.mockRejectedValueOnce(new ClientError('radarr', 'HTTP 500', 500));
    const err = await s.svc.grab(MOVIE, { guid: 'ok', indexerId: 3 }, JAMES).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as Error).message).toBe('Radarr did not take the release. Try again.');
    expect(s.lock.holder()).toBeNull();
    expect(s.logs()).toHaveLength(1);
    expect(JSON.parse(s.logs()[0]!.after_json)).toMatchObject({ failed: 'radarr: HTTP 500' });
  });

  it('grab anyway takes a rejected release and logs the reasons', async () => {
    const s = setup(() => [rel('sd', { allowed: false, rejections: ['WEBDL-480p is not wanted in profile'] })]);
    await s.svc.grab(MOVIE, { guid: 'sd', indexerId: 3, anyway: true }, JAMES);
    expect(s.arr.radarr.grab).toHaveBeenCalledWith({ guid: 'sd', indexerId: 3 });
    expect(JSON.parse(s.logs()[0]!.after_json)).toMatchObject({ anyway: true, rejections: ['WEBDL-480p is not wanted in profile'] });
  });

  it('grab anyway never takes a blocklisted release', async () => {
    const s = setup(() => [rel('bl', { allowed: false, rejections: ['Release is blocklisted'] })]);
    await expect(s.svc.grab(MOVIE, { guid: 'bl', indexerId: 3, anyway: true }, JAMES)).rejects.toThrow("Blocklisted releases can't be grabbed here.");
    expect(s.arr.radarr.grab).not.toHaveBeenCalled();
    expect(s.logs()).toEqual([]);
  });

  it('a rejected release without anyway is still refused', async () => {
    const s = setup(() => [rel('sd', { allowed: false, rejections: ['x'] })]);
    await expect(s.svc.grab(MOVIE, { guid: 'sd', indexerId: 3, anyway: false }, JAMES)).rejects.toThrow("This release can't be picked");
  });
});
