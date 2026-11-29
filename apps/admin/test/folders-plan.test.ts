import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_LAYOUT, legacyAnimeRoot, rootPath, type Layout, type TargetSection } from '@brigarr/contracts';
import type { JfLibrary, RootFolder } from '@brigarr/clients';
import { describe, expect, it } from 'vitest';
import { BadRequestError } from '../src/server/classification-service';
import { openDb } from '../src/server/db';
import { planFolders, loadLayout, saveLayout, type FolderState } from '../src/server/folders-plan';
import { ALL_WRITES_OFF, ALL_WRITES_ON, WRITES_OFF } from '../src/server/writes';

import { FIX, folderState as state, lib, roots, todayLibs } from './plan-states';

const ids = (v: ReturnType<typeof planFolders>, action: string) => v.plan.changes.filter((c) => c.action === action);
const noLegacyTitles = (s: FolderState) => { s.apps.sonarr.titlesByRoot.clear(); s.apps.radarr.titlesByRoot.clear(); return s; };

describe('planFolders', () => {
  it("today's state: six Anime roots blocked, folders to create, no change for existing roots, legacy counts", () => {
    const v = planFolders(state());
    const adds = ids(v, 'add-root');
    expect(adds).toHaveLength(6);
    for (const c of adds) expect(c.blockedBy).toBe("The folder doesn't exist yet. Create it first (see the steps below).");
    expect(adds[0]!.summary).toMatch(/^Add \/data\d?\/Media-Server\/Anime (Movies|Shows) as a root folder in (Radarr|Sonarr)$/);
    expect(v.plan.manualSteps).toHaveLength(6);
    expect(v.plan.manualSteps).toContain('Create the folder /data3/Media-Server/Anime Shows on the media share (owner 1000:1000).');
    expect(v.plan.changes.filter((c) => /Media-Server\/(Movies|Shows|Kids)/.test(c.id) && c.target !== 'jellyfin')).toHaveLength(0);
    expect(v.legacy).toEqual({ sonarr: 32, radarr: 15, jellyfin: 4000 });
    expect(v.plan.notes).toContain("Old shared Anime folder: 32 shows, 15 movies still there. It's removed once empty.");
    expect(v.plan.notes).toContain('SABnzbd category folders are set up in phase 4.');
    expect(v.plan.notes).toContain('No Seerr is set up, so its default folders are skipped.');
  });

  it('with the six folders existing: six unblocked, sorted add-roots with stable ids', () => {
    const v = planFolders(state({}, { folders: true }));
    const adds = ids(v, 'add-root');
    expect(adds.map((c) => c.id)).toEqual([
      'radarr:add-root:/data/Media-Server/Anime Movies',
      'radarr:add-root:/data2/Media-Server/Anime Movies',
      'radarr:add-root:/data3/Media-Server/Anime Movies',
      'sonarr:add-root:/data/Media-Server/Anime Shows',
      'sonarr:add-root:/data2/Media-Server/Anime Shows',
      'sonarr:add-root:/data3/Media-Server/Anime Shows',
    ]);
    expect(adds.every((c) => c.blockedBy === null)).toBe(true);
    expect(v.plan.manualSteps).toEqual([]);
  });

  it('Jellyfin: adds Anime Movies and Anime Shows with the existing folders; Anime library removed only when empty', () => {
    const s = state({}, { folders: true });
    const v = planFolders(s);
    const adds = ids(v, 'add-library');
    expect(adds.map((c) => c.summary)).toEqual([
      'Add the Jellyfin library Anime Movies (movies) with 3 folders',
      'Add the Jellyfin library Anime Shows (tvshows) with 3 folders',
    ]);
    expect(adds[1]!.detail.paths).toHaveLength(3);
    expect(ids(v, 'remove-library')).toHaveLength(0);
    const empty = planFolders(state({ jellyfin: { libraries: todayLibs(), legacyItems: 0 } }, { folders: true }));
    expect(ids(empty, 'remove-library')).toHaveLength(1);
    expect(empty.legacy.jellyfin).toBe(0);
  });

  it('audit F2: one Jellyfin scan after the library changes, only when there are any, blocked when they all are', () => {
    const v = planFolders(state({}, { folders: true }));
    const jf = v.plan.changes.filter((c) => c.target === 'jellyfin');
    expect(jf.at(-1)).toMatchObject({ id: 'jellyfin:scan-libraries', action: 'scan-libraries', blockedBy: null,
      summary: 'Scan the Jellyfin libraries once, so the new folders and what is in them show up' });
    expect(ids(v, 'scan-libraries')).toHaveLength(1);
    // Nothing to add or remove in Jellyfin → no scan.
    const everywhere = (s: TargetSection) => ['data', 'data2', 'data3'].map((d) => rootPath(d, s));
    const all = [lib('Movies', 'movies', everywhere('movies')), lib('Shows', 'tvshows', everywhere('shows')),
      lib('Kids Movies', 'movies', everywhere('kids-movies')), lib('Kids Shows', 'tvshows', everywhere('kids-shows')),
      lib('Anime Movies', 'movies', everywhere('anime-movies')), lib('Anime Shows', 'tvshows', everywhere('anime-shows')),
      lib('Anime', 'tvshows', ['/data/Media-Server/Anime'])];
    const none = planFolders(state({ jellyfin: { libraries: all, legacyItems: 1 } }, { folders: true }));
    expect(none.plan.changes.filter((c) => c.target === 'jellyfin' && c.action !== 'remove-library')).toEqual([]);
    // Every library change blocked (no folders yet) → the scan waits too.
    const noAnime = all.filter((l) => !l.name.startsWith('Anime '));
    const blocked = ids(planFolders(state({ jellyfin: { libraries: noAnime, legacyItems: 1 } })), 'scan-libraries');
    expect(blocked).toHaveLength(1);
    expect(blocked[0]!.blockedBy).toBe('Waits for a Jellyfin library change above.');
  });

  it('blocks a Jellyfin library with no folders yet, and adds missing paths to a present library', () => {
    const v = planFolders(state());
    expect(ids(v, 'add-library').every((c) => c.blockedBy === 'No folders exist yet for this library.')).toBe(true);
    const libs = [...todayLibs(), lib('Anime Shows', 'tvshows', ['/data/Media-Server/Anime Shows'])];
    const s = state({ jellyfin: { libraries: libs, legacyItems: 1 } }, { folders: true });
    const p = ids(planFolders(s), 'add-library-path').filter((c) => c.detail.name === 'Anime Shows');
    expect(p.map((c) => c.id)).toEqual([
      'jellyfin:add-library-path:Anime Shows:/data2/Media-Server/Anime Shows',
      'jellyfin:add-library-path:Anime Shows:/data3/Media-Server/Anime Shows',
    ]);
    expect(p.every((c) => c.blockedBy === null)).toBe(true);
    const missing = planFolders(state({ jellyfin: { libraries: libs, legacyItems: 1 } }));
    expect(ids(missing, 'add-library-path').filter((c) => c.detail.name === 'Anime Shows').every((c) => c.blockedBy?.includes("doesn't exist yet"))).toBe(true);
  });

  it('no managed Jellyfin: no Jellyfin changes, a note', () => {
    const v = planFolders(state({ jellyfin: null }, { folders: true }));
    expect(v.plan.changes.some((c) => c.target === 'jellyfin')).toBe(false);
    expect(v.plan.notes).toContain('No managed Jellyfin is set up, so Jellyfin libraries are skipped.');
    expect(v.legacy.jellyfin).toBeNull();
    expect(v.cells.every((c) => c.jellyfin === null)).toBe(true);
  });

  it('old Anime roots with 0 titles are removed; one with a title is kept', () => {
    const s = noLegacyTitles(state());
    const v = planFolders(s);
    const rm = ids(v, 'remove-root');
    expect(rm).toHaveLength(6);
    expect(rm.filter((c) => c.target === 'sonarr')).toHaveLength(3);
    expect(rm[0]!.summary).toMatch(/^Remove the old shared Anime root \/data\d?\/Media-Server\/Anime from (Radarr|Sonarr) \(no titles left in it\)$/);
    expect(v.plan.notes.some((n) => n.startsWith('Old shared Anime folder'))).toBe(false);
    s.apps.sonarr.titlesByRoot.set(legacyAnimeRoot('data2'), 1);
    const v2 = planFolders(s);
    expect(ids(v2, 'remove-root')).toHaveLength(5);
    expect(v2.plan.changes.find((c) => c.id === 'sonarr:remove-root:/data2/Media-Server/Anime')).toBeUndefined();
  });

  it("never touches what Brigarr doesn't own", () => {
    const s = noLegacyTitles(state({}, { folders: true }));
    s.apps.radarr.roots.push({ id: 90, path: '/data/Media-Server/Music', freeSpace: 1, accessible: true });
    s.apps.radarr.existing.add('/data/Media-Server/Music');
    s.jellyfin = {
      legacyItems: 0,
      libraries: [lib('Music Videos', 'musicvideos', ['/data/Media-Server/Music Videos']), lib('Collections', 'boxsets', []), lib('Shows', 'movies', ['/data/Media-Server/Shows/Shows'])],
    };
    const v = planFolders(s);
    const all = JSON.stringify(v.plan);
    expect(all).not.toMatch(/Music/);
    expect(all).not.toMatch(/Collections/);
    expect(v.plan.notes).toContain('Jellyfin library Shows is type movies; Brigarr expects tvshows. Change it in Jellyfin by hand.');
    expect(v.plan.changes.filter((c) => c.id.includes(':Shows') || c.detail.name === 'Shows')).toHaveLength(0);
  });

  it('an unmounted drive blocks all its changes and lists the steps once', () => {
    const layout: Layout = { drives: ['data', 'data2', 'data3', 'data4'], defaultDrive: 'data3' };
    const v = planFolders(state({ layout, mounted: { data: true, data2: true, data3: true, data4: false } }, { folders: true }));
    const d4 = v.plan.changes.filter((c) => c.id.includes('/data4/'));
    expect(d4).toHaveLength(10); // 6 roots + 4 paths in the existing libraries
    for (const c of d4) expect(c.blockedBy).toBe("The drive data4 isn't mounted in the apps yet.");
    expect(v.plan.manualSteps).toEqual([
      'Add the drive for data4 on the media server and mount it on the machine that runs your apps.',
      'Mount it at /data4 in sonarr, radarr, jellyfin and sabnzbd in the compose file, then recreate those containers.',
      'Come back here and preview again.',
    ]);
  });

  it('writes off blocks everything; the folder-missing reason still wins', () => {
    const v = planFolders(state({ writesOn: ALL_WRITES_OFF }));
    expect(v.plan.changes.length).toBeGreaterThan(0);
    expect(v.plan.changes.every((c) => c.blockedBy !== null)).toBe(true);
    expect(ids(v, 'add-root')[0]!.blockedBy).toContain("doesn't exist yet");
    const off = planFolders(state({ writesOn: ALL_WRITES_OFF }, { folders: true }));
    expect(ids(off, 'add-root')[0]!.blockedBy).toBe("Writes are off for this right now (WRITE_HOSTS or WRITES_STAGE).");
  });

  it('a partial allow-list blocks only the apps it leaves out', () => {
    const v = planFolders(state({ writesOn: { sonarr: true, radarr: false, jellyfin: false, sabnzbd: false } }, { folders: true }));
    const by = (t: string) => v.plan.changes.filter((c) => c.target === t);
    expect(by('radarr').length).toBeGreaterThan(0);
    expect(by('radarr').every((c) => c.blockedBy === "Writes are off for this right now (WRITE_HOSTS or WRITES_STAGE).")).toBe(true);
    expect(by('jellyfin').every((c) => c.blockedBy === "Writes are off for this right now (WRITE_HOSTS or WRITES_STAGE).")).toBe(true);
    expect(by('sonarr').some((c) => c.blockedBy === null)).toBe(true);
    expect(by('sonarr').some((c) => c.blockedBy === "Writes are off for this right now (WRITE_HOSTS or WRITES_STAGE).")).toBe(false);
  });

  it('is stable', () => {
    const a = planFolders(state({}, { folders: true }));
    expect(planFolders(state({}, { folders: true }))).toEqual(a);
  });

  it('cells describe folder, root and Jellyfin per section and drive', () => {
    const v = planFolders(state());
    const cell = (section: TargetSection, drive: string) => v.cells.find((c) => c.section === section && c.drive === drive);
    expect(v.cells).toHaveLength(18);
    expect(cell('movies', 'data')).toEqual({ section: 'movies', drive: 'data', folder: true, root: true, jellyfin: true });
    expect(cell('anime-shows', 'data3')).toEqual({ section: 'anime-shows', drive: 'data3', folder: false, root: false, jellyfin: false });
  });
});

describe('layout setting', () => {
  const who = { sub: 's', name: 'James', groups: [], expiresAt: 0 };
  it('defaults, refuses dropping a drive, saves and logs an added one', () => {
    const db = openDb(':memory:');
    expect(loadLayout(db)).toEqual(DEFAULT_LAYOUT);
    expect(() => saveLayout(db, { drives: ['data', 'data3'], defaultDrive: 'data3' }, who)).toThrow(BadRequestError);
    expect(() => saveLayout(db, { drives: ['data', 'data3'], defaultDrive: 'data3' }, who)).toThrow("Removing a drive isn't supported yet.");
    const next: Layout = { drives: ['data', 'data2', 'data3', 'data4'], defaultDrive: 'data3' };
    saveLayout(db, next, who);
    expect(loadLayout(db)).toEqual(next);
    const row = db.prepare('SELECT action, who_name FROM change_log').all();
    expect(row).toEqual([{ action: 'layout', who_name: 'James' }]);
  });
});

describe('Seerr default folders (phase 8b)', () => {
  const srv = (o: Record<string, unknown> = {}) => ({ id: 0, name: 'Sonarr', is4k: false, activeDirectory: '/data3/Media-Server/Shows/Shows', activeAnimeDirectory: '/data3/Media-Server/Anime', ...o });
  const today = () => ({ sonarr: [srv()], radarr: [{ id: 1, name: 'Radarr', is4k: false, activeDirectory: '/data3/Media-Server/Movies/Movies' }] });
  const seerrRows = (v: ReturnType<typeof planFolders>) => v.plan.changes.filter((c) => c.target === 'seerr');

  it("today's values: only Sonarr's anime folder moves to the Anime Shows root on the same drive; it comes last", () => {
    const v = planFolders(state({ seerr: today() }, { folders: true }));
    expect(seerrRows(v).map((c) => ({ id: c.id, detail: c.detail, blockedBy: c.blockedBy }))).toEqual([{
      id: 'seerr:folders:sonarr:0:activeAnimeDirectory',
      detail: { app: 'sonarr', serverId: 0, field: 'activeAnimeDirectory', from: '/data3/Media-Server/Anime', to: '/data3/Media-Server/Anime Shows' },
      blockedBy: null,
    }]);
    expect(v.plan.changes.at(-1)!.target).toBe('seerr');
    expect(seerrRows(v)[0]!.summary).toBe("Set Seerr's Sonarr anime folder to /data3/Media-Server/Anime Shows (was /data3/Media-Server/Anime)");
  });

  it('each folder follows its section root, on the drive Seerr uses now; none when already equal', () => {
    const odd = { sonarr: [srv({ activeDirectory: '/data2/Media-Server/TV', activeAnimeDirectory: null })], radarr: [{ id: 1, name: 'Radarr', is4k: false, activeDirectory: '/data/Media-Server/Films' }] };
    const v = planFolders(state({ seerr: odd }, { folders: true }));
    expect(seerrRows(v).map((c) => [c.detail.field, c.detail.to])).toEqual([
      ['activeDirectory', '/data/Media-Server/Movies/Movies'],
      ['activeAnimeDirectory', '/data2/Media-Server/Anime Shows'],
      ['activeDirectory', '/data2/Media-Server/Shows/Shows'],
    ]);
    const same = { sonarr: [srv({ activeAnimeDirectory: '/data3/Media-Server/Anime Shows' })], radarr: today().radarr };
    expect(seerrRows(planFolders(state({ seerr: same }, { folders: true })))).toEqual([]);
  });

  it('4K servers are skipped', () => {
    const v = planFolders(state({ seerr: { sonarr: [srv({ is4k: true })], radarr: [] } }, { folders: true }));
    expect(seerrRows(v)).toEqual([]);
  });

  it('blocked while its root is not set up yet, and with Seerr writes off', () => {
    const waits = planFolders(state({ seerr: today() }));
    expect(seerrRows(waits)[0]!.blockedBy).toBe('Waits for /data3/Media-Server/Anime Shows to be a root folder in Sonarr.');
    const off = planFolders(state({ seerr: today(), writesOn: { ...ALL_WRITES_ON, seerr: false } }, { folders: true }));
    expect(seerrRows(off)[0]!.blockedBy).toBe(WRITES_OFF);
  });

  it('Seerr unreachable: a note, no rows', () => {
    const v = planFolders(state({ seerr: 'unreachable' }, { folders: true }));
    expect(seerrRows(v)).toEqual([]);
    expect(v.plan.notes).toContain("Seerr couldn't be reached, so its default folders are skipped this time.");
  });
});

describe('layout: first save (setup wizard)', () => {
  it('only the wizard’s first save may drop drives from the built-in default; later saves may not', async () => {
    const { openDb } = await import('../src/server/db');
    const { saveLayout } = await import('../src/server/folders-plan');
    const db = openDb(':memory:');
    const who = { sub: 'u', name: 'U', groups: [], expiresAt: 0 };
    expect(() => saveLayout(db, { drives: ['data'], defaultDrive: 'data' }, who)).toThrow("Removing a drive isn't supported yet.");
    expect(saveLayout(db, { drives: ['data'], defaultDrive: 'data' }, who, { replaceDefault: true })).toEqual({ drives: ['data'], defaultDrive: 'data' });
    expect(() => saveLayout(db, { drives: ['data2'], defaultDrive: 'data2' }, who, { replaceDefault: true })).toThrow("Removing a drive isn't supported yet.");
  });
});
