import { KID_RATINGS, isLimited, type PersonDetails, type Row, type TitleCard, type TitleDetails, type Viewer } from '@brigarr/contracts';
import type { BrowseCard, BrowseDetails, BrowseKind, BrowsePage, BrowsePerson, VisibleIds } from '@brigarr/clients';
import type { GuestDb } from './db';
import { signImage } from './imgsig';
import { allowed, kidsLibraryIds, type LimitContext } from './limits';

/**
 * Everything a guest can find, already limited for that viewer on the server: rows, search, title and person pages.
 * TMDB answers are cached in the guest database; Jellyfin visibility in memory.
 */

export interface CatalogDeps {
  db: GuestDb;
  tmdb: {
    trending(page?: number): Promise<BrowsePage>;
    popular(kind: BrowseKind, page?: number): Promise<BrowsePage>;
    upcoming(page?: number): Promise<BrowsePage>;
    discover(kind: BrowseKind, f: { genres?: number[]; originalLanguage?: string }, page?: number): Promise<BrowsePage>;
    search(q: string): Promise<BrowseCard[]>;
    details(kind: BrowseKind, id: number): Promise<BrowseDetails>;
    person(id: number): Promise<BrowsePerson>;
    rating(kind: BrowseKind, id: number): Promise<string | null>;
    findByTvdb(tvdbId: number): Promise<number | null>;
  };
  jellyfin: {
    visibleIds(userId: string): Promise<VisibleIds>;
    libraryIds(libraryItemIds: string[]): Promise<VisibleIds>;
    allIds(): Promise<VisibleIds>;
    libraries(): Promise<{ id: string; name: string }[]>;
  };
  cfg: { publicJellyfinUrl: string; kidsLibraries: string[]; imageKey: Buffer };
  now?: () => number;
}

const LIST_MS = 3_600_000;
const DETAILS_MS = 86_400_000;
const RATING_MS = 7 * 86_400_000;
const VISIBLE_MS = 10 * 60_000;
const VISIBLE_SHORT_MS = 30_000;
/** When Jellyfin fails, members (who only need "available") keep the last answer this long; kids fail closed. */
const VISIBLE_STALE_MS = 3_600_000;
const TVDB_MS = 30 * 86_400_000;
const RATING_CONCURRENCY = 4;
const ROW_SIZE = 20;
const ROW_PAGES = 3;
const ROW_ERROR = "Couldn't load this row.";

interface RowDef { id: string; title: string; fetch: (page: number) => Promise<BrowsePage> }

const key = (kind: string, id: number) => `${kind}:${id}`;

export function createCatalog(deps: CatalogDeps) {
  const { db, tmdb, jellyfin } = deps;
  const now = deps.now ?? Date.now;
  const visibleCache = new Map<string, { at: number; ids: VisibleIds }>();
  // After a request became ready, keep Jellyfin's answer only briefly for a while (it may still be importing).
  let shortUntil = 0;
  const inFlight = new Map<string, Promise<VisibleIds>>();
  const img = (size: string, path: string | null, k: string, id: number): string | null =>
    (path ? `/img/${size}${path}?k=${k}&id=${id}&s=${signImage(deps.cfg.imageKey, size, path, k, id)}` : null);

  /** TMDB answer from the cache when fresh; fetched otherwise; a stale copy is served when TMDB fails. */
  async function cached<T>(k: string, ttl: number, fn: () => Promise<T>): Promise<T> {
    const row = db.prepare('SELECT json, fetched_at FROM tmdb_cache WHERE key = ?').get(k) as { json: string; fetched_at: string } | undefined;
    if (row && now() - Date.parse(row.fetched_at) < ttl) return JSON.parse(row.json) as T;
    try {
      const v = await fn();
      db.prepare('INSERT INTO tmdb_cache (key, json, fetched_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json, fetched_at = excluded.fetched_at')
        .run(k, JSON.stringify(v), new Date(now()).toISOString());
      return v;
    } catch (e) {
      if (row) return JSON.parse(row.json) as T;
      throw e;
    }
  }

  function storeRating(kind: BrowseKind, id: number, rating: string | null): void {
    db.prepare('INSERT INTO ratings (kind, tmdb_id, rating, fetched_at) VALUES (?, ?, ?, ?) ON CONFLICT(kind, tmdb_id) DO UPDATE SET rating = excluded.rating, fetched_at = excluded.fetched_at')
      .run(kind, id, rating, new Date(now()).toISOString());
  }

  /** The US rating; a lookup that fails is "unknown" (hidden for limited viewers) and isn't cached. */
  async function rating(kind: BrowseKind, id: number): Promise<string | null> {
    const row = db.prepare('SELECT rating, fetched_at FROM ratings WHERE kind = ? AND tmdb_id = ?').get(kind, id) as { rating: string | null; fetched_at: string } | undefined;
    if (row && now() - Date.parse(row.fetched_at) < RATING_MS) return row.rating;
    try {
      const r = await tmdb.rating(kind, id);
      storeRating(kind, id, r);
      return r;
    } catch {
      return null;
    }
  }

  /** Jellyfin series known only by TVDB id, mapped to TMDB (cached); a failed lookup leaves the show out (fails closed). */
  async function withTvdb(ids: VisibleIds): Promise<VisibleIds> {
    for (const [tvdb, itemId] of ids.tvdbOnly) {
      try {
        const tmdbId = await cached(`tvdb:${tvdb}`, TVDB_MS, () => tmdb.findByTvdb(tvdb));
        if (tmdbId !== null) { ids.shows.add(tmdbId); ids.items.set(key('show', tmdbId), itemId); }
      } catch {
        // Unknown for now: not visible.
      }
    }
    return ids;
  }

  /** One Jellyfin lookup per key at a time, shared by every row of a page; members get the last answer if Jellyfin fails. */
  async function memo(k: string, fn: () => Promise<VisibleIds>, staleOk: boolean): Promise<VisibleIds> {
    const hit = visibleCache.get(k);
    if (hit && now() - hit.at < (now() < shortUntil ? VISIBLE_SHORT_MS : VISIBLE_MS)) return hit.ids;
    let p = inFlight.get(k);
    if (!p) {
      p = fn().then(withTvdb).finally(() => inFlight.delete(k));
      inFlight.set(k, p);
    }
    try {
      const ids = await p;
      visibleCache.set(k, { at: now(), ids });
      return ids;
    } catch (e) {
      if (staleOk && hit && now() - hit.at < VISIBLE_STALE_MS) return hit.ids;
      throw e;
    }
  }

  /** What this viewer can see in Jellyfin: a kid account its own view, a kids profile the Kids libraries, others everything. */
  async function visibleFor(v: Viewer): Promise<VisibleIds> {
    if (v.role === 'kid') return memo(`user:${v.jellyfinId}`, () => jellyfin.visibleIds(v.jellyfinId), false);
    if (v.kidsProfile) return memo('kids', async () => jellyfin.libraryIds(kidsLibraryIds(await jellyfin.libraries(), deps.cfg.kidsLibraries)), false);
    return memo('all', () => jellyfin.allIds(), true);
  }

  async function context(v: Viewer, cards: BrowseCard[]): Promise<{ ctx: LimitContext; ids: VisibleIds }> {
    const ids = await visibleFor(v);
    const has = (kind: BrowseKind, id: number) => (kind === 'movie' ? ids.movies : ids.shows).has(id);
    const ratings = new Map<string, string | null>();
    if (isLimited(v)) {
      const need = cards.filter((c) => !c.adult && !has(c.kind, c.tmdbId));
      // A few at a time: a burst would hit TMDB's rate limit, and every refused lookup hides a title.
      for (let i = 0; i < need.length; i += RATING_CONCURRENCY) {
        const part = need.slice(i, i + RATING_CONCURRENCY);
        const got = await Promise.all(part.map((c) => rating(c.kind, c.tmdbId)));
        part.forEach((c, j) => ratings.set(key(c.kind, c.tmdbId), got[j]!));
      }
    }
    return { ids, ctx: { visible: has, rating: (kind, id) => ratings.get(key(kind, id)) ?? null } };
  }

  const toCard = (c: BrowseCard, ids: VisibleIds): TitleCard => ({
    kind: c.kind, tmdbId: c.tmdbId, title: c.title, year: c.year,
    poster: img('w342', c.posterPath, c.kind, c.tmdbId), available: ids.items.has(key(c.kind, c.tmdbId)),
  });

  async function limit(v: Viewer, cards: BrowseCard[]): Promise<TitleCard[]> {
    const { ctx, ids } = await context(v, cards);
    const seen = new Set<string>();
    return cards.filter((c) => {
      const k = key(c.kind, c.tmdbId);
      if (seen.has(k)) return false;
      seen.add(k);
      return allowed(c, v, ctx);
    }).map((c) => toCard(c, ids));
  }

  const rowDefs = (): RowDef[] => [
    { id: 'trending', title: 'Trending this week', fetch: (p) => tmdb.trending(p) },
    { id: 'popular-movies', title: 'Popular movies', fetch: (p) => tmdb.popular('movie', p) },
    { id: 'popular-shows', title: 'Popular shows', fetch: (p) => tmdb.popular('show', p) },
    { id: 'upcoming', title: 'Coming soon', fetch: (p) => tmdb.upcoming(p) },
    { id: 'anime-movies', title: 'Anime movies', fetch: (p) => tmdb.discover('movie', { genres: [16], originalLanguage: 'ja' }, p) },
    { id: 'anime-shows', title: 'Anime shows', fetch: (p) => tmdb.discover('show', { genres: [16], originalLanguage: 'ja' }, p) },
    { id: 'kids-movies', title: 'Kids movies', fetch: (p) => tmdb.discover('movie', { genres: [10751] }, p) },
    { id: 'kids-shows', title: 'Kids shows', fetch: (p) => tmdb.discover('show', { genres: [10762] }, p) },
  ];

  async function row(v: Viewer, def: RowDef): Promise<Row> {
    const items: TitleCard[] = [];
    const seen = new Set<string>();
    try {
      for (let p = 1; p <= ROW_PAGES && items.length < ROW_SIZE; p++) {
        const page = await cached(`row:${def.id}:${p}`, LIST_MS, () => def.fetch(p));
        for (const card of await limit(v, page.cards)) {
          const k = key(card.kind, card.tmdbId);
          if (seen.has(k) || items.length >= ROW_SIZE) continue;
          seen.add(k);
          items.push(card);
        }
        if (p >= page.totalPages) break;
      }
      return { id: def.id, title: def.title, items, error: null };
    } catch {
      return { id: def.id, title: def.title, items, error: items.length ? null : ROW_ERROR };
    }
  }

  async function home(v: Viewer): Promise<Row[]> {
    let defs = rowDefs();
    if (isLimited(v)) {
      const kids = defs.filter((d) => d.id.startsWith('kids-')).map((d) => ({ ...d, title: d.id === 'kids-movies' ? 'Popular for kids — movies' : 'Popular for kids — shows' }));
      defs = [...kids, ...defs.filter((d) => !d.id.startsWith('kids-'))];
    }
    return Promise.all(defs.map((d) => row(v, d)));
  }

  async function search(v: Viewer, q: string): Promise<TitleCard[]> {
    const cards = await cached(`search:${q.toLowerCase()}`, LIST_MS, () => tmdb.search(q));
    return limit(v, cards);
  }

  async function title(v: Viewer, kind: BrowseKind, id: number): Promise<TitleDetails | null> {
    let d: BrowseDetails;
    try {
      d = await cached(`details:${kind}:${id}`, DETAILS_MS, () => tmdb.details(kind, id));
    } catch {
      return null;
    }
    storeRating(kind, id, d.rating);
    const [main] = await limit(v, [d]);
    if (!main) return null;
    const ids = await visibleFor(v);
    const itemId = ids.items.get(key(kind, id));
    return {
      ...main,
      backdrop: img('w1280', d.backdropPath, kind, id),
      overview: d.overview, rating: d.rating, runtimeMin: d.runtimeMin, seasons: d.seasons, genres: d.genres,
      cast: d.cast.map((c) => ({ personId: c.personId, name: c.name, character: c.character, photo: img('w185', c.profilePath, 'person', c.personId) })),
      similar: (await limit(v, d.similar)).slice(0, ROW_SIZE),
      trailer: d.trailerKey ? `https://www.youtube.com/watch?v=${d.trailerKey}` : null,
      watchUrl: itemId ? `${deps.cfg.publicJellyfinUrl}/web/#/details?id=${encodeURIComponent(itemId)}` : null,
      requestable: !main.available && (!isLimited(v) || (d.rating !== null && KID_RATINGS.has(d.rating))),
      seasonNumbers: d.seasonNumbers ?? [],
    };
  }

  async function person(v: Viewer, id: number): Promise<PersonDetails | null> {
    let p: BrowsePerson;
    try {
      p = await cached(`person:${id}`, DETAILS_MS, () => tmdb.person(id));
    } catch {
      return null;
    }
    return { personId: id, name: p.name, photo: img('w185', p.profilePath, 'person', id), bio: p.bio, credits: await limit(v, p.credits) };
  }

  /** May this viewer load the image of that title (or person)? Same rule as the title itself. */
  async function allowedImage(v: Viewer, k: string, id: number): Promise<boolean> {
    if (k === 'person') return true;
    if (k !== 'movie' && k !== 'show') return false;
    if (!isLimited(v)) return true;
    const card: BrowseCard = { kind: k, tmdbId: id, title: '', year: null, posterPath: null, adult: false };
    return (await limit(v, [card])).length === 1;
  }

  /** What a request needs to know about a title, or null when this viewer may not see it. */
  async function requestInfo(v: Viewer, kind: BrowseKind, id: number): Promise<{ title: string; poster: string | null; available: boolean; rating: string | null } | null> {
    const t = await title(v, kind, id);
    return t ? { title: t.title, poster: t.poster, available: t.available, rating: t.rating } : null;
  }

  /** The Jellyfin link for a title this viewer can see, or null. */
  async function watchUrl(v: Viewer, kind: BrowseKind, id: number): Promise<string | null> {
    try {
      const itemId = (await visibleFor(v)).items.get(key(kind, id));
      return itemId ? `${deps.cfg.publicJellyfinUrl}/web/#/details?id=${encodeURIComponent(itemId)}` : null;
    } catch {
      return null;
    }
  }

  /** Clean run: a request just became ready, so what Jellyfin has changed; the next page asks it again. */
  function forgetVisible(): void { visibleCache.clear(); shortUntil = now() + 5 * 60_000; }

  return { home, search, title, person, allowedImage, requestInfo, watchUrl, forgetVisible };
}

export type Catalog = ReturnType<typeof createCatalog>;
