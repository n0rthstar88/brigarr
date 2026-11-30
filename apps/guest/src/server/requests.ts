import { KID_RATINGS, isLimited, type ChangesAnswer, type GuestRequest, type GuestRequestBody, type NewRequest, type NewRequestAnswer, type RequestChange, type RequestState, type Seasons, type Viewer } from '@brigarr/contracts';
import { randomUUID } from 'node:crypto';
import type { GuestDb } from './db';

/**
 * Guest requests: stored here first (so nothing is lost while the admin piece is down), sent through an outbox, and kept
 * up to date from the admin's changes feed. Guests only ever see their own rows; Owner/Admin also see what waits.
 */

export class GuestError extends Error {
  constructor(readonly status: 400 | 403 | 404 | 409, message: string) { super(message); }
}

export interface AdminApi {
  create(b: NewRequest): Promise<NewRequestAnswer>;
  decide(id: number, b: { approve: boolean; reason?: string; by: { jellyfinId: string } }): Promise<unknown>;
  changes(since: number): Promise<ChangesAnswer>;
}

export interface GuestRequestsDeps {
  db: GuestDb;
  admin: AdminApi;
  catalog: {
    /** Title facts for a request, or null when this viewer may not see it (6a limits). */
    requestInfo(v: Viewer, kind: 'movie' | 'show', id: number): Promise<{ title: string; poster: string | null; available: boolean; rating: string | null } | null>;
    watchUrl(v: Viewer, kind: 'movie' | 'show', id: number): Promise<string | null>;
    /** Drop the remembered "what's in Jellyfin" answers (a request just became ready). */
    forgetVisible?(): void;
  };
  uuid?: () => string;
  now?: () => Date;
}

export interface Approval { adminId: number; kind: 'movie' | 'show'; tmdbId: number; title: string; seasons: Seasons | null; requester: string; state: RequestState }

interface Row {
  id: string; guest_id: number; jellyfin_id: string; name: string; limited: number; kind: 'movie' | 'show'; tmdb_id: number; title: string; poster: string | null;
  seasons_json: string | null; state: RequestState; progress: number | null; eta_sec: number | null; reason: string | null; admin_id: number | null; sent: number; imported: number; created_at: string; notified_state: string | null;
}

export function migrateGuestRequests(db: GuestDb): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS requests (
      id TEXT PRIMARY KEY,
      guest_id INTEGER NOT NULL,
      jellyfin_id TEXT NOT NULL,
      name TEXT NOT NULL,
      limited INTEGER NOT NULL,
      kind TEXT NOT NULL,
      tmdb_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      poster TEXT,
      seasons_json TEXT,
      state TEXT NOT NULL,
      progress REAL,
      eta_sec INTEGER,
      reason TEXT,
      admin_id INTEGER,
      sent INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      notified_state TEXT
    );
    CREATE INDEX IF NOT EXISTS requests_guest ON requests (guest_id);
    CREATE TABLE IF NOT EXISTS approvals (admin_id INTEGER PRIMARY KEY, json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  // Phase 9: rows brought over from Seerr.
  const cols = (db.prepare('PRAGMA table_info(requests)').all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes('imported')) db.exec('ALTER TABLE requests ADD COLUMN imported INTEGER NOT NULL DEFAULT 0');
}

const OPEN: ReadonlySet<RequestState> = new Set(['requested', 'approved', 'review', 'searching', 'downloading', 'checking', 'finding', 'partly', 'waiting-release']);

export function createGuestRequests(deps: GuestRequestsDeps) {
  const { db } = deps;
  migrateGuestRequests(db);
  const uuid = deps.uuid ?? randomUUID;
  const now = deps.now ?? (() => new Date());
  let sending: Promise<void> | null = null;

  const toGuest = async (v: Viewer, r: Row): Promise<GuestRequest> => ({
    id: r.id, kind: r.kind, tmdbId: r.tmdb_id, title: r.title, poster: r.poster, seasons: r.seasons_json ? (JSON.parse(r.seasons_json) as Seasons) : null,
    state: r.state, progress: r.progress, etaSec: r.eta_sec, reason: r.reason, createdAt: r.created_at,
    watchUrl: r.state === 'ready' || r.state === 'partly' ? await deps.catalog.watchUrl(v, r.kind, r.tmdb_id) : null,
  });

  async function create(v: Viewer, body: GuestRequestBody): Promise<GuestRequest> {
    const info = await deps.catalog.requestInfo(v, body.kind, body.tmdbId);
    if (!info) throw new GuestError(404, 'That title was not found.');
    if (isLimited(v) && (info.rating === null || !KID_RATINGS.has(info.rating))) throw new GuestError(403, "That title can't be requested on this account.");
    if (info.available) throw new GuestError(409, "That's already in the library.");
    const mine = db.prepare('SELECT state FROM requests WHERE guest_id = ? AND kind = ? AND tmdb_id = ?').all(v.guestId, body.kind, body.tmdbId) as { state: RequestState }[];
    if (mine.some((m) => OPEN.has(m.state))) throw new GuestError(409, "You've already asked for this.");
    const id = uuid();
    db.prepare(`INSERT INTO requests (id, guest_id, jellyfin_id, name, limited, kind, tmdb_id, title, poster, seasons_json, state, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'requested', ?)`)
      .run(id, v.guestId, v.jellyfinId, v.name, isLimited(v) ? 1 : 0, body.kind, body.tmdbId, info.title, info.poster, body.seasons !== undefined ? JSON.stringify(body.seasons) : null, now().toISOString());
    await sendPending();
    return toGuest(v, db.prepare('SELECT * FROM requests WHERE id = ?').get(id) as Row);
  }

  /** Sends every unsent request; one pass at a time. An unanswered admin leaves them for the next pass. */
  function sendPending(): Promise<void> {
    if (!sending) {
      sending = (async () => {
        const rows = db.prepare('SELECT * FROM requests WHERE sent = 0 ORDER BY created_at').all() as Row[];
        for (const r of rows) {
          let a: NewRequestAnswer;
          try {
            a = await deps.admin.create({
              guestRequestId: r.id, requester: { jellyfinId: r.jellyfin_id, name: r.name, limited: r.limited === 1 }, kind: r.kind, tmdbId: r.tmdb_id,
              ...(r.seasons_json ? { seasons: JSON.parse(r.seasons_json) as Seasons } : {}),
            });
          } catch (e) {
            const status = (e as { status?: unknown }).status;
            // The admin refused this one request outright (4xx): tell the guest and carry on with the others.
            if (typeof status === 'number' && status >= 400 && status < 500) {
              db.prepare("UPDATE requests SET sent = 1, state = 'declined', reason = ? WHERE id = ?").run("Brigarr couldn't take this request.", r.id);
              continue;
            }
            return; // The admin isn't answering: try again on the next pass.
          }
          if ('refused' in a) db.prepare("UPDATE requests SET sent = 1, state = 'declined', reason = ? WHERE id = ?").run(a.refused, r.id);
          else db.prepare('UPDATE requests SET sent = 1, admin_id = ?, state = ? WHERE id = ?').run(a.adminId, a.state, r.id);
        }
      })().finally(() => { sending = null; });
    }
    return sending;
  }

  /**
   * Phase 9: Seerr history this guest piece has never seen. The person may never have signed in here yet: their
   * guests row is made now (role filled in at their first sign-in). Already told about its current state, so no email.
   */
  function adoptImported(c: RequestChange): void {
    const people = [{ jellyfinId: c.requester.jellyfinId, name: c.requester.name, id: c.guestRequestId }, ...c.followers.map((f) => ({ jellyfinId: f.jellyfinId, name: f.name, id: f.guestRequestId }))];
    for (const p of people) {
      if (db.prepare('SELECT 1 FROM requests WHERE id = ?').get(p.id)) continue;
      db.prepare("INSERT INTO guests (jellyfin_id, name, role, created_at) VALUES (?, ?, 'member', ?) ON CONFLICT(jellyfin_id) DO NOTHING").run(p.jellyfinId, p.name, now().toISOString());
      const g = db.prepare('SELECT id FROM guests WHERE jellyfin_id = ?').get(p.jellyfinId) as { id: number };
      db.prepare(`INSERT INTO requests (id, guest_id, jellyfin_id, name, limited, kind, tmdb_id, title, poster, seasons_json, state, sent, imported, created_at, notified_state)
        VALUES (?, ?, ?, ?, 0, ?, ?, ?, NULL, ?, ?, 1, 1, ?, ?)`)
        .run(p.id, g.id, p.jellyfinId, p.name, c.kind, c.tmdbId, c.title, c.seasons === null ? null : JSON.stringify(c.seasons), c.state, c.createdAt, c.state);
    }
  }

  function apply(c: RequestChange): void {
    if (c.imported) adoptImported(c);
    const ids = [c.guestRequestId, ...c.followers.map((f) => f.guestRequestId)];
    db.prepare(`UPDATE requests SET state = ?, progress = ?, eta_sec = ?, reason = ?, admin_id = ?, sent = 1 WHERE id IN (${ids.map(() => '?').join(',')})`)
      .run(c.state, c.progress, c.etaSec, c.reason, c.adminId, ...ids);
    if (c.state === 'requested' || c.state === 'review') {
      const a: Approval = { adminId: c.adminId, kind: c.kind, tmdbId: c.tmdbId, title: c.title, seasons: c.seasons, requester: c.requester.name, state: c.state };
      db.prepare('INSERT INTO approvals (admin_id, json) VALUES (?, ?) ON CONFLICT(admin_id) DO UPDATE SET json = excluded.json').run(c.adminId, JSON.stringify(a));
    } else {
      db.prepare('DELETE FROM approvals WHERE admin_id = ?').run(c.adminId);
    }
  }

  /** Follows the admin's changes feed from the last cursor; returns the guest rows that changed state (for emails). */
  async function pollChanges(): Promise<void> {
    const cursor = Number((db.prepare("SELECT value FROM meta WHERE key = 'cursor'").get() as { value: string } | undefined)?.value ?? 0);
    let a: ChangesAnswer;
    try {
      a = await deps.admin.changes(cursor);
    } catch {
      return;
    }
    db.transaction(() => {
      for (const c of a.changes) apply(c);
      db.prepare("INSERT INTO meta (key, value) VALUES ('cursor', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(a.cursor));
    })();
    // Clean run: the title page said "Ready to watch" and "Not in the library yet" for up to 10 minutes after an import.
    if (a.changes.some((c) => c.state === 'ready' || c.state === 'partly')) deps.catalog.forgetVisible?.();
  }

  async function mine(v: Viewer): Promise<GuestRequest[]> {
    const rows = db.prepare('SELECT * FROM requests WHERE guest_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 200').all(v.guestId) as Row[];
    const shown: Row[] = [];
    for (const r of rows) {
      // Phase 9: imported history has no poster, and kid rules apply to it from day one (the catalog hides what a kid can't see).
      if (r.imported === 1 && (r.poster === null || isLimited(v))) {
        const info = await deps.catalog.requestInfo(v, r.kind, r.tmdb_id).catch(() => null);
        if (!info && isLimited(v)) continue;
        if (info?.poster && r.poster === null) {
          db.prepare('UPDATE requests SET poster = ? WHERE id = ?').run(info.poster, r.id);
          r.poster = info.poster;
        }
      }
      shown.push(r);
    }
    return Promise.all(shown.map((r) => toGuest(v, r)));
  }

  const canDecide = (v: Viewer) => (v.role === 'owner' || v.role === 'admin') && !v.kidsProfile;

  function approvals(v: Viewer): Approval[] {
    if (!canDecide(v)) return [];
    return (db.prepare('SELECT json FROM approvals ORDER BY admin_id').all() as { json: string }[]).map((r) => JSON.parse(r.json) as Approval);
  }

  async function decide(v: Viewer, adminId: number, body: { approve: boolean; reason?: string }): Promise<void> {
    if (!canDecide(v)) throw new GuestError(403, 'Only the owner or an admin can decide requests.');
    try {
      await deps.admin.decide(adminId, { approve: body.approve, ...(body.reason ? { reason: body.reason } : {}), by: { jellyfinId: v.jellyfinId } });
    } catch (e) {
      throw new GuestError(409, e instanceof Error ? e.message : "Brigarr's admin isn't answering right now.");
    }
    await pollChanges();
  }

  /** For emails: rows that reached ready or declined since they were last told. */
  function toNotify(): Row[] {
    return db.prepare("SELECT * FROM requests WHERE state IN ('ready', 'declined') AND (notified_state IS NULL OR notified_state != state)").all() as Row[];
  }
  const markNotified = (id: string, state: string) => db.prepare('UPDATE requests SET notified_state = ? WHERE id = ?').run(state, id);

  return { create, sendPending, pollChanges, mine, approvals, decide, toNotify, markNotified };
}

export type GuestRequests = ReturnType<typeof createGuestRequests>;
export type GuestRequestRow = Row;
