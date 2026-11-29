import type { GuestRole } from '@brigarr/contracts';
import { readOnlyFetch } from './http';

/**
 * Jellyfin for the guest app. Reads with the API key (GET only). Its only other calls are the guest's own sign-in
 * (`POST /Users/AuthenticateByName`) and ending that Jellyfin session right away (`POST /Sessions/Logout` with the token
 * Jellyfin returned) — fixed paths to the configured host; nothing else can be posted (no WRITE_HOSTS on the guest app).
 */

export interface JellyfinGuestOptions {
  baseUrl: string;
  apiKey: string;
  /** One device id per install, so each user gets one "Brigarr" device in Jellyfin, not one per sign-in. */
  deviceId?: string;
  version?: string;
  fetchImpl?: typeof fetch;
}

export type SignInResult = { ok: true; userId: string } | { ok: false; reason: 'bad-login' | 'unreachable' };
export interface GuestUser { id: string; name: string; isAdmin: boolean; isDisabled: boolean; allLibraries: boolean; libraryIds: string[]; maxParentalRating: number | null }
export interface VisibleIds {
  movies: Set<number>; shows: Set<number>; items: Map<string, string>;
  /** Series Jellyfin knows only by TVDB id (tvdb → item id); the caller maps them to TMDB. */
  tvdbOnly: Map<number, string>;
}

const POST_PATHS: ReadonlySet<string> = new Set(['/Users/AuthenticateByName', '/Sessions/Logout']);
const SIGN_IN_TIMEOUT_MS = 10_000;
const q = encodeURIComponent;

interface RawItem { Id?: unknown; Type?: unknown; ProviderIds?: Record<string, unknown> | null }

const idOf = (ids: RawItem['ProviderIds'], name: string): number | null => {
  const n = Number(ids?.[name]);
  return Number.isInteger(n) && n > 0 ? n : null;
};

export class JellyfinGuest {
  private readonly base: string;
  private readonly client: string;

  constructor(private readonly opts: JellyfinGuestOptions) {
    this.base = opts.baseUrl.replace(/\/+$/, '');
    this.client = `MediaBrowser Client="Brigarr", Device="Brigarr", DeviceId="${opts.deviceId ?? 'brigarr-guest'}", Version="${opts.version ?? '0'}"`;
  }

  private get(path: string): Promise<unknown> {
    return readOnlyFetch({
      app: 'jellyfin', baseUrl: this.base, path,
      headers: { Authorization: `MediaBrowser Token="${this.opts.apiKey}"` }, secrets: [this.opts.apiKey], fetchImpl: this.opts.fetchImpl,
    });
  }

  /** The only POST this class can make: one of the two fixed paths, to the configured host. */
  private post(path: string, auth: string, body?: unknown): Promise<Response> {
    if (!POST_PATHS.has(path)) throw new Error('jellyfin guest: that call is not allowed');
    return (this.opts.fetchImpl ?? fetch)(`${this.base}${path}`, {
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: auth, Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(SIGN_IN_TIMEOUT_MS),
    });
  }

  async signIn(username: string, password: string): Promise<SignInResult> {
    let res: Response;
    try {
      res = await this.post('/Users/AuthenticateByName', this.client, { Username: username, Pw: password });
    } catch {
      return { ok: false, reason: 'unreachable' };
    }
    if (res.status === 401 || res.status === 403) return { ok: false, reason: 'bad-login' };
    if (!res.ok) return { ok: false, reason: 'unreachable' };
    let body: { AccessToken?: unknown; User?: { Id?: unknown } };
    try {
      body = (await res.json()) as typeof body;
    } catch {
      return { ok: false, reason: 'unreachable' };
    }
    const token = typeof body.AccessToken === 'string' ? body.AccessToken : null;
    const userId = typeof body.User?.Id === 'string' ? body.User.Id : null;
    if (!userId) return { ok: false, reason: 'unreachable' };
    // Brigarr keeps its own session; the Jellyfin one is ended at once (a failure here doesn't stop the sign-in).
    if (token) await this.post('/Sessions/Logout', `${this.client}, Token="${token}"`).catch(() => undefined);
    return { ok: true, userId };
  }

  async user(id: string): Promise<GuestUser> {
    const u = (await this.get(`/Users/${q(id)}`)) as { Id: string; Name: string; Policy?: Record<string, unknown> };
    const p = u.Policy ?? {};
    return {
      id: u.Id, name: u.Name,
      isAdmin: p.IsAdministrator === true, isDisabled: p.IsDisabled === true, allLibraries: p.EnableAllFolders === true,
      libraryIds: Array.isArray(p.EnabledFolders) ? (p.EnabledFolders as unknown[]).filter((x): x is string => typeof x === 'string') : [],
      maxParentalRating: typeof p.MaxParentalRating === 'number' ? p.MaxParentalRating : null,
    };
  }

  async libraries(): Promise<{ id: string; name: string }[]> {
    const raw = (await this.get('/Library/VirtualFolders')) as Array<{ ItemId?: unknown; Name?: unknown }>;
    return raw.filter((l) => typeof l.ItemId === 'string' && typeof l.Name === 'string').map((l) => ({ id: l.ItemId as string, name: l.Name as string }));
  }

  private collect(items: RawItem[], into: VisibleIds = { movies: new Set(), shows: new Set(), items: new Map(), tvdbOnly: new Map() }): VisibleIds {
    for (const i of items) {
      if (typeof i.Id !== 'string') continue;
      const tmdb = idOf(i.ProviderIds, 'Tmdb');
      if (tmdb === null) {
        const tvdb = idOf(i.ProviderIds, 'Tvdb');
        if (i.Type === 'Series' && tvdb !== null) into.tvdbOnly.set(tvdb, i.Id);
        continue;
      }
      if (i.Type === 'Movie') { into.movies.add(tmdb); into.items.set(`movie:${tmdb}`, i.Id); }
      if (i.Type === 'Series') { into.shows.add(tmdb); into.items.set(`show:${tmdb}`, i.Id); }
    }
    return into;
  }

  private static readonly ITEMS = 'Recursive=true&IncludeItemTypes=Movie,Series&Fields=ProviderIds&CollapseBoxSetItems=false';

  /** What this Jellyfin user can see (a kid account sees only its libraries). */
  async visibleIds(userId: string): Promise<VisibleIds> {
    const page = (await this.get(`/Users/${q(userId)}/Items?${JellyfinGuest.ITEMS}`)) as { Items?: RawItem[] };
    return this.collect(page.Items ?? []);
  }

  /** Everything in these libraries (a kids profile sees the Kids libraries). */
  async libraryIds(libraryItemIds: string[]): Promise<VisibleIds> {
    const out: VisibleIds = { movies: new Set(), shows: new Set(), items: new Map(), tvdbOnly: new Map() };
    for (const id of libraryItemIds) {
      const page = (await this.get(`/Items?ParentId=${q(id)}&${JellyfinGuest.ITEMS}`)) as { Items?: RawItem[] };
      this.collect(page.Items ?? [], out);
    }
    return out;
  }

  /** Everything (availability for members). */
  async allIds(): Promise<VisibleIds> {
    const page = (await this.get(`/Items?${JellyfinGuest.ITEMS}`)) as { Items?: RawItem[] };
    return this.collect(page.Items ?? []);
  }
}

/**
 * Role from a Jellyfin account. Kid fails closed: a limited account that can see any Kids library is a kid, even if it can
 * also see another library; a parental rating limit also makes a kid.
 */
export function guestRole(
  user: GuestUser, libraries: { id: string; name: string }[], cfg: { ownerJellyfinId: string | null; kidsLibraries: string[] },
): GuestRole | 'disabled' {
  if (user.isDisabled) return 'disabled';
  if (user.isAdmin) return cfg.ownerJellyfinId !== null && user.id === cfg.ownerJellyfinId ? 'owner' : 'admin';
  const kidsNames = new Set(cfg.kidsLibraries.map((n) => n.toLowerCase()));
  const kidsIds = new Set(libraries.filter((l) => kidsNames.has(l.name.toLowerCase())).map((l) => l.id));
  if (!user.allLibraries && user.libraryIds.some((id) => kidsIds.has(id))) return 'kid';
  if (user.maxParentalRating !== null) return 'kid';
  return 'member';
}
