import type { Classification, Drive, LibraryItem, TargetSection } from '@brigarr/contracts';
import { rootPath } from '@brigarr/contracts';
import type { RootFolder } from '@brigarr/clients';
import { describe, expect, it } from 'vitest';
import { BACKFILL_BATCH_SIZE, backfillPlan, planMoves, type MoveState } from '../src/server/move-plan';
import { ALL_WRITES_OFF, ALL_WRITES_ON } from '../src/server/writes';

const GB = 1e9;
const TB = 1e12;

function item(over: Partial<LibraryItem> & { key: string }): LibraryItem {
  const source = over.key.startsWith('sonarr') ? 'sonarr' : 'radarr';
  return {
    source, sourceId: 1, kind: source === 'radarr' ? 'movie' : 'show', title: over.key, sortTitle: over.key, year: null,
    tmdbId: null, tvdbId: null, path: `/data/Media-Server/Movies/Movies/${over.key}`, rootFolder: null, drive: 'data',
    section: 'movies', certification: null, genres: [], originalLanguage: null, sizeOnDisk: 0, hasFiles: true,
    posterUrl: null, keywords: [], seriesType: null, network: null, runtime: null, episodeCount: null, audioLanguages: null,
    ...over,
  };
}
const cls = (key: string, section: TargetSection | null): Classification => ({
  key, stableId: key, current: 'movies', suggested: section ?? 'movies', section, rating: 'unrated', tags: [],
  review: [], pinned: null, why: [],
});
const root = (path: string, id = 1): RootFolder => ({ id, path, freeSpace: null, accessible: true });
const allRoots = (app: 'radarr' | 'sonarr', drives: Drive[]): RootFolder[] =>
  drives.flatMap((d) =>
    (['movies', 'shows', 'anime-movies', 'anime-shows', 'kids-movies', 'kids-shows'] as TargetSection[]).map((s) => root(rootPath(d, s))),
  ).filter((r) => (app === 'radarr' ? /Movies/.test(r.path) : !/Movies/.test(r.path)));

function state(items: LibraryItem[], classes: Classification[], over: Partial<MoveState> = {}): MoveState {
  return {
    items: new Map(items.map((i) => [i.key, i])),
    classifications: new Map(classes.map((c) => [c.key, c])),
    roots: { radarr: allRoots('radarr', ['data', 'data2', 'data3']), sonarr: allRoots('sonarr', ['data', 'data2', 'data3']) },
    free: new Map<string, number | null>([['data', 2 * TB], ['data2', 3.1 * TB], ['data3', 1 * TB]]),
    managedJellyfin: false,
    jellyfinPaths: new Map(),
    writesOn: ALL_WRITES_ON,
    ...over,
  };
}

const akira = () =>
  item({ key: 'radarr:1', title: 'Akira', path: '/data/Media-Server/Anime/Akira (1988)', section: 'anime' });

describe('planMoves without a Jellyfin id', () => {
  const REASON = "Brigarr can't match this title in Jellyfin (no TMDB/TVDB id), so it won't move it.";
  const noId = () => item({ key: 'radarr:9', title: 'No Id', tmdbId: null, path: '/data/Media-Server/Anime/No Id (1990)', section: 'anime' });
  const show = () => item({ key: 'sonarr:8', title: 'No Tvdb', tvdbId: null, path: '/data/Media-Server/Anime/No Tvdb', section: 'anime' });

  it('blocks a movie without a TMDB id and a show without a TVDB id when a managed Jellyfin exists', () => {
    const s = state([noId(), show()], [cls('radarr:9', 'anime-movies'), cls('sonarr:8', 'anime-shows')], { managedJellyfin: true });
    const plan = planMoves({ keys: ['radarr:9', 'sonarr:8'], allowCrossDrive: false }, s);
    expect(plan.rows.map((r) => r.blocked)).toEqual([REASON, REASON]);
    expect(plan.movable).toBe(0);
  });

  it('lets them move when there is no managed Jellyfin to protect', () => {
    const s = state([noId()], [cls('radarr:9', 'anime-movies')], { managedJellyfin: false });
    expect(planMoves({ keys: ['radarr:9'], allowCrossDrive: false }, s).rows[0]!.blocked).toBeNull();
  });

  it('still says "Not in the library" first for a missing title', () => {
    const s = state([], [], { managedJellyfin: true });
    expect(planMoves({ keys: ['radarr:1'], allowCrossDrive: false }, s).rows[0]!.blocked).toBe('Not in the library any more.');
  });
});

const WRITES_OFF = "Writes are off for this right now (WRITE_HOSTS or WRITES_STAGE).";
const NOT_IN_JELLYFIN = "That folder isn't in a Jellyfin library yet. Set it up on Folders & drives first.";

describe('planMoves with writes off', () => {
  const tmdb = () => ({ ...akira(), tmdbId: 149 });

  it('blocks every movable row with the shared sentence; a more specific reason still wins', () => {
    const there = item({ key: 'radarr:2', path: '/data/Media-Server/Movies/Movies/Heat (1995)' });
    const s = state([akira(), there], [cls('radarr:1', 'anime-movies'), cls('radarr:2', 'movies')], { writesOn: ALL_WRITES_OFF });
    const plan = planMoves({ keys: ['radarr:1', 'radarr:2'], allowCrossDrive: false }, s);
    expect(plan.rows.map((r) => r.blocked)).toEqual([WRITES_OFF, 'Already there.']);
    expect(plan.movable).toBe(0);
  });

  it('a partial allow-list blocks only the app it leaves out', () => {
    const show = item({ key: 'sonarr:5', path: '/data/Media-Server/Anime/Show', section: 'anime' });
    const s = state([akira(), show], [cls('radarr:1', 'anime-movies'), cls('sonarr:5', 'anime-shows')], { writesOn: { sonarr: false, radarr: true, jellyfin: false, sabnzbd: false } });
    expect(planMoves({ keys: ['radarr:1', 'sonarr:5'], allowCrossDrive: false }, s).rows.map((r) => r.blocked)).toEqual([null, WRITES_OFF]);
  });

  it('with a managed Jellyfin, its host must be allowed too (watch history is written there)', () => {
    const paths = new Map([['Anime Movies', ['/data/Media-Server/Anime Movies']]]);
    const s = state([tmdb()], [cls('radarr:1', 'anime-movies')], { managedJellyfin: true, jellyfinPaths: paths, writesOn: { sonarr: true, radarr: true, jellyfin: false, sabnzbd: false } });
    expect(planMoves({ keys: ['radarr:1'], allowCrossDrive: false }, s).rows[0]!.blocked).toBe(WRITES_OFF);
  });

  it('backfill still counts the titles left, and its next batch says writes are off', () => {
    const s = state([akira()], [cls('radarr:1', 'anime-movies')], { writesOn: ALL_WRITES_OFF });
    const r = backfillPlan(s);
    expect(r.titlesLeft).toBe(1);
    expect(r.next!.movable).toBe(0);
    expect(r.next!.rows[0]!.blocked).toBe(WRITES_OFF);
  });
});

describe('planMoves with a managed Jellyfin', () => {
  const tmdb = () => ({ ...akira(), tmdbId: 149 });

  it("blocks a destination the section's Jellyfin library doesn't cover, after the root check", () => {
    const s = state([tmdb()], [cls('radarr:1', 'anime-movies')], { managedJellyfin: true, jellyfinPaths: new Map([['Anime Movies', ['/data2/Media-Server/Anime Movies']]]) });
    const row = planMoves({ keys: ['radarr:1'], allowCrossDrive: false }, s).rows[0]!;
    expect(row.blocked).toBe(NOT_IN_JELLYFIN);
    s.roots.radarr = s.roots.radarr.filter((r) => r.path !== '/data/Media-Server/Anime Movies');
    expect(planMoves({ keys: ['radarr:1'], allowCrossDrive: false }, s).rows[0]!.blocked)
      .toBe("That folder isn't set up in Radarr yet. Set it up on Folders & drives first.");
  });

  it('lets it move once the library has the folder (a trailing slash is fine), and backfill counts the wait', () => {
    const ok = state([tmdb()], [cls('radarr:1', 'anime-movies')], { managedJellyfin: true, jellyfinPaths: new Map([['Anime Movies', ['/data/Media-Server/Anime Movies/']]]) });
    expect(planMoves({ keys: ['radarr:1'], allowCrossDrive: false }, ok).rows[0]!.blocked).toBeNull();
    const waiting = state([tmdb()], [cls('radarr:1', 'anime-movies')], { managedJellyfin: true, jellyfinPaths: new Map() });
    expect(backfillPlan(waiting)).toMatchObject({ next: null, titlesLeft: 0, waitingForFolders: 1 });
  });

  it('no managed Jellyfin: the library check is skipped', () => {
    const s = state([tmdb()], [cls('radarr:1', 'anime-movies')], { managedJellyfin: false, jellyfinPaths: new Map() });
    expect(planMoves({ keys: ['radarr:1'], allowCrossDrive: false }, s).rows[0]!.blocked).toBeNull();
  });
});

describe('planMoves', () => {
  it('moves a movie to its classified section on the same drive', () => {
    const s = state([akira()], [cls('radarr:1', 'anime-movies')]);
    const plan = planMoves({ keys: ['radarr:1'], allowCrossDrive: false }, s);
    expect(plan.rows[0]!).toMatchObject({
      toRoot: '/data/Media-Server/Anime Movies', toPath: '/data/Media-Server/Anime Movies/Akira (1988)',
      crossDrive: false, blocked: null, warning: null,
    });
    expect(plan.movable).toBe(1);
    expect(plan.blocked).toBe(0);
  });

  it('blocks when the Radarr root is missing', () => {
    const s = state([akira()], [cls('radarr:1', 'anime-movies')]);
    s.roots.radarr = s.roots.radarr.filter((r) => r.path !== '/data/Media-Server/Anime Movies');
    const row = planMoves({ keys: ['radarr:1'], allowCrossDrive: false }, s).rows[0]!;
    expect(row.blocked).toBe("That folder isn't set up in Radarr yet. Set it up on Folders & drives first.");
    expect(row.toPath).toBeNull();
  });

  it('blocks a show into a Movies section and the reverse', () => {
    const show = item({ key: 'sonarr:5', path: '/data/Media-Server/Shows/Shows/X', section: 'shows' });
    const s = state([show, akira()], [cls('sonarr:5', 'shows'), cls('radarr:1', 'anime-movies')]);
    expect(planMoves({ keys: ['sonarr:5'], section: 'kids-movies', allowCrossDrive: false }, s).rows[0]!.blocked)
      .toBe("Shows can't go into a Movies section.");
    expect(planMoves({ keys: ['radarr:1'], section: 'kids-shows', allowCrossDrive: false }, s).rows[0]!.blocked)
      .toBe("Movies can't go into a Shows section.");
  });

  it('blocks missing keys, unclassified titles and titles already there', () => {
    const there = item({ key: 'radarr:2', path: '/data/Media-Server/Movies/Movies/Heat (1995)' });
    const odd = item({ key: 'radarr:3', section: 'other', path: '/data/Elsewhere/Odd' });
    const s = state([there, odd], [cls('radarr:2', 'movies'), cls('radarr:3', null)]);
    const rows = planMoves({ keys: ['radarr:9', 'radarr:3', 'radarr:2'], allowCrossDrive: false }, s).rows;
    expect(rows.map((r) => r.blocked)).toEqual([
      'Not in the library any more.', "Pick a section: this title isn't in one of the six yet.", 'Already there.',
    ]);
  });

  it('needs allowCrossDrive for another drive, then warns with size and free space', () => {
    const big = item({ key: 'radarr:1', path: '/data/Media-Server/Movies/Movies/Big (2020)', sizeOnDisk: 4.2 * GB });
    const s = state([big], [cls('radarr:1', 'movies')]);
    const no = planMoves({ keys: ['radarr:1'], drive: 'data2', allowCrossDrive: false }, s).rows[0]!;
    expect(no.blocked).toBe('This is a full copy to another drive. Tick “Allow copies to another drive” to include it.');
    expect(no.crossDrive).toBe(true);
    const yes = planMoves({ keys: ['radarr:1'], drive: 'data2', allowCrossDrive: true }, s);
    expect(yes.rows[0]!.blocked).toBeNull();
    expect(yes.rows[0]!.warning).toBe('Full copy to data2: 4.2 GB (data2 has 3.1 TB free).');
    expect(yes.totalBytes).toBe(4.2 * GB);
  });

  it('blocks a cross-drive copy when the target free space is unknown, but not a same-drive move', () => {
    const big = item({ key: 'radarr:1', path: '/data/Media-Server/Movies/Movies/Big (2020)', sizeOnDisk: GB });
    const s = state([big], [cls('radarr:1', 'movies')]);
    s.roots.radarr.push(root(rootPath('data4', 'movies'), 99));
    const row = planMoves({ keys: ['radarr:1'], drive: 'data4', allowCrossDrive: true }, s).rows[0]!;
    expect(row.blocked).toBe("Brigarr can't see how much space is free on data4, so it won't copy there.");
    s.free.set('data2', null);
    expect(planMoves({ keys: ['radarr:1'], drive: 'data2', allowCrossDrive: true }, s).rows[0]!.blocked)
      .toBe("Brigarr can't see how much space is free on data2, so it won't copy there.");
    s.items.set('radarr:1', { ...big, path: '/data/Media-Server/Anime/Big (2020)', section: 'anime' });
    expect(planMoves({ keys: ['radarr:1'], section: 'anime-movies', allowCrossDrive: false }, s).rows[0]!.blocked).toBeNull();
  });

  it("blocks with the Sonarr sentence when a Sonarr root is missing", () => {
    const show = item({ key: 'sonarr:5', path: '/data/Media-Server/Anime/Show', section: 'anime' });
    const s = state([show], [cls('sonarr:5', 'anime-shows')]);
    s.roots.sonarr = s.roots.sonarr.filter((r) => r.path !== '/data/Media-Server/Anime Shows');
    expect(planMoves({ keys: ['sonarr:5'], allowCrossDrive: false }, s).rows[0]!.blocked)
      .toBe("That folder isn't set up in Sonarr yet. Set it up on Folders & drives first.");
  });

  it('blocks every cross-drive row to a drive when the sum exceeds 90% of free space', () => {
    const a = item({ key: 'radarr:1', path: '/data/Media-Server/Movies/Movies/A', sizeOnDisk: 60 * GB });
    const b = item({ key: 'radarr:2', path: '/data/Media-Server/Movies/Movies/B', sizeOnDisk: 60 * GB });
    const s = state([a, b], [cls('radarr:1', 'movies'), cls('radarr:2', 'movies')]);
    s.free.set('data2', 100 * GB);
    const plan = planMoves({ keys: ['radarr:1', 'radarr:2'], drive: 'data2', allowCrossDrive: true }, s);
    expect(plan.rows.map((r) => r.blocked)).toEqual(['Not enough free space on data2.', 'Not enough free space on data2.']);
    expect(plan.movable).toBe(0);
    expect(plan.totalBytes).toBe(0);
  });

  it('warns when a manual move pins to a different section', () => {
    const s = state([akira()], [cls('radarr:1', 'anime-movies')]);
    const row = planMoves({ keys: ['radarr:1'], section: 'kids-movies', allowCrossDrive: false }, s).rows[0]!;
    expect(row.blocked).toBeNull();
    expect(row.warning).toBe('This also pins it to Kids Movies.');
  });

  it('gives the same fingerprint for the same state and a new one when a path changes', () => {
    const req = { keys: ['radarr:1'], allowCrossDrive: false };
    const a = planMoves(req, state([akira()], [cls('radarr:1', 'anime-movies')]));
    const b = planMoves(req, state([akira()], [cls('radarr:1', 'anime-movies')]));
    const c = planMoves(req, state([{ ...akira(), path: '/data/Media-Server/Anime/Akira' }], [cls('radarr:1', 'anime-movies')]));
    expect(a.fingerprint).toBe(b.fingerprint);
    expect(a.fingerprint).not.toBe(c.fingerprint);
  });
});

describe('backfillPlan', () => {
  function big() {
    const items: LibraryItem[] = [];
    const classes: Classification[] = [];
    const add = (n: number, drive: Drive, section: TargetSection) => {
      const key = `radarr:${items.length + 1}`;
      items.push(item({ key, sortTitle: `t${String(n).padStart(3, '0')}`, drive, section: 'anime', path: `/${drive}/Media-Server/Anime/${key}` }));
      classes.push(cls(key, section));
    };
    for (let n = 0; n < 30; n++) add(n, 'data3', n % 2 ? 'kids-movies' : 'anime-movies');
    for (let n = 0; n < 30; n++) add(n, 'data', n % 2 ? 'kids-movies' : 'anime-movies');
    // waiting for folders: data4 has no roots
    for (let n = 0; n < 4; n++) add(n, 'data4', 'anime-movies');
    for (let n = 0; n < 2; n++) {
      const key = `radarr:${items.length + 1}`;
      items.push(item({ key, section: 'anime', path: `/data/Media-Server/Anime/${key}` }));
      classes.push(cls(key, null));
    }
    return state(items, classes);
  }

  it('splits same-drive candidates into batches of 25, data first', () => {
    expect(BACKFILL_BATCH_SIZE).toBe(25);
    const s = big();
    const r = backfillPlan(s);
    expect(r.next!.rows).toHaveLength(25);
    expect(r.next!.rows.every((row) => row.fromPath.startsWith('/data/'))).toBe(true);
    expect(r.next!.rows.every((row) => !row.crossDrive && row.blocked === null)).toBe(true);
    expect(r).toMatchObject({ titlesLeft: 60, batchesLeft: 3, waitingForFolders: 4, needsReview: 2 });
  });

  it('returns no batch when nothing needs to move', () => {
    const r = backfillPlan(state([item({ key: 'radarr:1' })], [cls('radarr:1', 'movies')]));
    expect(r).toEqual({ next: null, titlesLeft: 0, batchesLeft: 0, waitingForFolders: 0, needsReview: 0 });
  });
});

describe('backfill keeps titles leaving Kids for last (live batch 2, 2026-11-27)', () => {
  it('puts a Kids title moving out after every other move, even one on a later drive', () => {
    const nine = item({ key: 'radarr:1', title: '9', sortTitle: '9', path: '/data/Media-Server/Kids/Movies/9 (2009)', section: 'kids-movies' });
    const later = item({ key: 'radarr:2', title: 'Zodiac', sortTitle: 'zodiac', path: '/data3/Media-Server/Anime/Zodiac (2007)', drive: 'data3', section: 'anime' });
    const s = state([nine, later], [cls('radarr:1', 'movies'), cls('radarr:2', 'movies')]);
    expect(backfillPlan(s).next!.rows.map((r) => r.title)).toEqual(['Zodiac']);
  });

  // Live batch 5, 2026-11-28: Barbie (leaving Kids) filled the last slot of a 25-title batch.
  it('never mixes a title leaving Kids into a batch with other titles', () => {
    const nine = item({ key: 'radarr:1', title: '9', sortTitle: '9', path: '/data/Media-Server/Kids/Movies/9 (2009)', section: 'kids-movies' });
    const zodiac = item({ key: 'radarr:2', title: 'Zodiac', sortTitle: 'zodiac', path: '/data/Media-Server/Anime/Zodiac (2007)', section: 'anime' });
    const r = backfillPlan(state([nine, zodiac], [cls('radarr:1', 'movies'), cls('radarr:2', 'movies')]));
    expect(r.next!.rows.map((row) => row.title)).toEqual(['Zodiac']);
    expect(r).toMatchObject({ titlesLeft: 2, batchesLeft: 2 });
    const after = backfillPlan(state([nine], [cls('radarr:1', 'movies')]));
    expect(after.next!.rows.map((row) => row.title)).toEqual(['9']);
    expect(after).toMatchObject({ titlesLeft: 1, batchesLeft: 1 });
  });
});
