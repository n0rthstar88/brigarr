import { describe, expect, it } from 'vitest';
import { createAppsDownWatch } from '../src/server/alerts/apps-down';
import { createDriveWatch, isLow } from '../src/server/alerts/drives';
import { reviewSource } from '../src/server/alerts/review';
import { openDb } from '../src/server/db';

const URL0 = 'https://192.0.2.216:8790';
const TZ = 'America/Los_Angeles';
const t0 = new Date('2026-11-26T21:00:00-08:00').getTime();
const at = (min: number) => new Date(t0 + min * 60_000);
const drain = (src: { pending(): { key: string; content: string }[]; mark(k: string): void }) => {
  const out = src.pending();
  for (const a of out) src.mark(a.key);
  return out.map((a) => a.content);
};

describe('drive space alerts', () => {
  it('200 GB floor beats 10 % on small drives; 10 % on big ones; 103 root below 20 GB', () => {
    expect(isLow({ key: 'd', label: 'data', free: 150e9, total: 1e12, kind: 'media' })).toBe(true); // 15 % but under 200 GB
    expect(isLow({ key: 'd', label: 'data', free: 250e9, total: 1e12, kind: 'media' })).toBe(false);
    expect(isLow({ key: 'd', label: 'data3', free: 500e9, total: 6e12, kind: 'media' })).toBe(true); // over 200 GB but under 10 %
    expect(isLow({ key: 'r', label: 'Apps host disk', free: 19e9, total: null, kind: 'root' })).toBe(true);
    expect(isLow({ key: 'r', label: 'Apps host disk', free: 21e9, total: null, kind: 'root' })).toBe(false);
  });

  it('drive crossing alerts once, re-arms after a day above', async () => {
    const db = openDb(':memory:');
    let free = 150e9;
    let now = at(0);
    const w = createDriveWatch({ db, read: async () => [{ key: 'drive:/data3', label: 'data3', free, total: 6e12, kind: 'media' }], adminUrl: URL0, now: () => now });
    await w.tick();
    expect(drain(w.source)).toEqual([`💾 Drive data3 is low: 150 GB free of 6.0 TB — ${URL0}/folders`]);
    now = at(30); await w.tick();
    expect(drain(w.source)).toEqual([]);
    free = 900e9; now = at(60); await w.tick();
    free = 150e9; now = at(90); await w.tick(); // back down within a day: still quiet
    expect(drain(w.source)).toEqual([]);
    free = 900e9; now = at(120); await w.tick();
    now = at(120 + 24 * 60); await w.tick();
    free = 150e9; now = at(121 + 24 * 60); await w.tick();
    expect(drain(w.source)).toHaveLength(1);
  });

  it('a failed read changes nothing', async () => {
    const db = openDb(':memory:');
    const w = createDriveWatch({ db, read: async () => { throw new Error('down'); }, adminUrl: URL0 });
    await w.tick();
    expect(drain(w.source)).toEqual([]);
  });

  it('103 root wording', async () => {
    const db = openDb(':memory:');
    const w = createDriveWatch({ db, read: async () => [{ key: 'root:103', label: 'Apps host disk', free: 12e9, total: null, kind: 'root' }], adminUrl: URL0 });
    await w.tick();
    expect(drain(w.source)).toEqual(['💾 Apps host disk is low: 12 GB free — updates and backups need room']);
  });
});

describe('app down alerts', () => {
  it('app down after 10 failing minutes, back message once', async () => {
    const db = openDb(':memory:');
    let ok = true;
    let now = at(0);
    const w = createAppsDownWatch({ db, probes: [{ name: 'Sonarr', ping: async () => { if (!ok) throw new Error('x'); } }], tz: TZ, now: () => now });
    await w.tick();
    ok = false;
    for (let m = 1; m <= 10; m++) { now = at(m); await w.tick(); }
    expect(drain(w.source)).toEqual([]);
    now = at(11); await w.tick();
    expect(drain(w.source)).toEqual(["🔴 Sonarr can't be reached (since 9:01 PM)"]);
    now = at(12); await w.tick();
    expect(drain(w.source)).toEqual([]);
    ok = true; now = at(24); await w.tick();
    expect(drain(w.source)).toEqual(['🟢 Sonarr is back (down 23 min)']);
    now = at(25); await w.tick();
    expect(drain(w.source)).toEqual([]);
  });

  it('flapping under 10 minutes never alerts', async () => {
    const db = openDb(':memory:');
    let ok = false;
    let now = at(0);
    const w = createAppsDownWatch({ db, probes: [{ name: 'Radarr', ping: async () => { if (!ok) throw new Error('x'); } }], tz: TZ, now: () => now });
    for (let m = 0; m < 30; m++) { now = at(m); ok = m % 9 === 8; await w.tick(); }
    expect(drain(w.source)).toEqual([]);
  });
});

describe('review alerts', () => {
  it('review count up → one alert, down → none', () => {
    const db = openDb(':memory:');
    let n = 3;
    const src = reviewSource({ db, count: () => n, adminUrl: URL0 });
    expect(drain(src)).toEqual([]); // first look: today's count is the baseline
    n = 5;
    expect(drain(src)).toEqual([`📋 2 new on Review — ${URL0}/review`]);
    expect(drain(src)).toEqual([]);
    n = 1;
    expect(drain(src)).toEqual([]);
    n = 2;
    expect(drain(src)).toEqual([`📋 1 new on Review — ${URL0}/review`]);
  });
});

describe('drive readings', () => {
  it('each root folder is matched to the longest disk path holding it; one reading per disk', async () => {
    const { readingsFrom } = await import('../src/server/alerts/drives');
    const disks = [{ path: '/', freeSpace: 5e9, totalSpace: 30e9 }, { path: '/data', freeSpace: 1e12, totalSpace: 8e12 }, { path: '/data3', freeSpace: 2e12, totalSpace: 6e12 }];
    expect(readingsFrom(disks, ['/data/Media-Server/Movies', '/data/Media-Server/Shows', '/data3/Media-Server/Movies', '/elsewhere/x'])).toEqual([
      { key: '/data', label: 'data', free: 1e12, total: 8e12, kind: 'media' },
      { key: '/data3', label: 'data3', free: 2e12, total: 6e12, kind: 'media' },
    ]);
  });
});
