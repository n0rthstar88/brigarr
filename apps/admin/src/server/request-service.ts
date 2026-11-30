import {
  KID_RATINGS, SECTION_APP,
  type AdminRequest, type ChangesAnswer, type GuestRole, type LibraryItem, type NewRequest, type NewRequestAnswer, type PersonSettings,
  type RequestChange, type RequestState, type Seasons, type TargetSection,
} from '@brigarr/contracts';
import { BRIGARR_PROFILE_NAME } from '@brigarr/contracts';
import { randomUUID } from 'node:crypto';
import type { ArrWriter, LookupResult } from '@brigarr/clients';
import { ConflictError, type Lock } from './apply-service';
import type { AdminSession } from './auth-types';
import { BadRequestError, NotFoundError } from './classification-service';
import type { Database } from './db';
import { migrateRequests } from './requests-db';
import { WRITES_OFF, type WritesOn } from './writes';

/**
 * Guest requests on the admin side: the rules (re-derived, never trusted from the guest), per-person auto-approve and
 * limits, approval (add with search, adopt an existing entry, or hold for a section), decline, and the changes feed.
 */

type App = 'sonarr' | 'radarr';
type Seasonless = Exclude<Seasons, 'all'>;
export type RequestArr = Pick<ArrWriter, 'lookup' | 'backup' | 'qualityProfiles' | 'rootFolders' | 'addRequested' | 'monitorSeasons' | 'searchTitle' | 'seasonsOf'>;

export interface RequestDeps {
  db: Database;
  /** The person's role from Jellyfin, re-read every time. */
  people: { roleOf(jellyfinId: string): Promise<GuestRole | 'disabled'> };
  tmdb: { rating(kind: 'movie' | 'show', tmdbId: number): Promise<string | null>; tvdbFor(tmdbId: number): Promise<number | null> };
  arr: Record<App, RequestArr>;
  library: { allItems(): { items: LibraryItem[] } };
  /** Where the classification rules put this looked-up title, or null when it needs a person to choose. */
  classifyNew(app: App, r: LookupResult): Promise<TargetSection | null>;
  /** The section's root folder on the default drive. */
  defaultRoot(section: TargetSection): string;
  /** Pins a section chosen by hand, as the Import screen does (optional). */
  pinChosen?(app: App, r: LookupResult, section: TargetSection, who: AdminSession): void;
  lock: Lock;
  writesOn: () => WritesOn;
  now?: () => Date;
}

const REFUSED = {
  account: "This account can't make requests.",
  rating: "That title isn't allowed for this account.",
  available: 'That is already in the library.',
  limit: "You've reached your request limit for now.",
  notFound: "That title can't be found right now.",
} as const;
const OPEN_STATES: ReadonlySet<RequestState> = new Set(['requested', 'review', 'approved', 'searching', 'downloading', 'checking', 'finding', 'partly', 'waiting-release']);
const APP_NAME: Record<App, string> = { sonarr: 'Sonarr', radarr: 'Radarr' };

interface Row {
  id: number; guest_request_id: string; requester_id: string; requester_name: string; kind: 'movie' | 'show'; tmdb_id: number; tvdb_id: number | null;
  title: string; year: number | null; seasons_json: string | null; state: RequestState; progress: number | null; eta_sec: number | null; reason: string | null;
  app_id: number | null; created_at: string; updated_at: string; decided_by: string | null; searched_at: string | null; seq: number; imported: number;
}
interface Follower { request_id: number; jellyfin_id: string; name: string; guest_request_id: string }

/** Phase 9: one Seerr request as Brigarr will keep it (the state is worked out before, from Seerr and the apps). */
export interface ImportedRequest {
  seerrId: number; kind: 'movie' | 'show'; tmdbId: number; tvdbId: number | null; title: string; year: number | null;
  seasons: Seasons | null; state: RequestState; appId: number | null; createdAt: string;
  requester: { jellyfinId: string; name: string };
}

const seasonsOf = (r: Row): Seasons | null => (r.seasons_json ? (JSON.parse(r.seasons_json) as Seasons) : null);
const sorted = (s: number[]): number[] => [...new Set(s)].sort((a, b) => a - b);
export function mergeSeasons(a: Seasons, b: Seasons): Seasons {
  return a === 'all' || b === 'all' ? 'all' : sorted([...a, ...b]);
}
const covers = (have: Seasons, want: Seasons): boolean => have === 'all' || (want !== 'all' && want.every((s) => have.includes(s)));

export function createRequestService(deps: RequestDeps) {
  const { db } = deps;
  migrateRequests(db);
  const now = deps.now ?? (() => new Date());
  const iso = () => now().toISOString();

  const insertLog = db.prepare('INSERT INTO change_log (at, who_sub, who_name, action, target, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const log = (who: { sub: string; name: string }, action: string, r: Row, after: unknown) =>
    insertLog.run(iso(), who.sub, who.name, action, `request:${r.id}`, JSON.stringify({ state: r.state }), JSON.stringify(after));

  const nextSeq = (): number => {
    db.prepare('UPDATE request_seq SET n = n + 1 WHERE id = 1').run();
    return (db.prepare('SELECT n FROM request_seq WHERE id = 1').get() as { n: number }).n;
  };
  const get = (id: number): Row => {
    const r = db.prepare('SELECT * FROM requests WHERE id = ?').get(id) as Row | undefined;
    if (!r) throw new NotFoundError('request not found');
    return r;
  };
  const followers = (id: number): Follower[] => db.prepare('SELECT * FROM request_followers WHERE request_id = ? ORDER BY name').all(id) as Follower[];

  /** Sets fields and moves the request forward in the changes feed. */
  function update(id: number, f: Partial<Pick<Row, 'state' | 'progress' | 'eta_sec' | 'reason' | 'app_id' | 'decided_by' | 'seasons_json' | 'searched_at'>>): Row {
    const cols = Object.keys(f);
    db.prepare(`UPDATE requests SET ${[...cols.map((c) => `${c} = ?`), 'updated_at = ?', 'seq = ?'].join(', ')} WHERE id = ?`)
      .run(...cols.map((c) => (f as Record<string, unknown>)[c]), iso(), nextSeq(), id);
    return get(id);
  }

  function settingsFor(jellyfinId: string): PersonSettings | null {
    const r = db.prepare('SELECT json FROM person_settings WHERE jellyfin_id = ?').get(jellyfinId) as { json: string } | undefined;
    return r ? (JSON.parse(r.json) as PersonSettings) : null;
  }

  function itemFor(kind: 'movie' | 'show', tmdbId: number, tvdbId: number | null): LibraryItem | undefined {
    return deps.library.allItems().items.find((i) =>
      kind === 'movie' ? i.source === 'radarr' && i.tmdbId === tmdbId : i.source === 'sonarr' && tvdbId !== null && i.tvdbId === tvdbId);
  }

  /** Requested seasons that aren't fully on disk yet ('all' stays 'all' while anything aired is missing). */
  async function missingSeasons(item: LibraryItem, want: Seasons): Promise<Seasons | null> {
    const seasons = (await deps.arr.sonarr.seasonsOf(item.sourceId)).filter((s) => s.season > 0);
    const complete = (s: { aired: number; onDisk: number }) => s.aired > 0 && s.onDisk >= s.aired;
    if (want === 'all') return seasons.length > 0 && seasons.every(complete) ? null : 'all';
    const missing = want.filter((n) => { const s = seasons.find((x) => x.season === n); return !s || !complete(s); });
    return missing.length ? missing : null;
  }

  async function lookup(app: App, ext: number): Promise<LookupResult | null> {
    try {
      return (await deps.arr[app].lookup(app === 'radarr' ? `tmdb:${ext}` : `tvdb:${ext}`)).find((x) => (app === 'radarr' ? x.tmdbId : x.tvdbId) === ext) ?? null;
    } catch {
      return null;
    }
  }

  function limitReached(s: PersonSettings | null, kind: 'movie' | 'show', seasons: Seasons | undefined): boolean {
    if (!s) return false;
    const lim = kind === 'movie' ? s.movieLimit : s.seasonLimit;
    if (!lim) return false;
    const since = new Date(now().getTime() - lim.days * 86_400_000).toISOString();
    const mine = db.prepare("SELECT seasons_json FROM requests WHERE requester_id = ? AND kind = ? AND created_at >= ? AND state != 'declined'").all(s.jellyfinId, kind, since) as { seasons_json: string | null }[];
    if (kind === 'movie') return mine.length >= lim.count;
    const count = (x: Seasons | null) => (x === null ? 0 : x === 'all' ? 1 : x.length);
    return mine.reduce((n, r) => n + count(r.seasons_json ? JSON.parse(r.seasons_json) : null), 0) + count(seasons ?? null) > lim.count;
  }

  function changeOf(r: Row): RequestChange {
    return {
      adminId: r.id, guestRequestId: r.guest_request_id, kind: r.kind, tmdbId: r.tmdb_id, title: r.title, seasons: seasonsOf(r),
      requester: { jellyfinId: r.requester_id, name: r.requester_name }, state: r.state, progress: r.progress, etaSec: r.eta_sec, reason: r.reason,
      followers: followers(r.id).map((f) => ({ jellyfinId: f.jellyfin_id, name: f.name, guestRequestId: f.guest_request_id })),
      createdAt: r.created_at, imported: r.imported === 1,
    };
  }

  function toAdmin(r: Row): AdminRequest {
    return {
      id: r.id, kind: r.kind, tmdbId: r.tmdb_id, title: r.title, year: r.year, poster: null, seasons: seasonsOf(r), requester: r.requester_name,
      followers: followers(r.id).map((f) => f.name), state: r.state, reason: r.reason, progress: r.progress, etaSec: r.eta_sec, createdAt: r.created_at, decidedBy: r.decided_by,
    };
  }

  async function create(body: NewRequest): Promise<NewRequestAnswer> {
    const known = db.prepare('SELECT * FROM requests WHERE guest_request_id = ?').get(body.guestRequestId) as Row | undefined;
    if (known) return { adminId: known.id, state: known.state };
    const asFollower = db.prepare('SELECT request_id FROM request_followers WHERE guest_request_id = ?').get(body.guestRequestId) as { request_id: number } | undefined;
    if (asFollower) { const r = get(asFollower.request_id); return { adminId: r.id, state: r.state }; }

    const role = await deps.people.roleOf(body.requester.jellyfinId);
    if (role === 'disabled') return { refused: REFUSED.account };
    if (role === 'kid' || body.requester.limited === true) {
      const rating = await deps.tmdb.rating(body.kind, body.tmdbId).catch(() => null);
      if (rating === null || !KID_RATINGS.has(rating)) return { refused: REFUSED.rating };
    }
    const app: App = body.kind === 'movie' ? 'radarr' : 'sonarr';
    const tvdbId = body.kind === 'show' ? await deps.tmdb.tvdbFor(body.tmdbId).catch(() => null) : null;
    if (body.kind === 'show' && tvdbId === null) return { refused: REFUSED.notFound };
    let seasons: Seasons | undefined = body.seasons;
    const item = itemFor(body.kind, body.tmdbId, tvdbId);
    if (item && body.kind === 'movie' && item.hasFiles) return { refused: REFUSED.available };
    if (item && body.kind === 'show') {
      const missing = await missingSeasons(item, seasons ?? 'all');
      if (missing === null) return { refused: REFUSED.available };
      seasons = missing;
    }

    const open = db.prepare(`SELECT * FROM requests WHERE kind = ? AND tmdb_id = ? AND state IN (${[...OPEN_STATES].map(() => '?').join(',')}) ORDER BY id DESC`)
      .all(body.kind, body.tmdbId, ...OPEN_STATES) as Row[];
    for (const r of open) {
      const have = seasonsOf(r);
      const fits = body.kind === 'movie' || r.state === 'requested' || (have !== null && seasons !== undefined && covers(have, seasons));
      if (!fits) continue;
      if (r.requester_id !== body.requester.jellyfinId) {
        db.prepare('INSERT OR IGNORE INTO request_followers (request_id, jellyfin_id, name, guest_request_id) VALUES (?, ?, ?, ?)')
          .run(r.id, body.requester.jellyfinId, body.requester.name, body.guestRequestId);
      }
      const widened = body.kind === 'show' && r.state === 'requested' && have !== null && seasons !== undefined && !covers(have, seasons);
      const after = widened ? update(r.id, { seasons_json: JSON.stringify(mergeSeasons(have!, seasons!)) }) : update(r.id, {});
      return { adminId: after.id, state: after.state };
    }

    const settings = settingsFor(body.requester.jellyfinId);
    if (limitReached(settings, body.kind, seasons)) return { refused: REFUSED.limit };
    const found = await lookup(app, body.kind === 'movie' ? body.tmdbId : tvdbId!);
    if (!found && !item) return { refused: REFUSED.notFound };
    const at = iso();
    const res = db.prepare(`INSERT INTO requests (guest_request_id, requester_id, requester_name, kind, tmdb_id, tvdb_id, title, year, seasons_json, state, created_at, updated_at, seq)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'requested', ?, ?, ?)`)
      .run(body.guestRequestId, body.requester.jellyfinId, body.requester.name, body.kind, body.tmdbId, tvdbId,
        found?.title ?? item!.title, found?.year ?? item?.year ?? null, seasons !== undefined ? JSON.stringify(seasons) : null, at, at, nextSeq());
    const id = Number(res.lastInsertRowid);
    if (settings?.autoApprove) {
      try {
        const r = await approve(get(id), undefined, { sub: 'auto-approve', name: 'Auto-approve' });
        return { adminId: r.id, state: r.state };
      } catch {
        // Left waiting (e.g. writes off or another change running); an Owner/Admin can approve it by hand.
      }
    }
    return { adminId: id, state: get(id).state };
  }

  async function approve(r: Row, section: TargetSection | undefined, who: { sub: string; name: string }): Promise<Row> {
    const app: App = r.kind === 'movie' ? 'radarr' : 'sonarr';
    if (!deps.writesOn()[app]) throw new BadRequestError(WRITES_OFF);
    if (section !== undefined && SECTION_APP[section] !== app) throw new BadRequestError(`That section doesn't fit a ${r.kind}.`);
    const release = deps.lock.tryAcquire({ kind: 'requests', planKind: null, label: 'Adding a requested title' });
    if (!release) throw new ConflictError('Another change is still running.', deps.lock.holder());
    try {
      const cur = get(r.id);
      if (cur.state !== 'requested' && cur.state !== 'review') throw new ConflictError('That request was already decided.');
      // Seasons are read again right before each write: another guest may have widened the request meanwhile.
      const seasonsNow = () => seasonsOf(get(r.id));
      let seasons = seasonsNow();
      const item = itemFor(r.kind, r.tmdb_id, r.tvdb_id);
      if (item) {
        // Already in the app (no files yet, or missing seasons): monitor what was asked for and search; never add twice.
        const backup = (await deps.arr[app].backup()).name;
        seasons = seasonsNow();
        if (app === 'sonarr') await deps.arr.sonarr.monitorSeasons(item.sourceId, seasons ?? 'all');
        await deps.arr[app].searchTitle(item.sourceId, seasons && seasons !== 'all' ? seasons : undefined);
        const after = update(r.id, { state: 'searching', app_id: item.sourceId, decided_by: who.name, searched_at: iso() });
        log(who, 'requests.adopt', r, { app, id: item.sourceId, seasons, backup });
        return after;
      }
      const found = await lookup(app, r.kind === 'movie' ? r.tmdb_id : r.tvdb_id!);
      if (!found) throw new ConflictError(`${APP_NAME[app]} can't find that title right now.`);
      // The app already has it (added since the library cache's last refresh): adopt it, never add twice.
      const existingId = typeof found.raw.id === 'number' && found.raw.id > 0 ? found.raw.id : null;
      if (existingId !== null) {
        const backup = (await deps.arr[app].backup()).name;
        seasons = seasonsNow();
        if (app === 'sonarr') await deps.arr.sonarr.monitorSeasons(existingId, seasons ?? 'all');
        await deps.arr[app].searchTitle(existingId, seasons && seasons !== 'all' ? seasons : undefined);
        const after = update(r.id, { state: 'searching', app_id: existingId, decided_by: who.name, searched_at: iso() });
        log(who, 'requests.adopt', r, { app, id: existingId, seasons, backup });
        return after;
      }
      const chosen = section ?? (await deps.classifyNew(app, found));
      if (chosen === null) {
        const after = update(r.id, { state: 'review', decided_by: who.name });
        log(who, 'requests.review', r, { reason: 'section needs a person' });
        return after;
      }
      const root = deps.defaultRoot(chosen);
      const [profiles, roots] = await Promise.all([deps.arr[app].qualityProfiles(), deps.arr[app].rootFolders()]);
      const profileId = profiles.find((p) => p.name === BRIGARR_PROFILE_NAME)?.id;
      if (profileId === undefined) throw new ConflictError(`The quality profile ${BRIGARR_PROFILE_NAME} is missing in ${APP_NAME[app]}; apply Quality first.`);
      if (!roots.some((x) => x.path === root)) throw new ConflictError(`That section's folder isn't a root folder in ${APP_NAME[app]} yet; apply Folders first.`);
      const backup = (await deps.arr[app].backup()).name;
      seasons = seasonsNow();
      const appId = await deps.arr[app].addRequested(found, { rootFolderPath: root, qualityProfileId: profileId, ...(app === 'sonarr' ? { seasons: seasons ?? 'all' } : {}) });
      if (section !== undefined && 'expiresAt' in who) deps.pinChosen?.(app, found, section, who as AdminSession);
      const after = update(r.id, { state: 'searching', app_id: appId, decided_by: who.name, searched_at: iso() });
      log(who, 'requests.add', r, { app, id: appId, section: chosen, root, seasons, backup });
      return after;
    } finally {
      release();
    }
  }

  /** Approve or decline, by an admin session or by a guest whose Owner/Admin role is re-read from Jellyfin. */
  async function decide(id: number, body: { approve: boolean; reason?: string; section?: TargetSection }, who: AdminSession | { jellyfinId: string }): Promise<AdminRequest> {
    let actor: { sub: string; name: string };
    if ('sub' in who) actor = { sub: who.sub, name: who.name };
    else {
      const role = await deps.people.roleOf(who.jellyfinId);
      if (role !== 'owner' && role !== 'admin') throw new BadRequestError('Only the owner or an admin can decide requests.');
      actor = { sub: `jellyfin:${who.jellyfinId}`, name: `jellyfin:${who.jellyfinId}` };
    }
    const r = get(id);
    if (r.state !== 'requested' && r.state !== 'review') throw new ConflictError('That request was already decided.');
    if (!body.approve) {
      const reason = (body.reason?.trim() ?? '').slice(0, 200);
      if (!reason) throw new BadRequestError('A decline needs a reason.');
      // Same lock as approving, so a decline can't land in the middle of an approve and be overwritten by it.
      const release = deps.lock.tryAcquire({ kind: 'requests', planKind: null, label: 'Declining a request' });
      if (!release) throw new ConflictError('Another change is still running.', deps.lock.holder());
      try {
        const now = get(id);
        if (now.state !== 'requested' && now.state !== 'review') throw new ConflictError('That request was already decided.');
        const after = update(now.id, { state: 'declined', reason, decided_by: actor.name });
        log(actor, 'requests.decline', now, { reason });
        return toAdmin(after);
      } finally {
        release();
      }
    }
    return toAdmin(await approve(r, body.section, actor));
  }

  /**
   * Phase 9: Seerr's history. One request per title (the earliest asker), everyone else a follower; re-running skips
   * every Seerr id already brought over. Writes only Brigarr's own tables; nothing here emails or alerts.
   */
  function importRows(rows: ImportedRequest[]): { created: number; followed: number; already: number } {
    const out = { created: 0, followed: 0, already: 0 };
    const done = db.prepare('SELECT 1 FROM seerr_imports WHERE seerr_id = ?');
    const mark = db.prepare('INSERT INTO seerr_imports (seerr_id, request_id, jellyfin_id) VALUES (?, ?, ?)');
    const announced = db.prepare('INSERT OR IGNORE INTO discord_posted (request_id, alert) VALUES (?, ?)');
    // Only other imported rows, and only with the same outcome (or both still open): a later ask never inherits an
    // earlier one's result, and Seerr people are never attached to requests made in Brigarr itself.
    const sameTitle = db.prepare('SELECT * FROM requests WHERE kind = ? AND tmdb_id = ? AND imported = 1 ORDER BY id');
    const fits = (a: RequestState, b: RequestState) => a === b || (OPEN_STATES.has(a) && OPEN_STATES.has(b));
    db.transaction(() => {
      for (const x of [...rows].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.seerrId - b.seerrId)) {
        if (done.get(x.seerrId)) { out.already++; continue; }
        const at = iso();
        const seasons = x.kind === 'show' ? x.seasons ?? 'all' : null;
        const have = (sameTitle.all(x.kind, x.tmdbId) as Row[]).find((r) => fits(r.state, x.state));
        if (!have) {
          // searched_at = now: the tracker's 6-hour re-search clock starts at the import, not at once for ~1,000 rows.
          const res = db.prepare(`INSERT INTO requests (guest_request_id, requester_id, requester_name, kind, tmdb_id, tvdb_id, title, year, seasons_json, state, app_id, created_at, updated_at, searched_at, seq, imported)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`)
            .run(randomUUID(), x.requester.jellyfinId, x.requester.name, x.kind, x.tmdbId, x.tvdbId, x.title, x.year,
              seasons === null ? null : JSON.stringify(seasons), x.state, x.appId, x.createdAt, at, at, nextSeq());
          mark.run(x.seerrId, Number(res.lastInsertRowid), x.requester.jellyfinId);
          // History, not news: a finished or declined import is never posted to Discord (live 2026-11-30: the bot
          // started announcing ~1,000 old requests). Waiting and in-progress ones alert as usual when they change.
          if (x.state === 'ready' || x.state === 'declined') announced.run(Number(res.lastInsertRowid), x.state);
          out.created++;
          continue;
        }
        const merged = have.seasons_json && seasons ? mergeSeasons(JSON.parse(have.seasons_json) as Seasons, seasons) : null;
        const isNew = have.requester_id !== x.requester.jellyfinId && !followers(have.id).some((f) => f.jellyfin_id === x.requester.jellyfinId);
        if (isNew) {
          db.prepare('INSERT INTO request_followers (request_id, jellyfin_id, name, guest_request_id) VALUES (?, ?, ?, ?)')
            .run(have.id, x.requester.jellyfinId, x.requester.name, randomUUID());
          out.followed++;
        } else {
          out.already++;
        }
        const seasonsChanged = merged !== null && JSON.stringify(merged) !== have.seasons_json;
        if (isNew || seasonsChanged) {
          db.prepare('UPDATE requests SET seasons_json = ?, updated_at = ?, seq = ? WHERE id = ?')
            .run(merged === null ? have.seasons_json : JSON.stringify(merged), at, nextSeq(), have.id);
        }
        mark.run(x.seerrId, have.id, x.requester.jellyfinId);
      }
    })();
    return out;
  }

  function changes(since: number): ChangesAnswer {
    const rows = db.prepare('SELECT * FROM requests WHERE seq > ? ORDER BY seq LIMIT 500').all(Math.max(0, since)) as Row[];
    const cursor = rows.length ? rows[rows.length - 1]!.seq : Math.max(0, since);
    return { changes: rows.map(changeOf), cursor };
  }

  function list(tab: 'waiting' | 'approved' | 'declined'): AdminRequest[] {
    const where = tab === 'waiting' ? "state IN ('requested', 'review')" : tab === 'declined' ? "state = 'declined'" : "state NOT IN ('requested', 'review', 'declined')";
    return (db.prepare(`SELECT * FROM requests WHERE ${where} ORDER BY created_at DESC LIMIT 500`).all() as Row[]).map(toAdmin);
  }

  function saveSettings(s: PersonSettings, who: { sub: string; name: string }): PersonSettings {
    const before = settingsFor(s.jellyfinId);
    db.prepare('INSERT INTO person_settings (jellyfin_id, json) VALUES (?, ?) ON CONFLICT(jellyfin_id) DO UPDATE SET json = excluded.json').run(s.jellyfinId, JSON.stringify(s));
    insertLog.run(iso(), who.sub, who.name, 'requests.settings', `person:${s.jellyfinId}`, JSON.stringify(before), JSON.stringify(s));
    return s;
  }

  const allSettings = (): PersonSettings[] => (db.prepare('SELECT json FROM person_settings').all() as { json: string }[]).map((r) => JSON.parse(r.json) as PersonSettings);

  /** For the tracker: requests it should keep an eye on. */
  const tracked = (): Row[] => db.prepare("SELECT * FROM requests WHERE state IN ('searching', 'downloading', 'checking', 'finding', 'partly', 'waiting-release')").all() as Row[];

  return { create, decide, changes, importRows, list, saveSettings, settingsFor, allSettings, tracked, update, get, waitingCount: () => (db.prepare("SELECT COUNT(*) AS n FROM requests WHERE state IN ('requested', 'review')").get() as { n: number }).n };
}

export type RequestService = ReturnType<typeof createRequestService>;
export type RequestRow = Row;
export type { Seasonless };
