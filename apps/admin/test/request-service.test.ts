import type { GuestRole, LibraryItem, NewRequest, TargetSection } from '@brigarr/contracts';
import type { LookupResult } from '@brigarr/clients';
import { describe, expect, it } from 'vitest';
import { createLock } from '../src/server/apply-service';
import { openDb } from '../src/server/db';
import { createRequestService, type ImportedRequest } from '../src/server/request-service';
import { ALL_WRITES_OFF, ALL_WRITES_ON, type WritesOn } from '../src/server/writes';
import { james, makeItem } from './helpers';

const uuid = (n: number) => `7379aba1-3001-4093-b308-${String(n).padStart(12, '0')}`;
const RATINGS: Record<string, string | null> = { 'movie:1': 'R', 'movie:2': 'PG', 'movie:671': 'PG-13', 'show:82728': 'TV-Y' };
const ROLES: Record<string, GuestRole | 'disabled'> = { 'u-james': 'owner', 'u-johnny': 'admin', 'u-emily': 'member', 'u-ben': 'member', 'u-kids': 'kid' };
const TVDB: Record<number, number> = { 82728: 353546, 1399: 121361 };

function world(o: { writes?: WritesOn; section?: TargetSection | null; items?: LibraryItem[] } = {}) {
  const calls: string[] = [];
  const state = { existing: new Map<number, number>(), items: o.items ?? [], seasons: new Map<number, { season: number; monitored: boolean; aired: number; onDisk: number }[]>(), section: o.section === undefined ? 'movies' as TargetSection | null : o.section };
  const lookup = (app: 'sonarr' | 'radarr') => async (term: string): Promise<LookupResult[]> => {
    calls.push(`${app}.lookup ${term}`);
    const id = Number(term.split(':')[1]);
    return app === 'radarr'
      ? [{ title: `Movie ${id}`, year: 2001, tmdbId: id, tvdbId: null, raw: { title: `Movie ${id}`, tmdbId: id } }]
      : [{ title: `Show ${id}`, year: 2018, tmdbId: null, tvdbId: id, raw: { title: `Show ${id}`, tvdbId: id, seasons: [{ seasonNumber: 1 }, { seasonNumber: 2 }], ...(state.existing.has(id) ? { id: state.existing.get(id) } : {}) } }];
  };
  const arr = (app: 'sonarr' | 'radarr') => ({
    lookup: lookup(app),
    backup: async () => { calls.push(`${app}.backup`); return { name: `${app}.zip` }; },
    qualityProfiles: async () => [{ id: 4, name: 'Brigarr 1080p', upgradeAllowed: true, cutoff: 1, items: [], minFormatScore: 0, cutoffFormatScore: 0, formatItems: [] }],
    rootFolders: async () => [{ id: 1, path: '/data3/Media-Server/Movies/Movies', freeSpace: 1, accessible: true }, { id: 2, path: '/data3/Media-Server/Kids/Shows', freeSpace: 1, accessible: true }, { id: 3, path: '/data3/Media-Server/Shows/Shows', freeSpace: 1, accessible: true }],
    addRequested: async (r: LookupResult, x: { rootFolderPath: string; seasons?: unknown }) => { calls.push(`${app}.addRequested ${r.title} ${x.rootFolderPath} ${JSON.stringify(x.seasons ?? null)}`); return 77; },
    monitorSeasons: async (id: number, s: unknown) => { calls.push(`${app}.monitorSeasons ${id} ${JSON.stringify(s)}`); },
    searchTitle: async (id: number, s?: number[]) => { calls.push(`${app}.searchTitle ${id} ${JSON.stringify(s ?? null)}`); },
    seasonsOf: async (id: number) => state.seasons.get(id) ?? [],
  });
  const db = openDb(':memory:');
  const svc = createRequestService({
    db,
    people: { roleOf: async (id: string) => ROLES[id] ?? 'disabled' },
    tmdb: { rating: async (kind, id) => RATINGS[`${kind}:${id}`] ?? null, tvdbFor: async (id) => TVDB[id] ?? null },
    arr: { sonarr: arr('sonarr'), radarr: arr('radarr') },
    library: { allItems: () => ({ items: state.items }) },
    classifyNew: async () => state.section,
    defaultRoot: (s) => `/data3/Media-Server/${s === 'movies' ? 'Movies/Movies' : s === 'kids-shows' ? 'Kids/Shows' : 'Shows/Shows'}`,
    lock: createLock(),
    writesOn: () => o.writes ?? ALL_WRITES_ON,
    now: () => new Date('2026-11-26T12:00:00Z'),
  });
  return { svc, calls, state, db };
}

const req = (n: number, who: string, o: Partial<NewRequest> = {}): NewRequest => ({ guestRequestId: uuid(n), requester: { jellyfinId: who, name: who.slice(2) }, kind: 'movie', tmdbId: 2, ...o });
const byGuest = (id: string) => ({ jellyfinId: id });

describe('creating requests', () => {
  it('a member request waits for approval', async () => {
    const { svc, calls } = world();
    const a = await svc.create(req(1, 'u-emily'));
    expect(a).toMatchObject({ state: 'requested' });
    expect(calls.filter((c) => c.includes('addRequested'))).toEqual([]);
    expect(svc.list('waiting').map((r) => r.title)).toEqual(['Movie 2']);
  });

  it('creating is idempotent on the guest request id', async () => {
    const { svc } = world();
    const a = await svc.create(req(1, 'u-emily'));
    const b = await svc.create(req(1, 'u-emily'));
    expect(b).toEqual(a);
    expect(svc.list('waiting')).toHaveLength(1);
  });

  it('auto-approve person is approved and added at once', async () => {
    const { svc, calls } = world();
    svc.saveSettings({ jellyfinId: 'u-emily', name: 'emily', autoApprove: true, movieLimit: null, seasonLimit: null }, james);
    expect(await svc.create(req(1, 'u-emily'))).toMatchObject({ state: 'searching' });
    expect(calls).toContain('radarr.addRequested Movie 2 /data3/Media-Server/Movies/Movies null');
  });

  it('admin re-derives the kid and refuses an R request', async () => {
    const { svc } = world();
    expect(await svc.create(req(1, 'u-kids', { tmdbId: 1, requester: { jellyfinId: 'u-kids', name: 'kids', limited: false } }))).toEqual({ refused: "That title isn't allowed for this account." });
  });

  it('kid may request PG but not a visible PG-13; a kids profile counts as limited', async () => {
    const { svc } = world();
    expect(await svc.create(req(1, 'u-kids', { tmdbId: 2 }))).toMatchObject({ state: 'requested' });
    expect(await svc.create(req(2, 'u-kids', { tmdbId: 671 }))).toEqual({ refused: "That title isn't allowed for this account." });
    expect(await svc.create(req(3, 'u-emily', { tmdbId: 1, requester: { jellyfinId: 'u-emily', name: 'emily', limited: true } }))).toEqual({ refused: "That title isn't allowed for this account." });
  });

  it('a disabled or unknown account is refused', async () => {
    const { svc } = world();
    expect(await svc.create(req(1, 'u-nobody'))).toEqual({ refused: "This account can't make requests." });
  });

  it('already in the library is refused, missing seasons are allowed', async () => {
    const lo = makeItem({ kind: 'movie', sourceId: 5, tmdbId: 2, hasFiles: true });
    const bluey = makeItem({ kind: 'show', sourceId: 8, tvdbId: 353546, tmdbId: null, hasFiles: true });
    const { svc, state } = world({ items: [lo, bluey] });
    state.seasons.set(8, [{ season: 1, monitored: true, aired: 10, onDisk: 10 }, { season: 2, monitored: false, aired: 10, onDisk: 0 }]);
    expect(await svc.create(req(1, 'u-emily'))).toEqual({ refused: 'That is already in the library.' });
    expect(await svc.create(req(2, 'u-emily', { kind: 'show', tmdbId: 82728, seasons: [1] }))).toEqual({ refused: 'That is already in the library.' });
    expect(await svc.create(req(3, 'u-emily', { kind: 'show', tmdbId: 82728, seasons: [1, 2] }))).toMatchObject({ state: 'requested' });
    expect(svc.list('waiting')[0]!.seasons).toEqual([2]);
  });

  it('second requester follows or widens', async () => {
    const { svc } = world({ section: 'shows' });
    const first = await svc.create(req(1, 'u-emily', { kind: 'show', tmdbId: 1399, seasons: [1] }));
    const second = await svc.create(req(2, 'u-ben', { kind: 'show', tmdbId: 1399, seasons: [2] }));
    expect(second).toEqual(first);
    const row = svc.list('waiting')[0]!;
    expect(row.seasons).toEqual([1, 2]);
    expect(row.followers).toEqual(['ben']);
    await svc.decide((first as { adminId: number }).adminId, { approve: true }, james);
    const third = await svc.create(req(3, 'u-johnny', { kind: 'show', tmdbId: 1399, seasons: [3] }));
    expect((third as { adminId: number }).adminId).not.toBe((first as { adminId: number }).adminId);
  });

  it('limit reached is refused with the reason', async () => {
    const { svc } = world();
    svc.saveSettings({ jellyfinId: 'u-emily', name: 'emily', autoApprove: false, movieLimit: { count: 1, days: 7 }, seasonLimit: null }, james);
    await svc.create(req(1, 'u-emily', { tmdbId: 2 }));
    expect(await svc.create(req(2, 'u-emily', { tmdbId: 3 }))).toEqual({ refused: "You've reached your request limit for now." });
  });
});

describe('deciding', () => {
  it('approve adds with search into the classified section', async () => {
    const { svc, calls } = world({ section: 'kids-shows' });
    const a = await svc.create(req(1, 'u-emily', { kind: 'show', tmdbId: 82728, seasons: 'all' })) as { adminId: number };
    const r = await svc.decide(a.adminId, { approve: true }, james);
    expect(r.state).toBe('searching');
    expect(calls).toEqual(expect.arrayContaining(['sonarr.lookup tvdb:353546', 'sonarr.backup', 'sonarr.addRequested Show 353546 /data3/Media-Server/Kids/Shows "all"']));
    expect(calls.indexOf('sonarr.backup')).toBeLessThan(calls.findIndex((c) => c.startsWith('sonarr.addRequested')));
  });

  it('approve adopts an existing entry (monitor + search, no add)', async () => {
    const got = makeItem({ kind: 'show', sourceId: 12, tvdbId: 121361, tmdbId: null, hasFiles: true });
    const { svc, calls, state } = world({ items: [got] });
    state.seasons.set(12, [{ season: 1, monitored: true, aired: 10, onDisk: 10 }, { season: 2, monitored: false, aired: 10, onDisk: 0 }]);
    const a = await svc.create(req(1, 'u-emily', { kind: 'show', tmdbId: 1399, seasons: [2] })) as { adminId: number };
    await svc.decide(a.adminId, { approve: true }, james);
    expect(calls).toContain('sonarr.monitorSeasons 12 [2]');
    expect(calls).toContain('sonarr.searchTitle 12 [2]');
    expect(calls.some((c) => c.includes('addRequested'))).toBe(false);
  });

  it('unsure classification waits in review and continues with the chosen section', async () => {
    const { svc, calls } = world({ section: null });
    const a = await svc.create(req(1, 'u-emily')) as { adminId: number };
    expect((await svc.decide(a.adminId, { approve: true }, james)).state).toBe('review');
    expect(calls.some((c) => c.includes('addRequested'))).toBe(false);
    await expect(svc.decide(a.adminId, { approve: true, section: 'kids-shows' }, james)).rejects.toThrow("doesn't fit");
    expect((await svc.decide(a.adminId, { approve: true, section: 'movies' }, james)).state).toBe('searching');
  });

  it('decline needs a reason', async () => {
    const { svc } = world();
    const a = await svc.create(req(1, 'u-emily')) as { adminId: number };
    await expect(svc.decide(a.adminId, { approve: false }, james)).rejects.toThrow('reason');
    const r = await svc.decide(a.adminId, { approve: false, reason: 'Not on Usenet yet' }, james);
    expect(r).toMatchObject({ state: 'declined', reason: 'Not on Usenet yet' });
  });

  it('only owner/admin may decide (re-derived)', async () => {
    const { svc } = world();
    const a = await svc.create(req(1, 'u-emily')) as { adminId: number };
    await expect(svc.decide(a.adminId, { approve: true }, byGuest('u-emily'))).rejects.toThrow('Only');
    expect((await svc.decide(a.adminId, { approve: false, reason: 'no' }, byGuest('u-johnny'))).state).toBe('declined');
  });

  it('writes off refuses approve', async () => {
    const { svc, calls } = world({ writes: ALL_WRITES_OFF });
    const a = await svc.create(req(1, 'u-emily')) as { adminId: number };
    await expect(svc.decide(a.adminId, { approve: true }, james)).rejects.toThrow('Writes are off');
    expect(calls.filter((c) => !c.includes('lookup'))).toEqual([]);
  });
});

describe('review fixes', () => {
  it('a decline while an approve is running loses: the decline is refused, not overwritten', async () => {
    const { svc, calls } = world();
    const a = await svc.create(req(1, 'u-emily')) as { adminId: number };
    const approving = svc.decide(a.adminId, { approve: true }, james);
    await expect(svc.decide(a.adminId, { approve: false, reason: 'no' }, james)).rejects.toThrow('Another change is still running.');
    expect((await approving).state).toBe('searching');
    expect(calls.some((c) => c.includes('addRequested'))).toBe(true);
  });

  it('approve re-reads the request, so seasons widened meanwhile are added too', async () => {
    const { svc, calls } = world({ section: 'shows' });
    const a = await svc.create(req(1, 'u-emily', { kind: 'show', tmdbId: 1399, seasons: [1] })) as { adminId: number };
    const approving = svc.decide(a.adminId, { approve: true }, james);
    await svc.create(req(2, 'u-ben', { kind: 'show', tmdbId: 1399, seasons: [2] }));
    await approving;
    expect(calls.find((c) => c.includes('addRequested'))).toContain('[1,2]');
  });

  it('a title the app already has (lookup says so) is adopted even if the library cache does not know it yet', async () => {
    const { svc, calls, state } = world({ section: 'shows' });
    const a = await svc.create(req(1, 'u-emily', { kind: 'show', tmdbId: 82728, seasons: [2] })) as { adminId: number };
    // Sonarr's lookup answers with the series id when it already has the show (added since the library cache's last refresh).
    state.existing.set(353546, 31);
    await svc.decide(a.adminId, { approve: true }, james);
    expect(calls).toContain('sonarr.monitorSeasons 31 [2]');
    expect(calls.some((c) => c.includes('addRequested'))).toBe(false);
  });
});

describe('changes feed', () => {
  it('changes since cursor returns each change once, with followers and the requester', async () => {
    const { svc } = world();
    const a = await svc.create(req(1, 'u-emily')) as { adminId: number };
    await svc.create(req(2, 'u-ben'));
    const first = svc.changes(0);
    expect(first.changes).toHaveLength(1);
    expect(first.changes[0]).toMatchObject({ adminId: a.adminId, state: 'requested', requester: { jellyfinId: 'u-emily' }, followers: [{ jellyfinId: 'u-ben', guestRequestId: uuid(2) }], title: 'Movie 2', kind: 'movie', tmdbId: 2 });
    expect(svc.changes(first.cursor).changes).toEqual([]);
    await svc.decide(a.adminId, { approve: false, reason: 'no' }, james);
    const next = svc.changes(first.cursor);
    expect(next.changes.map((c) => c.state)).toEqual(['declined']);
    expect(next.changes[0]!.reason).toBe('no');
  });
});

describe('importing Seerr history', () => {
  const imp = (seerrId: number, who: string, o: Partial<ImportedRequest> = {}): ImportedRequest => ({
    seerrId, kind: 'movie', tmdbId: 10, tvdbId: null, title: 'Old Movie', year: 1999, seasons: null, state: 'ready', appId: 5,
    createdAt: '2026-10-0' + String(seerrId) + 'T10:00:00.000Z', requester: { jellyfinId: who, name: who.slice(2) }, ...o,
  });
  const seq = (db: ReturnType<typeof openDb>) => (db.prepare('SELECT n FROM request_seq WHERE id = 1').get() as { n: number }).n;

  it('importRows creates one request per title and followers for the rest', () => {
    const { svc, db } = world();
    const res = svc.importRows([imp(2, 'u-ben'), imp(1, 'u-emily')]);
    expect(res).toEqual({ created: 1, followed: 1, already: 0 });
    const rows = db.prepare('SELECT * FROM requests').all() as { requester_id: string; imported: number; created_at: string; state: string; app_id: number }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ requester_id: 'u-emily', imported: 1, created_at: '2026-10-01T10:00:00.000Z', state: 'ready', app_id: 5 });
    const f = db.prepare('SELECT * FROM request_followers').all() as { jellyfin_id: string; guest_request_id: string }[];
    expect(f.map((x) => x.jellyfin_id)).toEqual(['u-ben']);
    expect(f[0]!.guest_request_id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('importRows twice changes nothing', () => {
    const { svc, db } = world();
    const rows = [imp(1, 'u-emily'), imp(2, 'u-ben')];
    svc.importRows(rows);
    const n = seq(db);
    expect(svc.importRows(rows)).toEqual({ created: 0, followed: 0, already: 2 });
    expect(seq(db)).toBe(n);
    expect(db.prepare('SELECT COUNT(*) AS n FROM request_followers').get()).toEqual({ n: 1 });
  });

  it('importRows merges show seasons', () => {
    const { svc, db } = world();
    svc.importRows([imp(1, 'u-emily', { kind: 'show', tmdbId: 1399, tvdbId: 121361, seasons: [1] }), imp(2, 'u-ben', { kind: 'show', tmdbId: 1399, tvdbId: 121361, seasons: [2] })]);
    expect(db.prepare('SELECT seasons_json FROM requests').get()).toEqual({ seasons_json: '[1,2]' });
  });

  it('changes() carries createdAt, imported and follower names', async () => {
    const { svc } = world();
    svc.importRows([imp(1, 'u-emily'), imp(2, 'u-ben')]);
    await svc.create(req(9, 'u-emily', { tmdbId: 2 }));
    const c = svc.changes(0).changes;
    expect(c[0]).toMatchObject({ imported: true, createdAt: '2026-10-01T10:00:00.000Z', followers: [{ jellyfinId: 'u-ben', name: 'ben' }] });
    expect(c[0]!.followers[0]!.guestRequestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(c[c.length - 1]).toMatchObject({ imported: false, createdAt: '2026-11-26T12:00:00.000Z' });
  });
});

describe('importing Seerr history: review fixes', () => {
  const imp = (seerrId: number, who: string, o: Partial<ImportedRequest> = {}): ImportedRequest => ({
    seerrId, kind: 'movie', tmdbId: 10, tvdbId: null, title: 'Old Movie', year: 1999, seasons: null, state: 'ready', appId: 5,
    createdAt: '2026-10-0' + String(seerrId) + 'T10:00:00.000Z', requester: { jellyfinId: who, name: who.slice(2) }, ...o,
  });

  it('a later request with a different outcome is its own row, not a follower', () => {
    const { svc, db } = world();
    svc.importRows([imp(1, 'u-emily', { state: 'declined' }), imp(2, 'u-ben', { state: 'ready' })]);
    const rows = db.prepare('SELECT requester_id, state FROM requests ORDER BY id').all();
    expect(rows).toEqual([{ requester_id: 'u-emily', state: 'declined' }, { requester_id: 'u-ben', state: 'ready' }]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM request_followers').get()).toEqual({ n: 0 });
  });

  it('open requests group together even when their states differ', () => {
    const { svc, db } = world();
    expect(svc.importRows([imp(1, 'u-emily', { state: 'searching' }), imp(2, 'u-ben', { state: 'downloading' })])).toEqual({ created: 1, followed: 1, already: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM requests').get()).toEqual({ n: 1 });
  });

  it('never attaches Seerr people to requests made live in Brigarr', async () => {
    const { svc, db } = world();
    await svc.create(req(9, 'u-emily', { tmdbId: 2 }));
    svc.importRows([imp(1, 'u-ben', { tmdbId: 2, state: 'requested' })]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM requests').get()).toEqual({ n: 2 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM request_followers').get()).toEqual({ n: 0 });
  });

  it('imported rows count as searched now, so the tracker does not search them straight away', () => {
    const { svc, db } = world();
    svc.importRows([imp(1, 'u-emily', { state: 'searching' })]);
    expect(db.prepare('SELECT searched_at FROM requests').get()).toEqual({ searched_at: '2026-11-26T12:00:00.000Z' });
  });
});

describe('importing Seerr history: Discord', () => {
  const imp = (seerrId: number, who: string, o: Partial<ImportedRequest> = {}): ImportedRequest => ({
    seerrId, kind: 'movie', tmdbId: 10 + seerrId, tvdbId: null, title: 'Old', year: 1999, seasons: null, state: 'ready', appId: 5,
    createdAt: '2026-10-0' + String(seerrId) + 'T10:00:00.000Z', requester: { jellyfinId: who, name: who.slice(2) }, ...o,
  });
  it('finished and declined imports count as already announced; waiting and in-progress ones do not', () => {
    const { svc, db } = world();
    svc.importRows([imp(1, 'u-emily'), imp(2, 'u-ben', { state: 'declined' }), imp(3, 'u-ben', { state: 'requested' }), imp(4, 'u-ben', { state: 'searching' })]);
    const posted = db.prepare('SELECT r.state, p.alert FROM discord_posted p JOIN requests r ON r.id = p.request_id ORDER BY r.id').all();
    expect(posted).toEqual([{ state: 'ready', alert: 'ready' }, { state: 'declined', alert: 'declined' }]);
  });
});
