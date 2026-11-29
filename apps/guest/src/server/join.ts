import { clientIpOf } from './traffic';
import { checkPassword, checkUsername, INVALID_INVITE, JoinBody, type InviteKind, type SessionInfo } from '@brigarr/contracts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';

/**
 * Phase 6d: joining by invite (public). The guest never makes accounts: it checks the rules, hands the code, username and
 * password to the admin's internal API, then signs the person in with the normal Jellyfin sign-in.
 */
export interface JoinAdmin {
  inviteCheck(code: string): Promise<{ ok: true; kind: InviteKind } | { ok: false }>;
  inviteAccept(b: JoinBody): Promise<{ ok: true; username: string }>;
}
export type SignInWith = (req: FastifyRequest, username: string, password: string) =>
  Promise<{ ok: true; session: SessionInfo } | { ok: false; status: number; error: string }>;

const WINDOW_MS = 15 * 60_000;
const IP_LIMIT = 10;
const CODE_FAIL_LIMIT = 5;
const CANT_NOW = "Brigarr can't make accounts right now. Try again in a little while.";
const TOO_MANY = 'Too many tries. Wait a few minutes and try again.';
const CheckBody = z.object({ code: z.string().max(100) }).strict();

/** Invite links carry the code in the path: never write it to a log. */
export function maskJoinUrl(url: string): string {
  return url.replace(/^\/join\/[^/?#]+/, '/join/…');
}

function limiter(now: () => number) {
  const hits = new Map<string, { n: number; until: number }>();
  const live = (k: string) => { const h = hits.get(k); return h && h.until > now() ? h : undefined; };
  return {
    blocked: (k: string, limit: number) => (live(k)?.n ?? 0) >= limit,
    take(k: string) {
      if (hits.size > 5000) for (const [key, h] of hits) if (h.until <= now()) hits.delete(key);
      const h = live(k);
      if (h) h.n++;
      else hits.set(k, { n: 1, until: now() + WINDOW_MS });
    },
  };
}

export function registerJoin(app: FastifyInstance, deps: { admin: JoinAdmin; signInWith: SignInWith; now?: () => number }): void {
  const lim = limiter(deps.now ?? Date.now);
  const codeKey = (code: string) => `code:${code}`;
  const statusOf = (e: unknown) => (e as { status?: unknown }).status;

  app.post('/api/join/check', async (req, reply) => {
    const ip = `ip:${clientIpOf(req)}`;
    if (lim.blocked(ip, IP_LIMIT)) return reply.code(429).send({ error: TOO_MANY });
    lim.take(ip);
    const b = CheckBody.safeParse(req.body);
    if (!b.success || b.data.code.length < 20) return { ok: false, error: INVALID_INVITE };
    try {
      const r = await deps.admin.inviteCheck(b.data.code);
      return r.ok ? r : { ok: false, error: INVALID_INVITE };
    } catch {
      return reply.code(503).send({ error: CANT_NOW });
    }
  });

  app.post('/api/join', async (req, reply) => {
    const ip = `ip:${clientIpOf(req)}`;
    if (lim.blocked(ip, IP_LIMIT)) return reply.code(429).send({ error: TOO_MANY });
    const b = JoinBody.safeParse(req.body);
    if (!b.success) { lim.take(ip); return reply.code(400).send({ error: 'Fill in a username and a password.' }); }
    if (lim.blocked(codeKey(b.data.code), CODE_FAIL_LIMIT)) return reply.code(429).send({ error: TOO_MANY });
    lim.take(ip);
    const bad = checkUsername(b.data.username) ?? checkPassword(b.data.password, b.data.username);
    if (bad) return reply.code(400).send({ error: bad });
    try {
      await deps.admin.inviteAccept(b.data);
    } catch (e) {
      const s = statusOf(e);
      if (typeof s === 'number' && s >= 400 && s < 500) {
        lim.take(codeKey(b.data.code));
        return reply.code(s).send({ error: s === 410 ? INVALID_INVITE : (e as Error).message });
      }
      return reply.code(503).send({ error: CANT_NOW });
    }
    const r = await deps.signInWith(req, b.data.username, b.data.password);
    if (!r.ok) return reply.code(r.status).send({ error: 'Your account is ready, but signing in failed. Sign in with your new username and password.' });
    return { ...r.session, firstRun: true };
  });
}
