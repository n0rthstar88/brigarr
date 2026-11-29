import { clientIpOf } from './traffic';
import secureSession from '@fastify/secure-session';
import { PinBody, PinResetBody, SignInBody, type SessionInfo, type Viewer } from '@brigarr/contracts';
import type { GuestUser, SignInResult } from '@brigarr/clients';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { GuestDb } from './db';
import { roleFor } from './limits';

declare module '@fastify/secure-session' {
  interface SessionData {
    sid: string;
    /** This browser is locked in kids profile by that guest; only their PIN (or password) lifts it. */
    kidsLock: number;
  }
}

export interface GuestAuthDeps {
  db: GuestDb;
  jellyfin: { signIn(u: string, p: string): Promise<SignInResult>; user(id: string): Promise<GuestUser>; libraries(): Promise<{ id: string; name: string }[]> };
  cfg: { sessionKey: Buffer; ownerJellyfinId: string | null; kidsLibraries: string[] };
  now?: () => number;
}

const SESSION_DAYS = 30;
const ROLE_RECHECK_MS = 15 * 60_000;
const WINDOW_MS = 15 * 60_000;
/** Below Jellyfin's own lockout (3 wrong passwords disables a normal account), so Brigarr refuses first. */
const USER_LIMIT = 2;
const IP_LIMIT = 20;
const PIN_TRIES = 5;
const PIN_LOCK_MS = 15 * 60_000;
const COOKIE_DAYS = 400;

const BAD_LOGIN = "That username and password didn't work.";
const TOO_MANY = 'Too many tries. Wait a few minutes and try again.';
const JF_DOWN = "Jellyfin isn't answering, try again soon.";

interface SessionRow { id: string; guest_id: number; last_used_at: string; role_checked_at: string; kids_profile: number }
interface GuestRow { id: number; jellyfin_id: string; name: string; role: Viewer['role'] }
interface PinRow { guest_id: number; hash: string; salt: string; failed: number; locked_until: string | null }

const hashPin = (pin: string, salt: Buffer): Buffer => scryptSync(pin, salt, 32, { N: 16384, r: 8, p: 1 });

/**
 * Attempts per key within a window (in memory: one guest process). An attempt is counted *before* Jellyfin is asked, so
 * attempts sent at the same time can't all slip past; a successful (or unanswered) one is given back.
 */
function createLimiter(now: () => number) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  let calls = 0;
  const live = (key: string) => { const h = hits.get(key); return h && h.resetAt > now() ? h : undefined; };
  return {
    blocked(key: string, limit: number): boolean {
      return (live(key)?.count ?? 0) >= limit;
    },
    take(key: string): void {
      if (++calls % 200 === 0) for (const [k, h] of hits) if (h.resetAt <= now()) hits.delete(k);
      const h = live(key);
      if (h) h.count++;
      else hits.set(key, { count: 1, resetAt: now() + WINDOW_MS });
    },
    giveBack(key: string): void {
      const h = live(key);
      if (h && h.count > 0) h.count--;
    },
  };
}

export function createGuestAuth(deps: GuestAuthDeps) {
  const { db } = deps;
  const now = deps.now ?? Date.now;
  const iso = () => new Date(now()).toISOString();
  const limiter = createLimiter(now);
  const viewers = new WeakMap<FastifyRequest, Viewer | null>();

  const getSession = db.prepare('SELECT * FROM sessions WHERE id = ?');
  const getGuest = db.prepare('SELECT * FROM guests WHERE id = ?');
  const getPin = db.prepare('SELECT * FROM pins WHERE guest_id = ?');

  async function freshRole(jellyfinId: string): Promise<Viewer['role'] | 'disabled'> {
    const [user, libraries] = await Promise.all([deps.jellyfin.user(jellyfinId), deps.jellyfin.libraries()]);
    return roleFor(user, libraries, deps.cfg);
  }

  function lockOf(req: FastifyRequest): number | undefined {
    const l = req.session.get('kidsLock');
    return typeof l === 'number' ? l : undefined;
  }

  async function currentViewer(req: FastifyRequest): Promise<Viewer | null> {
    if (viewers.has(req)) return viewers.get(req)!;
    const v = await loadViewer(req);
    viewers.set(req, v);
    return v;
  }

  async function loadViewer(req: FastifyRequest): Promise<Viewer | null> {
    const sid = req.session.get('sid');
    if (typeof sid !== 'string') return null;
    const s = getSession.get(sid) as SessionRow | undefined;
    if (!s || now() - Date.parse(s.last_used_at) > SESSION_DAYS * 86_400_000) {
      if (s) db.prepare('DELETE FROM sessions WHERE id = ?').run(sid);
      return null;
    }
    const g = getGuest.get(s.guest_id) as GuestRow | undefined;
    if (!g) return null;
    let role = g.role;
    if (now() - Date.parse(s.role_checked_at) > ROLE_RECHECK_MS) {
      try {
        const r = await freshRole(g.jellyfin_id);
        if (r === 'disabled') {
          db.prepare('DELETE FROM sessions WHERE guest_id = ?').run(g.id);
          return null;
        }
        role = r;
        db.prepare('UPDATE guests SET role = ? WHERE id = ?').run(role, g.id);
        db.prepare('UPDATE sessions SET role_checked_at = ? WHERE id = ?').run(iso(), sid);
      } catch {
        // Jellyfin didn't answer: keep the role we have and try again next time.
      }
    }
    db.prepare('UPDATE sessions SET last_used_at = ? WHERE id = ?').run(iso(), sid);
    const kidsProfile = s.kids_profile === 1 || lockOf(req) !== undefined;
    return { guestId: g.id, jellyfinId: g.jellyfin_id, name: g.name, role, kidsProfile };
  }

  async function sessionInfo(req: FastifyRequest): Promise<SessionInfo> {
    const v = await currentViewer(req);
    const kidsLocked = lockOf(req) !== undefined;
    if (!v) return { signedIn: false, kidsLocked };
    const lock = lockOf(req);
    const owner = lock !== undefined ? (getGuest.get(lock) as GuestRow | undefined)?.name ?? null : null;
    return { signedIn: true, kidsLocked, viewer: v, pinSet: getPin.get(v.guestId) !== undefined, lockOwner: owner };
  }

  async function requireGuest(req: FastifyRequest, reply: FastifyReply) {
    if (!(await currentViewer(req))) return reply.code(401).send({ error: 'sign-in required' });
  }

  /** The PIN that guards this browser's kids profile: the lock owner's, else the signed-in guest's own. */
  function pinOwner(req: FastifyRequest, v: Viewer): number {
    return lockOf(req) ?? v.guestId;
  }

  function leaveKids(req: FastifyRequest): void {
    const sid = req.session.get('sid');
    if (typeof sid === 'string') db.prepare('UPDATE sessions SET kids_profile = 0 WHERE id = ?').run(sid);
    req.session.set('kidsLock', undefined);
    viewers.delete(req);
  }

  async function register(app: FastifyInstance) {
    await app.register(secureSession, {
      key: deps.cfg.sessionKey.subarray(0, 32),
      cookieName: 'brigarr_guest',
      cookie: { path: '/', httpOnly: true, secure: true, sameSite: 'strict', maxAge: COOKIE_DAYS * 86_400 },
    });
  }

  /** Jellyfin sign-in → guest row + session (shared by /api/signin and joining by invite). Limits are the caller's. */
  async function signInWith(req: FastifyRequest, username: string, password: string): Promise<
    { ok: true; session: SessionInfo } | { ok: false; status: number; error: string; disabled?: boolean }
  > {
    const r = await deps.jellyfin.signIn(username, password);
    if (!r.ok && r.reason === 'unreachable') return { ok: false, status: 503, error: JF_DOWN };
    if (!r.ok) return { ok: false, status: 401, error: BAD_LOGIN };
    let user: GuestUser;
    let role: Viewer['role'] | 'disabled';
    try {
      user = await deps.jellyfin.user(r.userId);
      role = roleFor(user, await deps.jellyfin.libraries(), deps.cfg);
    } catch {
      return { ok: false, status: 503, error: JF_DOWN };
    }
    if (role === 'disabled') return { ok: false, status: 401, error: BAD_LOGIN, disabled: true };
    db.prepare('INSERT INTO guests (jellyfin_id, name, role, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(jellyfin_id) DO UPDATE SET name = excluded.name, role = excluded.role')
      .run(user.id, user.name, role, iso());
    const g = db.prepare('SELECT * FROM guests WHERE jellyfin_id = ?').get(user.id) as GuestRow;
    const old = req.session.get('sid');
    if (typeof old === 'string') db.prepare('DELETE FROM sessions WHERE id = ?').run(old);
    const sid = randomBytes(32).toString('hex');
    db.prepare('INSERT INTO sessions (id, guest_id, created_at, last_used_at, role_checked_at, kids_profile) VALUES (?, ?, ?, ?, ?, ?)')
      .run(sid, g.id, iso(), iso(), iso(), lockOf(req) !== undefined ? 1 : 0);
    req.session.set('sid', sid);
    viewers.delete(req);
    return { ok: true, session: await sessionInfo(req) };
  }

  function routes(app: FastifyInstance) {
    app.get('/api/session', async (req) => sessionInfo(req));

    app.post('/api/signin', async (req, reply) => {
      const body = SignInBody.safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: 'Enter your username and password.' });
      const userKey = `user:${body.data.username.toLowerCase()}`;
      const ipKey = `ip:${clientIpOf(req)}`;
      if (limiter.blocked(userKey, USER_LIMIT) || limiter.blocked(ipKey, IP_LIMIT)) return reply.code(429).send({ error: TOO_MANY });
      limiter.take(userKey);
      limiter.take(ipKey);
      const giveBack = () => { limiter.giveBack(userKey); limiter.giveBack(ipKey); };
      const r = await signInWith(req, body.data.username, body.data.password);
      if (r.ok) { giveBack(); return r.session; }
      if (r.status === 503) giveBack();
      if (r.disabled) { giveBack(); limiter.take(userKey); limiter.take(ipKey); }
      return reply.code(r.status).send({ error: r.error });
    });

    app.post('/api/signout', async (req) => {
      const sid = req.session.get('sid');
      if (typeof sid === 'string') db.prepare('DELETE FROM sessions WHERE id = ?').run(sid);
      req.session.set('sid', undefined);
      viewers.delete(req);
      return { ok: true };
    });

    app.post('/api/signout-everywhere', { preHandler: requireGuest }, async (req) => {
      const v = (await currentViewer(req))!;
      db.prepare('DELETE FROM sessions WHERE guest_id = ?').run(v.guestId);
      req.session.set('sid', undefined);
      viewers.delete(req);
      return { ok: true };
    });

    app.post('/api/pin', { preHandler: requireGuest }, async (req, reply) => {
      const v = (await currentViewer(req))!;
      if (v.role === 'kid' || v.kidsProfile) return reply.code(403).send({ error: 'Not allowed here.' });
      const body = PinBody.safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: 'A PIN is 4 to 6 digits.' });
      if (getPin.get(v.guestId)) return reply.code(409).send({ error: 'A PIN is already set.' });
      const salt = randomBytes(16);
      db.prepare('INSERT INTO pins (guest_id, hash, salt, failed, locked_until) VALUES (?, ?, ?, 0, NULL)')
        .run(v.guestId, hashPin(body.data.pin, salt).toString('hex'), salt.toString('hex'));
      return { ok: true };
    });

    app.post('/api/kids-profile/on', { preHandler: requireGuest }, async (req, reply) => {
      const v = (await currentViewer(req))!;
      if (v.role === 'kid') return reply.code(403).send({ error: 'Not allowed here.' });
      if (v.kidsProfile) return { ok: true };
      if (!getPin.get(v.guestId)) return reply.code(409).send({ error: 'Set a PIN first.' });
      db.prepare('UPDATE sessions SET kids_profile = 1 WHERE id = ?').run(req.session.get('sid'));
      req.session.set('kidsLock', v.guestId);
      viewers.delete(req);
      return { ok: true };
    });

    app.post('/api/kids-profile/off', { preHandler: requireGuest }, async (req, reply) => {
      const v = (await currentViewer(req))!;
      const body = PinBody.safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: 'A PIN is 4 to 6 digits.' });
      const owner = pinOwner(req, v);
      const pin = getPin.get(owner) as PinRow | undefined;
      if (!pin) return reply.code(403).send({ error: "That PIN didn't work." });
      if (pin.locked_until && Date.parse(pin.locked_until) > now()) return reply.code(429).send({ error: 'Too many wrong PINs. Wait 15 minutes, or use Forgot PIN.' });
      const ok = timingSafeEqual(hashPin(body.data.pin, Buffer.from(pin.salt, 'hex')), Buffer.from(pin.hash, 'hex'));
      if (!ok) {
        const failed = pin.failed + 1;
        if (failed >= PIN_TRIES) db.prepare('UPDATE pins SET failed = 0, locked_until = ? WHERE guest_id = ?').run(new Date(now() + PIN_LOCK_MS).toISOString(), owner);
        else db.prepare('UPDATE pins SET failed = ?, locked_until = NULL WHERE guest_id = ?').run(failed, owner);
        return reply.code(403).send({ error: "That PIN didn't work." });
      }
      db.prepare('UPDATE pins SET failed = 0, locked_until = NULL WHERE guest_id = ?').run(owner);
      leaveKids(req);
      return { ok: true };
    });

    app.post('/api/pin/reset', { preHandler: requireGuest }, async (req, reply) => {
      const v = (await currentViewer(req))!;
      const body = PinResetBody.safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: 'Enter the password.' });
      const owner = getGuest.get(pinOwner(req, v)) as GuestRow | undefined;
      if (!owner) return reply.code(403).send({ error: BAD_LOGIN });
      const userKey = `user:${owner.name.toLowerCase()}`;
      if (limiter.blocked(userKey, USER_LIMIT)) return reply.code(429).send({ error: TOO_MANY });
      limiter.take(userKey);
      const r = await deps.jellyfin.signIn(owner.name, body.data.password);
      if (!r.ok && r.reason === 'unreachable') { limiter.giveBack(userKey); return reply.code(503).send({ error: JF_DOWN }); }
      if (!r.ok || r.userId !== owner.jellyfin_id) return reply.code(403).send({ error: `That isn't ${owner.name}'s password.` });
      limiter.giveBack(userKey);
      db.prepare('DELETE FROM pins WHERE guest_id = ?').run(owner.id);
      leaveKids(req);
      return { ok: true };
    });
  }

  return { register, routes, currentViewer, requireGuest, signInWith };
}

export type GuestAuth = ReturnType<typeof createGuestAuth>;
