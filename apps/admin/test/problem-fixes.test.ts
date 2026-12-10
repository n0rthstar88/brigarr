import type { LibraryItem } from '@brigarr/contracts';
import type { JfLibraryItem } from '@brigarr/clients';
import { describe, expect, it } from 'vitest';
import { createLock } from '../src/server/apply-service';
import { openDb } from '../src/server/db';
import type { DiskFolder } from '../src/server/disk-scan';
import { createProblemFixes, sizeText } from '../src/server/problem-fixes';
import { createProblemsService } from '../src/server/problems-service';
import type { Snapshot } from '../src/server/snapshot';
import { ALL_WRITES_OFF, ALL_WRITES_ON, type WritesOn } from '../src/server/writes';
import { james, makeItem } from './helpers';

const ANIME = '/data/Media-Server/Anime';
const MOVIES = '/data/Media-Server/Movies/Movies';
const folder = (path: string, files: [string, number][]): DiskFolder => ({ path, root: path.slice(0, path.lastIndexOf('/')), files: files.map(([rel, bytes]) => ({ rel, bytes })) });

function world(o: { helper?: boolean; jellyfin?: boolean; writes?: WritesOn; slowQuality?: boolean } = {}) {
  const w = {
    items: [] as LibraryItem[],
    disk: [] as DiskFolder[],
    jf: [] as JfLibraryItem[],
    differences: { sonarr: [] as string[], radarr: [] as string[] },
    writes: o.writes ?? ALL_WRITES_ON,
    onScan: null as null | (() => void),
  };
  const calls: string[] = [];
  let idle: Promise<void> = Promise.resolve();
  const db = openDb(':memory:');
  const snapshot = async (): Promise<Snapshot> => ({
    takenAt: '2026-11-25T04:00:00.000Z', items: w.items, disk: w.disk, roots: [ANIME, MOVIES], unreadable: [], jellyfin: w.jf, classifications: new Map(),
    quality: { sonarr: { differences: w.differences.sonarr }, radarr: { differences: w.differences.radarr } }, failed: [], indexers: null,
  });
  const lock = createLock();
  const problems = createProblemsService({ db, snapshot, lock });
  const arr = (app: 'sonarr' | 'radarr') => ({
    backup: async () => { calls.push(`${app}.backup`); return { name: `${app}-backup.zip` }; },
    removeTitle: async (id: number, x: { exclude: boolean }) => { calls.push(`${app}.removeTitle ${id} ${x.exclude}`); w.items = w.items.filter((i) => !(i.source === app && i.sourceId === id)); },
    repoint: async (id: number, path: string) => { calls.push(`${app}.repoint ${id} ${path}`); },
    rescan: async (id: number) => { calls.push(`${app}.rescan ${id}`); },
    files: async (id: number) => { calls.push(`${app}.files ${id}`); return [
      { id: 501, path: `${ANIME}/Grave of the Fireflies (1988)/Season 1/War of the Worlds - S01E01.mkv`, bytes: 700 },
      { id: 502, path: `${ANIME}/Grave of the Fireflies (1988)/Season 1/War of the Worlds - S01E02.mkv`, bytes: 800 },
    ]; },
    deleteFiles: async (ids: number[]) => { calls.push(`${app}.deleteFiles ${ids.join(',')}`); },
    lookup: async (term: string) => { calls.push(`${app}.lookup ${term}`); return [{ title: 'Akira', year: 1988, tvdbId: null, tmdbId: 149, raw: {} }]; },
    addTitleAt: async (_r: unknown, x: { path: string; qualityProfileId: number }) => { calls.push(`${app}.addTitleAt ${x.path} ${x.qualityProfileId}`); return 9; },
    qualityProfiles: async () => [{ id: 4, name: 'Brigarr 1080p', upgradeAllowed: true, cutoff: 1, items: [], minFormatScore: 0, cutoffFormatScore: 0, formatItems: [] }],
  });
  const fixes = createProblemFixes({
    db, problems, snapshot, lock,
    arr: { sonarr: arr('sonarr'), radarr: arr('radarr') },
    jellyfin: o.jellyfin === false ? null : {
      refreshItem: async (id) => { calls.push(`jellyfin.refreshItem ${id}`); },
      reidentify: async (id, type, ids) => { calls.push(`jellyfin.reidentify ${id} ${type} ${JSON.stringify(ids)}`); },
      scan: async () => { calls.push('jellyfin.scan'); w.onScan?.(); },
    },
    helper: o.helper === false ? null : {
      removeMetadata: async (paths) => { calls.push(`helper.removeMetadata ${paths.join(',')}`); w.disk = w.disk.map((f) => ({ ...f, files: f.files.filter((x) => !paths.includes(`${f.path}/${x.rel}`)) })); return { removed: paths, backedUp: paths, dryRun: false }; },
    },
    apply: {
      qualityPreview: async () => ({ apps: {} as never, plan: { kind: 'quality', changes: [], manualSteps: [], notes: [], fingerprint: 'q'.repeat(64) } }),
      apply: async (kind, body) => {
        calls.push(`apply.apply ${kind} ${body.fingerprint.slice(0, 1)} held=${lock.holder() !== null}`);
        // The real Quality apply runs in the background; whenIdle() settles when it has finished.
        if (o.slowQuality) idle = new Promise((r) => setTimeout(() => { w.differences.radarr = []; r(); }, 20));
        else w.differences.radarr = [];
        return {} as never;
      },
      whenIdle: () => idle,
    },
    writesOn: () => w.writes,
    backupDb: async () => { calls.push('db.backup'); return 'problems-x.db'; },
  });
  return { w, calls, db, problems, fixes, lock };
}

const fruitsBasket = (w: ReturnType<typeof world>['w']) => {
  const p = `${ANIME}/Spirited Away (2001)`;
  w.items = [makeItem({ kind: 'movie', sourceId: 1, title: 'Spirited Away', path: p }), makeItem({ kind: 'show', sourceId: 9, title: 'Fruits Basket', path: p })];
  w.disk = [folder(p, [['Spirited Away (2001).mkv', 5]])];
};

describe('problem fixes', () => {
  it('unlink never deletes files', async () => {
    const { w, calls, problems, fixes, db } = world();
    fruitsBasket(w);
    await problems.run('manual');
    const p = problems.list('open')[0]!;
    const pre = await fixes.preview(p.id, 'unlink', 0);
    expect(pre.touches).toEqual(['sonarr']);
    expect(pre.steps.join(' ')).toContain('keeps its files');
    const after = await fixes.apply(p.id, { fix: 'unlink', fingerprint: pre.fingerprint, targetIndex: 0 }, james);
    expect(calls).toEqual(['sonarr.backup', 'db.backup', 'sonarr.removeTitle 9 true']);
    expect(after.state).toBe('fixed');
    const log = db.prepare("SELECT action, target FROM change_log WHERE action LIKE 'problems.fix%'").all();
    expect(log).toEqual([{ action: 'problems.fix.unlink', target: p.subject }]);
  });

  it('refuses when the fingerprint changed', async () => {
    const { w, calls, problems, fixes } = world();
    fruitsBasket(w);
    await problems.run('manual');
    const p = problems.list('open')[0]!;
    w.disk = [folder(`${ANIME}/Spirited Away (2001)`, [['Spirited Away (2001).mkv', 5], ['extra.mkv', 1]])];
    await expect(fixes.apply(p.id, { fix: 'unlink', fingerprint: p.fingerprint, targetIndex: 0 }, james)).rejects.toThrow('changed');
    expect(calls).toEqual([]);
    expect(problems.get(p.id).fingerprint).not.toBe(p.fingerprint);
  });

  it('writes off refuses every fix and delete with WRITES_OFF', async () => {
    const { w, calls, problems, fixes } = world({ writes: ALL_WRITES_OFF });
    fruitsBasket(w);
    await problems.run('manual');
    const p = problems.list('open')[0]!;
    await expect(fixes.apply(p.id, { fix: 'unlink', fingerprint: p.fingerprint, targetIndex: 0 }, james)).rejects.toThrow("Writes are off");
    expect(calls).toEqual([]);
  });

  it('refuses while another change holds the lock', async () => {
    const { w, problems, fixes, lock } = world();
    fruitsBasket(w);
    await problems.run('manual');
    const p = problems.list('open')[0]!;
    const release = lock.tryAcquire({ kind: 'move', planKind: null, label: 'Moving titles' })!;
    await expect(fixes.apply(p.id, { fix: 'unlink', fingerprint: p.fingerprint, targetIndex: 0 }, james)).rejects.toThrow('Another change is still running.');
    release();
  });

  it('jellyfin-clean removes only metadata via the helper, then refresh and scan', async () => {
    const { w, calls, problems, fixes } = world();
    const p = `${ANIME}/Spirited Away (2001)`;
    w.items = [makeItem({ kind: 'movie', sourceId: 1, title: 'Spirited Away', path: p, tmdbId: 129 })];
    w.disk = [folder(p, [['Spirited Away.mkv', 5], ['tvshow.nfo', 1]])];
    w.jf = [{ id: 'jf1', type: 'Series', name: 'Spirited Away', path: p, tmdbId: null, tvdbId: 7 }];
    await problems.run('manual');
    const jt = problems.list('open').find((x) => x.kind === 'jellyfin-type')!;
    const pre = await fixes.preview(jt.id, 'jellyfin-clean');
    expect(pre.touches).toEqual(['helper', 'jellyfin']);
    w.onScan = () => { w.jf = [{ id: 'jf1', type: 'Movie', name: 'Spirited Away', path: `${p}/Spirited Away.mkv`, tmdbId: 129, tvdbId: null }]; };
    await fixes.apply(jt.id, { fix: 'jellyfin-clean', fingerprint: pre.fingerprint }, james);
    expect(calls).toEqual(['db.backup', `helper.removeMetadata ${p}/tvshow.nfo`, 'jellyfin.refreshItem jf1', 'jellyfin.scan']);
    expect(problems.get(jt.id).state).toBe('fixed');
  });

  it('jellyfin-clean refuses when a new metadata file appeared after the preview', async () => {
    const { w, calls, problems, fixes } = world();
    const p = `${ANIME}/Spirited Away (2001)`;
    w.items = [makeItem({ kind: 'movie', sourceId: 1, title: 'Spirited Away', path: p, tmdbId: 129 })];
    w.disk = [folder(p, [['Spirited Away.mkv', 5], ['tvshow.nfo', 1]])];
    w.jf = [{ id: 'jf1', type: 'Series', name: 'Spirited Away', path: p, tmdbId: null, tvdbId: 7 }];
    await problems.run('manual');
    const jt = problems.list('open').find((x) => x.kind === 'jellyfin-type')!;
    const pre = await fixes.preview(jt.id, 'jellyfin-clean');
    w.disk = [folder(p, [['Spirited Away.mkv', 5], ['tvshow.nfo', 1], ['season01-poster.jpg', 1]])];
    await expect(fixes.apply(jt.id, { fix: 'jellyfin-clean', fingerprint: pre.fingerprint }, james)).rejects.toThrow('changed');
    expect(calls.filter((c) => c.startsWith('helper'))).toEqual([]);
  });

  it('a fix that fails part-way is still written to the change log with its backups', async () => {
    const { w, problems, fixes, db } = world();
    const p = `${ANIME}/Spirited Away (2001)`;
    w.items = [makeItem({ kind: 'movie', sourceId: 1, title: 'Spirited Away', path: p, tmdbId: 129 })];
    w.disk = [folder(p, [['Spirited Away.mkv', 5], ['tvshow.nfo', 1]])];
    w.jf = [{ id: 'jf1', type: 'Series', name: 'Spirited Away', path: p, tmdbId: null, tvdbId: 7 }];
    await problems.run('manual');
    const jt = problems.list('open').find((x) => x.kind === 'jellyfin-type')!;
    const pre = await fixes.preview(jt.id, 'jellyfin-clean');
    w.onScan = () => { throw new Error('jellyfin: scan failed'); };
    await expect(fixes.apply(jt.id, { fix: 'jellyfin-clean', fingerprint: pre.fingerprint }, james)).rejects.toThrow('scan failed');
    const row = db.prepare("SELECT action, after_json FROM change_log WHERE action LIKE 'problems.fix%'").get() as { action: string; after_json: string };
    expect(row.action).toBe('problems.fix.jellyfin-clean');
    expect(JSON.parse(row.after_json)).toMatchObject({ failed: 'jellyfin: scan failed', backups: { db: 'problems-x.db' } });
  });

  it('jellyfin-clean re-identifies only on a wrong id', async () => {
    const { w, calls, problems, fixes } = world();
    const p = `${MOVIES}/The Mummy (2017)`;
    w.items = [makeItem({ kind: 'movie', sourceId: 2, title: 'The Mummy', path: p, tmdbId: 282035 })];
    w.disk = [folder(p, [['m.mkv', 5]])];
    w.jf = [{ id: 'jf2', type: 'Movie', name: 'The Mummy Returns', path: `${p}/m.mkv`, tmdbId: 1734, tvdbId: null }];
    await problems.run('manual');
    const jt = problems.list('open')[0]!;
    const pre = await fixes.preview(jt.id, 'jellyfin-clean');
    expect(pre.touches).toEqual(['jellyfin']);
    expect(jt.fixes.map((x) => x.label)).toEqual(['Match it to the right title in Jellyfin (TMDB 282035)']);
    expect(pre.steps).toEqual(['Jellyfin: match item jf2 to TMDB 282035 (its metadata and poster are replaced)']);
    await fixes.apply(jt.id, { fix: 'jellyfin-clean', fingerprint: pre.fingerprint }, james);
    // Only the re-identify (2026-12-04, Talk to Me): a full refresh queued before it ran after it and
    // re-guessed the wrong title from the file name; a scan isn't needed when no file was removed.
    expect(calls).toEqual(['db.backup', 'jellyfin.reidentify jf2 Movie {"tmdb":282035}']);
  });

  it('remove-metadata refused when helper not configured', async () => {
    const { w, problems, fixes } = world({ helper: false });
    const p = `${ANIME}/Spirited Away (2001)`;
    w.items = [makeItem({ kind: 'movie', sourceId: 1, title: 'Spirited Away', path: p })];
    w.disk = [folder(p, [['s.mkv', 5], ['tvshow.nfo', 1]])];
    await problems.run('manual');
    const m = problems.list('open').find((x) => x.kind === 'metadata')!;
    await expect(fixes.preview(m.id, 'remove-metadata')).rejects.toThrow('helper');
  });

  it('a fix that does not clear the problem leaves it open with a note', async () => {
    const { w, problems, fixes } = world();
    const p = `${MOVIES}/Lo (2009)`;
    w.items = [makeItem({ kind: 'movie', sourceId: 3, title: 'Lo', path: p })];
    await problems.run('manual');
    const m = problems.list('open')[0]!;
    expect(m.kind).toBe('missing-files');
    const pre = await fixes.preview(m.id, 'rescan');
    const after = await fixes.apply(m.id, { fix: 'rescan', fingerprint: pre.fingerprint }, james);
    expect(after.state).toBe('open');
    expect(after.note).toBe('Brigarr checked again after the fix and still finds this problem.');
  });

  it('link-folder offers lookup hits and adds the chosen one at that folder', async () => {
    const { w, calls, problems, fixes } = world();
    w.disk = [folder(`${ANIME}/Akira (1988)`, [['Akira.mkv', 5]])];
    await problems.run('manual');
    const u = problems.list('open')[0]!;
    const pre = await fixes.preview(u.id, 'link-folder');
    expect(pre.choices).toEqual(['Akira (1988) — Radarr']);
    await expect(fixes.apply(u.id, { fix: 'link-folder', fingerprint: pre.fingerprint }, james)).rejects.toThrow('Pick');
    w.items = [];
    const after = await fixes.apply(u.id, { fix: 'link-folder', fingerprint: pre.fingerprint, choice: 0 }, james);
    expect(calls).toContain(`radarr.addTitleAt ${ANIME}/Akira (1988) 4`);
    expect(after.state).toBe('open');
  });

  it('apply-quality hands off to the Quality apply without holding the lock', async () => {
    const { w, calls, problems, fixes } = world();
    w.differences.radarr = ['score'];
    await problems.run('manual');
    const q = problems.list('open')[0]!;
    const pre = await fixes.preview(q.id, 'apply-quality');
    const after = await fixes.apply(q.id, { fix: 'apply-quality', fingerprint: pre.fingerprint }, james);
    expect(calls).toEqual(['apply.apply quality q held=false']);
    expect(after.state).toBe('fixed');
  });
});

describe('live-run fixes', () => {
  it('apply-quality waits for the Quality run before checking again', async () => {
    const { w, problems, fixes } = world({ slowQuality: true });
    w.differences.radarr = ['score'];
    await problems.run('manual');
    const q = problems.list('open')[0]!;
    const pre = await fixes.preview(q.id, 'apply-quality');
    expect((await fixes.apply(q.id, { fix: 'apply-quality', fingerprint: pre.fingerprint }, james)).state).toBe('fixed');
  });

  it('a problem that went away by itself before the fix is marked gone, not fixed', async () => {
    const { w, problems, fixes } = world();
    fruitsBasket(w);
    await problems.run('manual');
    const p = problems.list('open')[0]!;
    w.items = w.items.filter((i) => i.source !== 'sonarr');
    await expect(fixes.preview(p.id, 'unlink', 0)).rejects.toThrow('changed');
    expect(problems.get(p.id).state).toBe('gone');
  });

  it('the unlink step names the title', async () => {
    const { w, problems, fixes } = world();
    fruitsBasket(w);
    await problems.run('manual');
    const pre = await fixes.preview(problems.list('open')[0]!.id, 'unlink', 0);
    expect(pre.steps[0]).toContain('"Fruits Basket"');
  });
});

describe('Delete these files…', () => {
  const plantWrongShow = (w: ReturnType<typeof world>['w']) => {
    const p = `${ANIME}/Grave of the Fireflies (1988)`;
    w.items = [
      makeItem({ kind: 'show', sourceId: 4, title: 'War of the Worlds (1988)', path: p }),
      makeItem({ kind: 'movie', sourceId: 2, title: 'Grave of the Fireflies', path: `${MOVIES}/Grave of the Fireflies (1988)`, year: 1988 }),
    ];
    w.disk = [
      folder(p, [['Grave.mkv', 9], ['Season 1/War of the Worlds - S01E01.mkv', 700], ['Season 1/War of the Worlds - S01E02.mkv', 800]]),
      folder(`${MOVIES}/Grave of the Fireflies (1988)`, [['g.mkv', 9]]),
    ];
  };

  it('sizeText is exact enough to type', () => {
    expect(sizeText(1500)).toBe('1.5 KB');
    expect(sizeText(2)).toBe('2 B');
    expect(sizeText(102_400_000_000)).toBe('102.4 GB');
  });

  it('delete needs the exact total text', async () => {
    const { w, calls, problems, fixes } = world();
    plantWrongShow(w);
    await problems.run('manual');
    const p = problems.list('open').find((x) => x.kind === 'wrong-type')!;
    const pre = await fixes.deletePreview(p.id);
    expect(pre.totalText).toBe('1.5 KB');
    expect(pre.files.map((f) => f.fileId)).toEqual([501, 502]);
    expect(pre.warning).toContain('snapshot of the media drive');
    await expect(fixes.deleteFiles(p.id, { fingerprint: pre.fingerprint, confirm: '1.5 GB' }, james)).rejects.toThrow('Type 1.5 KB');
    expect(calls.filter((c) => c.includes('deleteFiles'))).toEqual([]);
    await fixes.deleteFiles(p.id, { fingerprint: pre.fingerprint, confirm: ' 1.5kb ' }, james);
    expect(calls.slice(-3)).toEqual(['sonarr.backup', 'db.backup', 'sonarr.deleteFiles 501,502']);
  });

  it('delete uses the app file ids recomputed server-side', async () => {
    const { w, calls, problems, fixes, db } = world();
    plantWrongShow(w);
    await problems.run('manual');
    const p = problems.list('open').find((x) => x.kind === 'wrong-type')!;
    const pre = await fixes.deletePreview(p.id);
    await fixes.deleteFiles(p.id, { fingerprint: pre.fingerprint, confirm: pre.totalText }, james);
    expect(calls.filter((c) => c.startsWith('sonarr.files'))).toHaveLength(2);
    const row = db.prepare("SELECT after_json FROM change_log WHERE action = 'problems.delete-files'").get() as { after_json: string };
    expect(JSON.parse(row.after_json).files).toEqual([
      { path: `${ANIME}/Grave of the Fireflies (1988)/Season 1/War of the Worlds - S01E01.mkv`, bytes: 700 },
      { path: `${ANIME}/Grave of the Fireflies (1988)/Season 1/War of the Worlds - S01E02.mkv`, bytes: 800 },
    ]);
  });

  it('delete refuses a problem with nothing deletable', async () => {
    const { w, problems, fixes } = world();
    fruitsBasket(w);
    await problems.run('manual');
    const p = problems.list('open')[0]!;
    await expect(fixes.deletePreview(p.id)).rejects.toThrow("Brigarr can't delete files for this problem");
  });

  it('delete refuses a file the app no longer tracks', async () => {
    const { w, problems, fixes } = world();
    plantWrongShow(w);
    w.disk[0]!.files.push({ rel: 'Season 1/War of the Worlds - S01E03.mkv', bytes: 5 });
    await problems.run('manual');
    const p = problems.list('open').find((x) => x.kind === 'wrong-type')!;
    await expect(fixes.deletePreview(p.id)).rejects.toThrow('no longer tracks');
  });
});
