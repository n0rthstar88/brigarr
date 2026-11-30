import type { ChangesAnswer, NewRequest, NewRequestAnswer, RequestChange, Viewer } from '@brigarr/contracts';
import { describe, expect, it } from 'vitest';
import { openGuestDb } from '../src/server/db';
import { createGuestRequests } from '../src/server/requests';

const emily: Viewer = { guestId: 1, jellyfinId: 'u-emily', name: 'Emily', role: 'member', kidsProfile: false };
const ben: Viewer = { guestId: 2, jellyfinId: 'u-ben', name: 'Ben', role: 'member', kidsProfile: false };
const kid: Viewer = { guestId: 3, jellyfinId: 'u-kids', name: 'Kids', role: 'kid', kidsProfile: false };
const james: Viewer = { guestId: 4, jellyfinId: 'u-james', name: 'James', role: 'owner', kidsProfile: false };

function world() {
  const sent: NewRequest[] = [];
  const decided: unknown[] = [];
  const admin = {
    down: false,
    answer: null as NewRequestAnswer | null,
    feed: [] as RequestChange[],
    create: async (b: NewRequest): Promise<NewRequestAnswer> => { if (admin.down) throw new Error('down'); sent.push(b); return admin.answer ?? { adminId: 100 + sent.length, state: 'requested' }; },
    decide: async (id: number, b: unknown) => { if (admin.down) throw new Error('down'); decided.push([id, b]); },
    changes: async (since: number): Promise<ChangesAnswer> => { if (admin.down) throw new Error('down'); const c = admin.feed.filter((_, i) => i >= since); return { changes: c, cursor: admin.feed.length }; },
  };
  const titles: Record<string, { title: string; poster: string | null; available: boolean; rating: string | null; visible: boolean }> = {
    'movie:2': { title: 'Toy Story', poster: '/img/p', available: false, rating: 'G', visible: true },
    'movie:1': { title: 'John Wick', poster: null, available: false, rating: 'R', visible: true },
    'movie:671': { title: 'Harry Potter', poster: null, available: false, rating: 'PG-13', visible: true },
    'movie:9': { title: 'Lo', poster: null, available: true, rating: 'R', visible: true },
    'show:5': { title: 'Bluey', poster: null, available: false, rating: 'TV-Y', visible: true },
  };
  const catalog = {
    requestInfo: async (v: Viewer, kind: 'movie' | 'show', id: number) => {
      const t = titles[`${kind}:${id}`];
      if (!t || (v.role === 'kid' && t.rating !== 'G' && t.rating !== 'TV-Y' && t.rating !== 'PG')) return null;
      return { title: t.title, poster: t.poster, available: t.available, rating: t.rating };
    },
    watchUrl: async () => null,
    forgetVisible: () => { counts.forgot++; },
  };
  const counts = { forgot: 0 };
  let n = 0;
  const db = openGuestDb(':memory:');
  const reqs = createGuestRequests({ db, admin, catalog, uuid: () => `7379aba1-3001-4093-b308-${String(++n).padStart(12, '0')}`, now: () => new Date('2026-11-26T12:00:00Z') });
  return { reqs, admin, sent, decided, db, titles, get forgot() { return counts.forgot; } };
}
const change = (o: Partial<RequestChange>): RequestChange => ({
  adminId: 101, guestRequestId: '7379aba1-3001-4093-b308-000000000001', kind: 'movie', tmdbId: 2, title: 'Toy Story', seasons: null,
  requester: { jellyfinId: 'u-emily', name: 'Emily' }, state: 'requested', progress: null, etaSec: null, reason: null, followers: [], createdAt: '2026-11-26T12:00:00.000Z', imported: false, ...o,
});

describe('guest requests', () => {
  it('request is stored and shows Requested before the admin answers', async () => {
    const w = world();
    w.admin.down = true;
    const r = await w.reqs.create(emily, { kind: 'movie', tmdbId: 2 });
    expect(r).toMatchObject({ title: 'Toy Story', state: 'requested' });
    expect((await w.reqs.mine(emily)).map((x) => x.state)).toEqual(['requested']);
    expect(w.sent).toEqual([]);
  });

  it('outbox sends once after the admin comes back', async () => {
    const w = world();
    w.admin.down = true;
    await w.reqs.create(emily, { kind: 'movie', tmdbId: 2 });
    await w.reqs.sendPending();
    w.admin.down = false;
    await w.reqs.sendPending();
    await w.reqs.sendPending();
    expect(w.sent).toHaveLength(1);
    expect(w.sent[0]).toMatchObject({ kind: 'movie', tmdbId: 2, requester: { jellyfinId: 'u-emily', name: 'Emily', limited: false } });
  });

  it('a row the admin rejects outright does not block the others', async () => {
    const w = world();
    let first = true;
    const create = w.admin.create;
    w.admin.create = async (b) => { if (first) { first = false; throw Object.assign(new Error('bad request'), { status: 400 }); } return create(b); };
    await w.reqs.create(emily, { kind: 'movie', tmdbId: 2 });
    await w.reqs.create(ben, { kind: 'show', tmdbId: 5, seasons: [1] });
    await w.reqs.sendPending();
    expect((await w.reqs.mine(emily))[0]).toMatchObject({ state: 'declined', reason: "Brigarr couldn't take this request." });
    expect(w.sent.map((x) => x.tmdbId)).toContain(5);
  });

  it('a refusal from the admin shows as declined with its reason', async () => {
    const w = world();
    w.admin.answer = { refused: "You've reached your request limit for now." };
    await w.reqs.create(emily, { kind: 'movie', tmdbId: 2 });
    const [r] = await w.reqs.mine(emily);
    expect(r).toMatchObject({ state: 'declined', reason: "You've reached your request limit for now." });
  });

  it('kid cannot request a visible PG-13 title; nobody requests what is already available', async () => {
    const w = world();
    await expect(w.reqs.create(kid, { kind: 'movie', tmdbId: 671 })).rejects.toThrow('not found');
    const kidsCanSee = { ...kid };
    await expect(w.reqs.create(kidsCanSee, { kind: 'movie', tmdbId: 1 })).rejects.toThrow('not found');
    await expect(w.reqs.create(emily, { kind: 'movie', tmdbId: 9 })).rejects.toThrow('already in the library');
    const profile = { ...emily, kidsProfile: true };
    await w.reqs.create(profile, { kind: 'movie', tmdbId: 2 });
    expect(w.sent.at(-1)!.requester.limited).toBe(true);
  });

  it('asking twice for the same title is refused', async () => {
    const w = world();
    await w.reqs.create(emily, { kind: 'movie', tmdbId: 2 });
    await expect(w.reqs.create(emily, { kind: 'movie', tmdbId: 2 })).rejects.toThrow('already asked');
  });

  it('guests only see their own requests', async () => {
    const w = world();
    await w.reqs.create(emily, { kind: 'movie', tmdbId: 2 });
    await w.reqs.create(ben, { kind: 'show', tmdbId: 5, seasons: [1] });
    expect((await w.reqs.mine(emily)).map((x) => x.title)).toEqual(['Toy Story']);
    expect((await w.reqs.mine(ben)).map((x) => x.title)).toEqual(['Bluey']);
  });

  it('follower gets the ready state too', async () => {
    const w = world();
    await w.reqs.create(emily, { kind: 'movie', tmdbId: 2 });
    w.admin.answer = { adminId: 101, state: 'requested' };
    await w.reqs.create(ben, { kind: 'movie', tmdbId: 2 });
    w.admin.feed.push(change({ state: 'ready', followers: [{ jellyfinId: 'u-ben', name: 'Ben', guestRequestId: '7379aba1-3001-4093-b308-000000000002' }] }));
    await w.reqs.pollChanges();
    expect((await w.reqs.mine(emily))[0]!.state).toBe('ready');
    expect((await w.reqs.mine(ben))[0]!.state).toBe('ready');
  });

  it('clean run: a request reaching ready makes the catalog ask Jellyfin again (not 10 minutes later)', async () => {
    const w = world();
    await w.reqs.create(emily, { kind: 'movie', tmdbId: 2 });
    w.admin.feed.push(change({ state: 'downloading' }));
    await w.reqs.pollChanges();
    expect(w.forgot).toBe(0);
    w.admin.feed.push(change({ state: 'ready' }));
    await w.reqs.pollChanges();
    expect(w.forgot).toBe(1);
  });

  it('progress and time left reach the guest', async () => {
    const w = world();
    await w.reqs.create(emily, { kind: 'movie', tmdbId: 2 });
    w.admin.feed.push(change({ state: 'downloading', progress: 0.4, etaSec: 300 }));
    await w.reqs.pollChanges();
    expect((await w.reqs.mine(emily))[0]).toMatchObject({ state: 'downloading', progress: 0.4, etaSec: 300 });
  });

  it('owner sees approvals, kids profile and members do not; deciding goes to the admin', async () => {
    const w = world();
    w.admin.feed.push(change({}));
    await w.reqs.pollChanges();
    expect(w.reqs.approvals(james).map((a) => a.title)).toEqual(['Toy Story']);
    expect(w.reqs.approvals({ ...james, kidsProfile: true })).toEqual([]);
    expect(w.reqs.approvals(emily)).toEqual([]);
    await w.reqs.decide(james, 101, { approve: false, reason: 'no' });
    expect(w.decided).toEqual([[101, { approve: false, reason: 'no', by: { jellyfinId: 'u-james' } }]]);
    await expect(w.reqs.decide(emily, 101, { approve: true })).rejects.toThrow('Only');
  });
});

describe('imported Seerr history (phase 9)', () => {
  const G1 = '7379aba1-3001-4093-b308-0000000000a1';
  const G2 = '7379aba1-3001-4093-b308-0000000000a2';
  const imported = (o: Partial<RequestChange> = {}) => change({
    adminId: 501, guestRequestId: G1, imported: true, createdAt: '2026-10-01T10:00:00.000Z', state: 'ready',
    requester: { jellyfinId: 'u-new', name: 'New' }, followers: [{ jellyfinId: 'u-other', name: 'Other', guestRequestId: G2 }], ...o,
  });
  const viewerFor = (db: ReturnType<typeof openGuestDb>, jf: string, role: Viewer['role'] = 'member'): Viewer => {
    const g = db.prepare('SELECT id, name FROM guests WHERE jellyfin_id = ?').get(jf) as { id: number; name: string };
    return { guestId: g.id, jellyfinId: jf, name: g.name, role, kidsProfile: false };
  };

  it('an imported change for an unknown id creates the guest and the row', async () => {
    const w = world();
    w.admin.feed.push(imported());
    await w.reqs.pollChanges();
    expect((w.db.prepare('SELECT jellyfin_id FROM guests ORDER BY jellyfin_id').all() as { jellyfin_id: string }[]).map((g) => g.jellyfin_id)).toEqual(['u-new', 'u-other']);
    const rows = w.db.prepare('SELECT id, sent, created_at, notified_state, imported FROM requests ORDER BY id').all();
    expect(rows).toEqual([
      { id: G1, sent: 1, created_at: '2026-10-01T10:00:00.000Z', notified_state: 'ready', imported: 1 },
      { id: G2, sent: 1, created_at: '2026-10-01T10:00:00.000Z', notified_state: 'ready', imported: 1 },
    ]);
    expect(w.reqs.toNotify()).toEqual([]);
    expect((await w.reqs.mine(viewerFor(w.db, 'u-new')))[0]).toMatchObject({ id: G1, state: 'ready', title: 'Toy Story' });
  });

  it('an imported in-progress row emails once it becomes ready', async () => {
    const w = world();
    w.admin.feed.push(imported({ state: 'searching', followers: [] }));
    await w.reqs.pollChanges();
    expect(w.reqs.toNotify()).toEqual([]);
    w.admin.feed.push(imported({ state: 'ready', followers: [] }));
    await w.reqs.pollChanges();
    expect(w.reqs.toNotify().map((r) => r.id)).toEqual([G1]);
  });

  it('a non-imported change for an unknown id is still ignored', async () => {
    const w = world();
    w.admin.feed.push(change({ guestRequestId: G1, state: 'ready' }));
    await w.reqs.pollChanges();
    expect(w.db.prepare('SELECT COUNT(*) AS n FROM requests').get()).toEqual({ n: 0 });
  });

  it("a kid viewer doesn't see imported titles the catalog hides", async () => {
    const w = world();
    w.admin.feed.push(imported({ requester: { jellyfinId: 'u-kids', name: 'Kids' }, followers: [], tmdbId: 2 }));
    w.admin.feed.push(imported({ adminId: 502, guestRequestId: G2, requester: { jellyfinId: 'u-kids', name: 'Kids' }, followers: [], tmdbId: 1, title: 'John Wick' }));
    await w.reqs.pollChanges();
    const kidView = viewerFor(w.db, 'u-kids', 'kid');
    w.admin.answer = { adminId: 600, state: 'requested' };
    await w.reqs.create(kidView, { kind: 'show', tmdbId: 5 });
    expect((await w.reqs.mine(kidView)).map((r) => r.title).sort()).toEqual(['Bluey', 'Toy Story']);
  });

  it('mine() fills a missing poster from the catalog', async () => {
    const w = world();
    w.admin.feed.push(imported({ followers: [] }));
    await w.reqs.pollChanges();
    expect((await w.reqs.mine(viewerFor(w.db, 'u-new')))[0]!.poster).toBe('/img/p');
    expect(w.db.prepare('SELECT poster FROM requests WHERE id = ?').get(G1)).toEqual({ poster: '/img/p' });
  });
});
