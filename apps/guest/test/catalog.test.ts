import type { BrowseCard, BrowseDetails, BrowsePage, BrowsePerson, VisibleIds } from '@brigarr/clients';
import type { Viewer } from '@brigarr/contracts';
import { describe, expect, it } from 'vitest';
import { createCatalog } from '../src/server/catalog';
import { openGuestDb } from '../src/server/db';

const member: Viewer = { guestId: 1, jellyfinId: 'u-emily', name: 'Emily', role: 'member', kidsProfile: false };
const kid: Viewer = { guestId: 2, jellyfinId: 'u-kids', name: 'Kids', role: 'kid', kidsProfile: false };
const profile: Viewer = { ...member, kidsProfile: true };

const c = (kind: 'movie' | 'show', tmdbId: number, title: string, adult = false): BrowseCard => ({ kind, tmdbId, title, year: 2001, posterPath: `/p${tmdbId}aaaaaaaaaa.jpg`, adult });
const HP = c('movie', 671, 'Harry Potter');          // PG-13, in Kids library
const JOHN = c('movie', 245891, 'John Wick');        // R, adult library only
const TOY = c('movie', 862, 'Toy Story');            // G, not in library
const FAM = c('movie', 9999, 'Mystery Family Film'); // unrated
const BLUEY = c('show', 82728, 'Bluey');             // TV-Y, in Kids
const XXX = c('movie', 5, 'Adult', true);
const RATINGS: Record<string, string | null> = { 'movie:671': 'PG-13', 'movie:245891': 'R', 'movie:862': 'G', 'movie:9999': null, 'show:82728': 'TV-Y', 'movie:5': 'NC-17' };

const ids = (keys: string[], tvdbOnly: [number, string][] = []): VisibleIds => {
  const v: VisibleIds = { movies: new Set(), shows: new Set(), items: new Map(), tvdbOnly: new Map(tvdbOnly) };
  for (const k of keys) { const [kind, id] = k.split(':'); (kind === 'movie' ? v.movies : v.shows).add(Number(id)); v.items.set(k, `jf${kind}${id}`); }
  return v;
};

function world(o: { tmdbDown?: boolean; ratingDown?: boolean; jellyfinFails?: { on: boolean } } = {}) {
  const calls: string[] = [];
  const state = { tmdbDown: o.tmdbDown ?? false, ratingDown: o.ratingDown ?? false };
  const page = (cards: BrowseCard[]): BrowsePage => ({ cards, totalPages: 3 });
  const guard = (name: string) => { calls.push(name); if (state.tmdbDown) throw new Error('tmdb: unreachable'); };
  const details = (card: BrowseCard): BrowseDetails => ({
    ...card, backdropPath: '/bbbbbbbbbbbb.jpg', overview: 'o', rating: RATINGS[`${card.kind}:${card.tmdbId}`] ?? null, runtimeMin: 100, seasons: null, genres: [],
    cast: [{ personId: 7, name: 'Actor', character: 'X', profilePath: '/cccccccccccc.jpg' }],
    similar: [JOHN, TOY, FAM], trailerKey: 'dQw4w9WgXcQ', seasonNumbers: [],
  });
  const tmdb = {
    trending: async (p = 1) => { guard(`trending:${p}`); return page(p === 1 ? [JOHN, HP, XXX, FAM] : p === 2 ? [TOY, BLUEY] : []); },
    popular: async (kind: 'movie' | 'show', p = 1) => { guard(`popular:${kind}:${p}`); return page(kind === 'movie' ? [JOHN, TOY] : [BLUEY]); },
    upcoming: async (p = 1) => { guard(`upcoming:${p}`); return page([TOY]); },
    discover: async (kind: 'movie' | 'show', _f: unknown, p = 1) => { guard(`discover:${kind}:${p}`); return page(kind === 'movie' ? [TOY, HP] : [BLUEY]); },
    search: async (q: string) => { guard(`search:${q}`); return [JOHN, HP, TOY, FAM, XXX].filter((x) => x.title.toLowerCase().includes(q.toLowerCase())); },
    details: async (kind: 'movie' | 'show', id: number) => { guard(`details:${kind}:${id}`); return details([HP, JOHN, TOY, FAM, BLUEY, XXX].find((x) => x.kind === kind && x.tmdbId === id)!); },
    person: async (id: number): Promise<BrowsePerson> => { guard(`person:${id}`); return { personId: id, name: 'Actor', profilePath: null, bio: 'b', credits: [JOHN, HP, TOY, XXX] }; },
    rating: async (kind: 'movie' | 'show', id: number) => { calls.push(`rating:${kind}:${id}`); if (state.ratingDown) throw new Error('down'); return RATINGS[`${kind}:${id}`] ?? null; },
    findByTvdb: async (tvdb: number) => { calls.push(`find:${tvdb}`); return tvdb === 79168 ? 1433 : null; },
  };
  const jellyfin = {
    visibleIds: async (userId: string) => { calls.push(`visible:${userId}`); if (o.jellyfinFails?.on) throw new Error('jellyfin: unreachable'); return userId === 'u-kids' ? ids(['movie:671', 'show:82728'], [[79168, 'jfavatar']]) : ids([]); },
    libraryIds: async () => ids(['movie:671', 'show:82728']),
    allIds: async () => { calls.push('all'); if (o.jellyfinFails?.on) throw new Error('jellyfin: unreachable'); return ids(['movie:671', 'show:82728', 'movie:245891']); },
    libraries: async () => [{ id: 'km', name: 'Kids Movies' }, { id: 'ks', name: 'Kids Shows' }, { id: 'mv', name: 'Movies' }],
  };
  const clock = { t: Date.parse('2026-11-26T10:00:00Z') };
  const cat = createCatalog({ db: openGuestDb(':memory:'), tmdb, jellyfin, cfg: { publicJellyfinUrl: 'https://cinema.example.test', kidsLibraries: ['Kids Movies', 'Kids Shows'], imageKey: Buffer.alloc(32, 4) }, now: () => clock.t });
  return { cat, calls, state, clock };
}

const titles = (cards: { title: string }[]) => cards.map((x) => x.title);

describe('catalog home', () => {
  it('member home has all rows with availability', async () => {
    const { cat } = world();
    const rows = await cat.home(member);
    expect(rows.map((r) => r.id)).toEqual(['trending', 'popular-movies', 'popular-shows', 'upcoming', 'anime-movies', 'anime-shows', 'kids-movies', 'kids-shows']);
    const trending = rows[0]!;
    expect(titles(trending.items)).toEqual(['John Wick', 'Harry Potter', 'Mystery Family Film', 'Toy Story', 'Bluey']);
    expect(trending.items.find((x) => x.title === 'John Wick')!.available).toBe(true);
    expect(trending.items.find((x) => x.title === 'Toy Story')!.available).toBe(false);
    expect(trending.items[0]!.poster).toMatch(/^\/img\/w342\/p245891aaaaaaaaaa\.jpg\?k=movie&id=245891&s=[0-9a-f]{32}$/);
  });

  it('kid home starts with Popular for kids and drops PG-13 not in Jellyfin', async () => {
    const { cat } = world();
    const rows = await cat.home(kid);
    expect(rows[0]!.title).toBe('Popular for kids — movies');
    expect(rows[1]!.title).toBe('Popular for kids — shows');
    const all = rows.flatMap((r) => titles(r.items));
    expect(all).not.toContain('John Wick');
    expect(all).not.toContain('Mystery Family Film');
    expect(all).not.toContain('Adult');
  });

  it('kid keeps Harry Potter (PG-13, visible) and kids profile does too', async () => {
    for (const v of [kid, profile]) {
      const { cat } = world();
      const trending = (await cat.home(v)).find((r) => r.id === 'trending')!;
      expect(titles(trending.items)).toEqual(['Harry Potter', 'Toy Story', 'Bluey']);
    }
  });

  it('row refills from the next page after filtering', async () => {
    const { cat, calls } = world();
    await cat.home(kid);
    expect(calls).toContain('trending:2');
  });

  it('a kid never learns an adult-library title is available', async () => {
    const { cat } = world();
    const all = (await cat.home(kid)).flatMap((r) => r.items);
    expect(all.find((x) => x.title === 'Toy Story')!.available).toBe(false);
    expect(all.find((x) => x.title === 'Harry Potter')!.available).toBe(true);
  });
});

describe('side doors', () => {
  it('no side door shows a hidden title', async () => {
    const { cat } = world();
    expect(titles(await cat.search(kid, 'John'))).toEqual([]);
    expect(await cat.title(kid, 'movie', 245891)).toBeNull();
    expect(await cat.title(kid, 'movie', 9999)).toBeNull();
    const hp = await cat.title(kid, 'movie', 671);
    expect(titles(hp!.similar)).toEqual(['Toy Story']);
    const person = await cat.person(kid, 7);
    expect(titles(person!.credits)).toEqual(['Harry Potter', 'Toy Story']);
    expect(await cat.allowedImage(kid, 'movie', 245891)).toBe(false);
    expect(await cat.allowedImage(kid, 'movie', 862)).toBe(true);
    expect(await cat.allowedImage(kid, 'person', 7)).toBe(true);
  });

  it('adult titles never shown, not even to the owner', async () => {
    const { cat } = world();
    const owner: Viewer = { ...member, role: 'owner' };
    expect(titles(await cat.search(owner, 'Adult'))).toEqual([]);
    expect(await cat.title(owner, 'movie', 5)).toBeNull();
    expect(titles((await cat.person(owner, 7))!.credits)).toEqual(['John Wick', 'Harry Potter', 'Toy Story']);
  });

  it('rating lookup fails closed', async () => {
    const { cat } = world({ ratingDown: true });
    const trending = (await cat.home(kid)).find((r) => r.id === 'trending')!;
    expect(titles(trending.items)).toEqual(['Harry Potter', 'Bluey']);
  });
});

describe('review fixes', () => {
  it('a Kids show Jellyfin only knows by TVDB id is still visible to the kid', async () => {
    const { cat } = world();
    const avatar = c('show', 1433, 'Avatar: The Last Airbender');
    expect(await cat.allowedImage(kid, 'show', 1433)).toBe(true);
    expect((await cat.title(kid, 'show', 82728))!.available).toBe(true);
    void avatar;
  });

  it('members keep the last Jellyfin answer for an hour when Jellyfin fails; kids fail closed', async () => {
    const flag = { on: false };
    const w = world({ jellyfinFails: flag });
    await w.cat.home(member);
    await w.cat.home(kid);
    flag.on = true;
    w.clock.t += 20 * 60_000;
    const rows = await w.cat.home(member);
    expect(rows[0]!.error).toBeNull();
    expect(rows[0]!.items.find((x) => x.title === 'John Wick')!.available).toBe(true);
    const kidRows = await w.cat.home(kid);
    expect(kidRows.every((r) => r.items.length === 0)).toBe(true);
  });

  it('clean run: forgetVisible makes the next page ask Jellyfin again', async () => {
    const w = world();
    await w.cat.home(kid);
    await w.cat.home(kid);
    expect(w.calls.filter((x) => x === 'visible:u-kids')).toHaveLength(1);
    w.cat.forgetVisible();
    await w.cat.home(kid);
    expect(w.calls.filter((x) => x === 'visible:u-kids')).toHaveLength(2);
    // Jellyfin may finish the import a moment after "ready": for 5 minutes the answer is kept 30 s, not 10 minutes.
    w.clock.t += 31_000;
    await w.cat.home(kid);
    expect(w.calls.filter((x) => x === 'visible:u-kids')).toHaveLength(3);
    w.clock.t += 6 * 60_000;
    await w.cat.home(kid);
    w.clock.t += 31_000;
    await w.cat.home(kid);
    expect(w.calls.filter((x) => x === 'visible:u-kids')).toHaveLength(3); // back to 10 minutes: still the same answer
  });

  it('one Jellyfin lookup is shared by all the rows of a page', async () => {
    const w = world();
    await w.cat.home(kid);
    expect(w.calls.filter((x) => x === 'visible:u-kids')).toHaveLength(1);
  });
});

describe('title, errors, links', () => {
  it('watch url points at the public Jellyfin; trailer is a link; request not yet possible', async () => {
    const { cat } = world();
    const t = await cat.title(member, 'movie', 245891);
    expect(t!.watchUrl).toBe('https://cinema.example.test/web/#/details?id=jfmovie245891');
    expect(t!.trailer).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    expect(t!.requestable).toBe(false);
    expect(t!.backdrop).toMatch(/^\/img\/w1280\/bbbbbbbbbbbb\.jpg\?k=movie&id=245891&s=/);
    expect(t!.cast[0]!.photo).toMatch(/^\/img\/w185\/cccccccccccc\.jpg\?k=person&id=7&s=/);
    expect((await cat.title(member, 'movie', 862))!.watchUrl).toBeNull();
  });

  it('TMDB down: row error and cached rows still served', async () => {
    const w = world();
    const first = await w.cat.home(member);
    w.state.tmdbDown = true;
    w.clock.t += 2 * 3_600_000;
    const again = await w.cat.home(member);
    expect(titles(again[0]!.items)).toEqual(titles(first[0]!.items));
    expect(again[0]!.error).toBeNull();
    const fresh = world({ tmdbDown: true });
    const rows = await fresh.cat.home(member);
    expect(rows[0]!.error).toBe("Couldn't load this row.");
    expect(rows[0]!.items).toEqual([]);
    await expect(fresh.cat.search(member, 'x')).rejects.toThrow();
  });

  it('lists are cached for an hour', async () => {
    const w = world();
    await w.cat.home(member);
    const n = w.calls.length;
    await w.cat.home(member);
    expect(w.calls.length).toBe(n);
  });
});
