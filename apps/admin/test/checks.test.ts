import type { Classification, LibraryItem } from '@brigarr/contracts';
import type { JfLibraryItem } from '@brigarr/clients';
import { describe, expect, it } from 'vitest';
import { CHECKS, fingerprintOf, runChecks } from '../src/server/checks';
import type { DiskFolder } from '../src/server/disk-scan';
import type { Snapshot } from '../src/server/snapshot';
import { makeItem } from './helpers';

const ANIME = '/data/Media-Server/Anime';
const MOVIES = '/data/Media-Server/Movies/Movies';
const SHOWS = '/data/Media-Server/Shows/Shows';
const ROOTS = [ANIME, MOVIES, SHOWS, '/data3/Media-Server/Movies/Movies'];

const movie = (id: number, title: string, path: string, o: Partial<LibraryItem> = {}) =>
  makeItem({ kind: 'movie', sourceId: id, title, path, tmdbId: 1000 + id, section: 'movies', ...o });
const show = (id: number, title: string, path: string, o: Partial<LibraryItem> = {}) =>
  makeItem({ kind: 'show', sourceId: id, title, path, tvdbId: 5000 + id, tmdbId: null, section: 'shows', ...o });
const folder = (path: string, files: string[], root = path.slice(0, path.lastIndexOf('/'))): DiskFolder =>
  ({ path, root, files: files.map((rel) => ({ rel, bytes: 1 })) });
const cls = (item: LibraryItem, section: Classification['section'], pinned: Classification['pinned'] = null): [string, Classification] =>
  [item.key, { key: item.key, stableId: item.key, current: item.section, suggested: section ?? 'movies', section, rating: 'unrated', tags: [], review: [], pinned, why: [] } as unknown as Classification];

function snap(o: Partial<Snapshot>): Snapshot {
  return {
    takenAt: '2026-11-25T04:00:00.000Z', items: [], disk: [], jellyfin: [], classifications: new Map(),
    quality: { sonarr: { differences: [] }, radarr: { differences: [] } }, roots: ROOTS, unreadable: [], failed: [], indexers: null, ...o,
  };
}
const kinds = (s: Snapshot) => runChecks(s).findings.map((f) => `${f.kind} ${f.subject}`);
const find = (s: Snapshot, kind: string) => runChecks(s).findings.filter((f) => f.kind === kind);

describe('folder-twice', () => {
  it('Sonarr Fruits Basket in Radarr Spirited Away folder: folder-twice, Sonarr listed first', () => {
    const p = `${ANIME}/Spirited Away (2001)`;
    const s = snap({
      items: [movie(1, 'Spirited Away', p), show(9, 'Fruits Basket', `${ANIME}/spirited away (2001)/`)],
      disk: [folder(p, ['Spirited Away (2001).mkv'])],
    });
    const [f, ...rest] = find(s, 'folder-twice');
    expect(rest).toEqual([]);
    expect(f!.subject).toBe(`folder:${p.toLowerCase()}`);
    expect(f!.fixes.map((x) => `${x.id} ${x.target?.app}:${x.target?.id}`)).toEqual(['unlink sonarr:9', 'unlink radarr:1']);
    expect(f!.deletable).toEqual([]);
    expect(f!.evidence.path).toBe(p);
    // Neither entry also shows up as its own wrong-type problem.
    expect(find(s, 'wrong-type')).toEqual([]);
  });
});

describe('wrong-type', () => {
  it('War of the Worlds episodes in Grave of the Fireflies folder: wrong-type with deletable episode files', () => {
    const p = `${ANIME}/Grave of the Fireflies (1988)`;
    const s = snap({
      items: [show(4, 'War of the Worlds (1988)', p), movie(2, 'Grave of the Fireflies', `${MOVIES}/Grave of the Fireflies (1988)`, { year: 1988 })],
      disk: [
        folder(p, ['Grave of the Fireflies (1988).mkv', 'Season 1/War of the Worlds - S01E01.mkv', 'Season 1/War of the Worlds - S01E02.mkv']),
        folder(`${MOVIES}/Grave of the Fireflies (1988)`, ['g.mkv']),
      ],
    });
    const [f] = find(s, 'wrong-type');
    expect(f!.subject).toBe('title:sonarr:4');
    expect(f!.deletable.map((d) => d.path)).toEqual([`${p}/Season 1/War of the Worlds - S01E01.mkv`, `${p}/Season 1/War of the Worlds - S01E02.mkv`]);
    expect(f!.deletable.every((d) => d.app === 'sonarr')).toBe(true);
    expect(f!.fixes.map((x) => x.id)).toEqual(['unlink']);
  });

  it('a series folder holding one film and no episodes', () => {
    const p = `${ANIME}/Akira (1988)`;
    const s = snap({ items: [show(7, 'Akira', p)], disk: [folder(p, ['Akira.1988.1080p.mkv'])] });
    const [f] = find(s, 'wrong-type');
    expect(f!.subject).toBe('title:sonarr:7');
    expect(f!.fixes.map((x) => x.id)).toEqual(['unlink', 'add-to-app']);
    expect(f!.deletable).toEqual([]);
  });

  it('a movie folder holding episode files', () => {
    const p = `${ANIME}/DAN DA DAN (2024)`;
    const s = snap({ items: [movie(5, 'DAN DA DAN: First Encounter', p)], disk: [folder(p, ['DAN DA DAN - S01E01.mkv', 'DAN DA DAN - S01E02.mkv'])] });
    expect(find(s, 'wrong-type').map((f) => f.subject)).toEqual(['title:radarr:5']);
  });

  it('a normal show and a normal movie are fine', () => {
    const s = snap({
      items: [show(1, 'Bluey', `${SHOWS}/Bluey`), movie(1, 'Lo', `${MOVIES}/Lo (2009)`)],
      disk: [folder(`${SHOWS}/Bluey`, ['Season 1/Bluey - S01E01.mkv']), folder(`${MOVIES}/Lo (2009)`, ['Lo.mkv', 'Lo.en.srt'])],
    });
    expect(kinds(s)).toEqual([]);
  });
});

describe('review fixes', () => {
  it('folder-twice fingerprint ignores metadata and subtitle churn', () => {
    const p = `${ANIME}/Spirited Away (2001)`;
    const base = (files: string[]) => snap({ items: [movie(1, 'Spirited Away', p), show(9, 'Fruits Basket', p)], disk: [folder(p, files)] });
    const fp = (s: Snapshot) => fingerprintOf(find(s, 'folder-twice')[0]!);
    expect(fp(base(['s.mkv']))).toBe(fp(base(['s.mkv', 'movie.nfo', 's.en.srt', 'poster.jpg'])));
    expect(fp(base(['s.mkv']))).not.toBe(fp(base(['s.mkv', 'other.mkv'])));
  });

  it('jellyfin-type lists the wrong-kind metadata files and needs the disk', () => {
    const p = `${ANIME}/Spirited Away (2001)`;
    const s = snap({ items: [movie(1, 'Spirited Away', p)], disk: [folder(p, ['s.mkv', 'tvshow.nfo'])], jellyfin: [{ id: 'j', type: 'Series', name: 'x', path: p, tmdbId: null, tvdbId: null }] });
    expect(find(s, 'jellyfin-type')[0]!.evidence.files).toEqual([`${p}/tvshow.nfo`]);
    expect(CHECKS.find((c) => c.kind === 'jellyfin-type')!.needs).toContain('disk');
  });

  it('a title with accents or an apostrophe matches its own folder', () => {
    const s = snap({
      items: [show(1, 'Shōgun', `${SHOWS}/Shogun (2024)`), show(2, "Marvel's Daredevil", `${SHOWS}/Marvels Daredevil`), movie(3, 'Shogun', `${MOVIES}/Shogun (1980)`), movie(4, 'Marvels Daredevil', `${MOVIES}/Marvels Daredevil (2000)`)],
      disk: [folder(`${SHOWS}/Shogun (2024)`, ['Season 1/Shogun - S01E01.mkv']), folder(`${SHOWS}/Marvels Daredevil`, ['Season 1/Daredevil - S01E01.mkv']), folder(`${MOVIES}/Shogun (1980)`, ['s.mkv']), folder(`${MOVIES}/Marvels Daredevil (2000)`, ['d.mkv'])],
    });
    expect(find(s, 'wrong-type')).toEqual([]);
  });

  it("Stephen King's It (1990) in It (1990) next to Radarr It (2017): no wrong-show delete", () => {
    const s = snap({
      items: [show(1, "Stephen King's It", `${SHOWS}/It (1990)`, { year: 1990 }), movie(2, 'It', `${MOVIES}/It (2017)`, { year: 2017 })],
      disk: [folder(`${SHOWS}/It (1990)`, ['Season 1/It - S01E01.mkv', 'Season 1/It - S01E02.mkv']), folder(`${MOVIES}/It (2017)`, ['it.mkv'])],
    });
    expect(runChecks(s).findings.flatMap((f) => f.deletable)).toEqual([]);
  });
});

describe('jellyfin-type', () => {
  const p = `${ANIME}/Spirited Away (2001)`;
  const jf = (o: Partial<JfLibraryItem>): JfLibraryItem => ({ id: 'j1', type: 'Movie', name: 'x', path: `${p}/s.mkv`, tmdbId: 1001, tvdbId: null, ...o });

  it('film folder with tvshow.nfo shown as a Series: metadata and jellyfin-type', () => {
    const s = snap({
      items: [movie(1, 'Spirited Away', p)],
      disk: [folder(p, ['Spirited Away.mkv', 'tvshow.nfo', 'season01-poster.jpg'])],
      jellyfin: [jf({ type: 'Series', path: p })],
    });
    expect(kinds(s).sort()).toEqual(['jellyfin-type title:radarr:1', 'metadata title:radarr:1']);
    expect(find(s, 'metadata')[0]!.evidence.files).toEqual([`${p}/season01-poster.jpg`, `${p}/tvshow.nfo`]);
    expect(find(s, 'jellyfin-type')[0]!.fixes.map((x) => x.id)).toEqual(['jellyfin-clean']);
  });

  it('right type but another TMDB id (the Mummy Returns case)', () => {
    const s = snap({ items: [movie(1, 'The Mummy', p)], disk: [folder(p, ['m.mkv'])], jellyfin: [jf({ tmdbId: 1734 })] });
    expect(find(s, 'jellyfin-type').map((f) => f.evidence.jellyfinId)).toEqual([1734]);
  });

  it('agreeing Jellyfin item is fine; skipped when Jellyfin failed', () => {
    expect(kinds(snap({ items: [movie(1, 'Spirited Away', p)], disk: [folder(p, ['s.mkv'])], jellyfin: [jf({})] }))).toEqual([]);
    const r = runChecks(snap({ items: [movie(1, 'Spirited Away', p)], disk: [folder(p, ['s.mkv'])], jellyfin: null, failed: [{ source: 'jellyfin', why: 'down' }] }));
    expect(r.skipped).toEqual([{ check: 'jellyfin-type', why: 'down' }]);
  });
});

describe('duplicate', () => {
  it('One Piece (1999) vs ONE PIECE (2023): not duplicate (different TVDB ids)', () => {
    const s = snap({
      items: [show(1, 'One Piece', `${ANIME}/One Piece`, { tvdbId: 81797 }), show(2, 'ONE PIECE', `${SHOWS}/ONE PIECE (2023)`, { tvdbId: 392276 })],
      disk: [folder(`${ANIME}/One Piece`, ['S01E01.mkv']), folder(`${SHOWS}/ONE PIECE (2023)`, ['S01E01.mkv'])],
    });
    expect(find(s, 'duplicate')).toEqual([]);
  });

  it('the same TMDB id on two Radarr entries', () => {
    const s = snap({
      items: [movie(1, 'Akira', `${MOVIES}/Akira (1988)`, { tmdbId: 149 }), movie(2, 'Akira', `${ANIME}/Akira (1988)`, { tmdbId: 149 })],
      disk: [folder(`${MOVIES}/Akira (1988)`, ['a.mkv']), folder(`${ANIME}/Akira (1988)`, ['b.mkv'])],
    });
    const [f] = find(s, 'duplicate');
    expect(f!.subject).toBe('id:tmdb:149');
    expect(f!.fixes.map((x) => `${x.id} ${x.target?.id}`)).toEqual(['unlink 1', 'unlink 2']);
  });

  it('Witch Hat Atelier S01E12 twice: duplicate with manual steps, nothing deletable', () => {
    const p = `${ANIME}/Witch Hat Atelier`;
    const s = snap({
      items: [show(3, 'Witch Hat Atelier', p)],
      disk: [folder(p, ['Season 1/Witch Hat Atelier - S01E11.mkv', 'Season 1/Witch Hat Atelier - S01E12 WEBDL.mkv', 'Season 1/Witch Hat Atelier - S01E12 WEBRip.mkv'])],
    });
    const [f] = find(s, 'duplicate');
    expect(f!.subject).toBe(`files:${p.toLowerCase()}`);
    expect(f!.deletable).toEqual([]);
    expect(f!.manualSteps.join('\n')).toContain('S01E12 WEBRip.mkv');
    expect(f!.evidence.groups).toEqual([['Season 1/Witch Hat Atelier - S01E12 WEBDL.mkv', 'Season 1/Witch Hat Atelier - S01E12 WEBRip.mkv']]);
  });
});

describe('wrong-section', () => {
  it('backfill 85 left: one wrong-section summary', () => {
    const items = Array.from({ length: 85 }, (_, i) => movie(i + 1, `M${i}`, `${MOVIES}/M${i}`, { section: 'movies' }));
    const s = snap({ items, disk: items.map((i) => folder(i.path, ['m.mkv'])), classifications: new Map(items.map((i) => cls(i, 'kids-movies'))) });
    const found = find(s, 'wrong-section');
    expect(found.map((f) => f.subject)).toEqual(['backfill']);
    expect(found[0]!.evidence).toEqual({ titlesLeft: 85 });
    expect(found[0]!.summary).toBe('85 titles waiting to be sorted — open Moves');
  });

  it('pinned title in another section: nothing', () => {
    const m = movie(1, 'Detective Pikachu', `${MOVIES}/Detective Pikachu (2019)`);
    const s = snap({ items: [m], disk: [folder(m.path, ['d.mkv'])], classifications: new Map([cls(m, 'movies', 'movies')]) });
    expect(find(s, 'wrong-section')).toEqual([]);
  });

  it('a title outside every known drive with a section gets its own problem', () => {
    const m = movie(1, 'Odd', '/media/old/Odd (2001)', { drive: null, section: 'other' });
    const s = snap({ items: [m], classifications: new Map([cls(m, 'movies')]) });
    const [f] = find(s, 'wrong-section');
    expect(f!.subject).toBe('title:radarr:1');
    expect(f!.manualSteps.length).toBeGreaterThan(0);
  });
});

describe('unowned-folder and missing-files', () => {
  it('unmanaged Akira folder: unowned-folder with manual steps, nothing deletable', () => {
    const s = snap({ disk: [folder(`${ANIME}/Akira (1988)`, ['Akira.ITA.mkv']), folder(`${ANIME}/Empty`, ['notes.txt'])] });
    const [f, ...rest] = find(s, 'unowned-folder');
    expect(rest).toEqual([]);
    expect(f!.subject).toBe(`folder:${ANIME.toLowerCase()}/akira (1988)`);
    expect(f!.fixes.map((x) => x.id)).toEqual(['link-folder']);
    expect(f!.deletable).toEqual([]);
    expect(f!.manualSteps.length).toBeGreaterThan(0);
  });

  it('wanted movie with no files and no folder: nothing', () => {
    expect(kinds(snap({ items: [movie(1, 'Upcoming', `${MOVIES}/Upcoming (2027)`, { hasFiles: false })] }))).toEqual([]);
  });

  it('hasFile entry with no folder: missing-files, repoint-found when the name is on data3', () => {
    const s = snap({
      items: [movie(1, 'Lo', `${MOVIES}/Lo (2009)`)],
      disk: [folder('/data3/Media-Server/Movies/Movies/Lo (2009)', ['lo.mkv'])],
    });
    const found = find(s, 'missing-files');
    expect(found.map((f) => f.subject)).toEqual(['title:radarr:1']);
    expect(found[0]!.fixes.map((x) => x.id)).toEqual(['repoint-found', 'rescan']);
    expect(found[0]!.evidence.found).toBe('/data3/Media-Server/Movies/Movies/Lo (2009)');
    expect(find(s, 'unowned-folder')).toHaveLength(1);
  });

  it('an entry whose folder could not be read is not missing', () => {
    expect(kinds(snap({ items: [movie(1, 'Lo', `${MOVIES}/Lo (2009)`)], unreadable: [`${MOVIES}/Lo (2009)`] }))).toEqual([]);
  });

  it('an entry whose folder is outside the scanned roots is not missing', () => {
    expect(kinds(snap({ items: [movie(1, 'Lo', '/elsewhere/Lo (2009)', { drive: null })] }))).toEqual([]);
  });

  it('skipped when the disk scan failed', () => {
    const r = runChecks(snap({ items: [movie(1, 'Lo', `${MOVIES}/Lo (2009)`)], failed: [{ source: 'disk', why: 'cannot read /data' }] }));
    expect(r.findings).toEqual([]);
    expect(r.skipped.map((x) => x.check).sort()).toEqual(['duplicate', 'folder-twice', 'jellyfin-type', 'metadata', 'missing-files', 'unowned-folder', 'wrong-type'].sort().filter((k) => CHECKS.find((c) => c.kind === k)!.needs.includes('disk')));
  });
});

describe('metadata and quality', () => {
  it('movie.nfo in a show folder', () => {
    const p = `${SHOWS}/Bluey`;
    const s = snap({ items: [show(1, 'Bluey', p)], disk: [folder(p, ['movie.nfo', 'Season 1/Bluey - S01E01.mkv', 'tvshow.nfo'])] });
    expect(find(s, 'metadata').map((f) => f.evidence.files)).toEqual([[`${p}/movie.nfo`]]);
  });

  it('quality differences: quality-drift per app', () => {
    const s = snap({ quality: { sonarr: { differences: [] }, radarr: { differences: ['Brigarr English score is 50, not 100'] } } });
    const [f] = find(s, 'quality-drift');
    expect(f!.subject).toBe('quality:radarr');
    expect(f!.fixes.map((x) => x.id)).toEqual(['apply-quality']);
  });
});

describe('fingerprintOf', () => {
  it('fingerprint ignores order and unrelated fields', () => {
    const p = `${ANIME}/Witch Hat Atelier`;
    const files = ['Season 1/W - S01E12 a.mkv', 'Season 1/W - S01E12 b.mkv', 'Season 1/W - S01E11.mkv'];
    const base = (fs: string[], jfId = 'j1') => snap({
      items: [show(3, 'Witch Hat Atelier', p)], disk: [folder(p, fs)],
      jellyfin: [{ id: jfId, type: 'Series', name: 'W', path: p, tmdbId: null, tvdbId: 5003 }],
    });
    const fp = (s: Snapshot) => fingerprintOf(find(s, 'duplicate')[0]!);
    expect(fp(base(files))).toBe(fp(base([...files].reverse(), 'other-jellyfin-id')));
    expect(fp(base(files))).not.toBe(fp(base([...files, 'Season 1/W - S01E12 c.mkv'])));
  });
});
