import { DecideBody, InviteKind, JoinBody, NewRequest, ProgressQuery, type ChangesAnswer, type GuestProgress, type GuideInfo, type NewRequestAnswer, type TrafficSnapshot } from '@brigarr/contracts';
import { createHash, timingSafeEqual } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ConflictError } from './apply-service';
import { BadRequestError, NotFoundError } from './classification-service';

/**
 * The guest piece's only way into the admin: its own port, on a Docker network only the two share, with a shared token.
 * Request routes and (6d) invite routes; nothing else of the admin is reachable here. The admin never calls the guest.
 */
export interface InternalApiDeps {
  token: string;
  requests: {
    create(b: NewRequest): Promise<NewRequestAnswer>;
    decide(id: number, b: { approve: boolean; reason?: string }, who: { jellyfinId: string }): Promise<unknown>;
    changes(since: number): ChangesAnswer;
  };
  /** Phase 6d: joining by invite (the admin makes the Jellyfin user). */
  invites?: {
    check(code: string): { ok: true; kind: InviteKind } | { ok: false };
    accept(b: JoinBody): Promise<{ ok: true; username: string } | { ok: false; status: number; error: string }>;
    guideInfo(kind: InviteKind): Promise<GuideInfo>;
  };
  /** One line per sign-up result; never the code or the password. */
  log?: (line: string) => void;
  /** Phase 7c: the guest's traffic counters, every minute. */
  traffic?: (s: TrafficSnapshot) => void;
  /**
   * Setup wizard: the guest site's settings from the store. The one documented exception to "no key in an API answer":
   * this private network + token only, guest-only names, never logged.
   */
  guestSettings?: () => { ready: boolean; env: Record<string, string> } | null;
  /** Phase 8c: the admin's default theme, which the guest site uses for anyone who hasn't picked one. */
  look?: () => { defaultTheme: string };
  /** What a guest may see of a title on the server (read only, trimmed). */
  progress?: (kind: 'movie' | 'show', tmdbId: number) => Promise<GuestProgress | null>;
}

const TrafficBody = z.object({
  at: z.string().max(40),
  minutes: z.array(z.object({
    minute: z.string().max(20), requests: z.number().int().min(0), topIp: z.string().max(45).nullable(), topIpCount: z.number().int().min(0),
    nonUs: z.number().int().min(0), failedSignIns: z.number().int().min(0),
  })).max(60),
});

const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest();
const Id = z.coerce.number().int().min(1).max(1e9);
const Since = z.object({ since: z.coerce.number().int().min(0).default(0) });

export async function buildInternalApi(deps: InternalApiDeps): Promise<FastifyInstance> {
  const app = Fastify({ bodyLimit: 8192, logger: false });
  const want = sha(deps.token);
  app.addHook('onRequest', async (req, reply) => {
    const m = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '');
    const ok = timingSafeEqual(sha(m?.[1] ?? ''), want);
    if (!m || !ok) return reply.code(401).send({ error: 'unauthorized' });
  });
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof NotFoundError) return reply.code(404).send({ error: 'not found' });
    if (err instanceof ConflictError) return reply.code(409).send({ error: err.message });
    if (err instanceof BadRequestError) return reply.code(400).send({ error: err.message });
    const status = err.statusCode && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500;
    return reply.code(status).send({ error: status === 500 ? 'internal error' : 'bad request' });
  });

  app.post('/internal/requests', async (req, reply) => {
    const b = NewRequest.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'invalid request' });
    return deps.requests.create(b.data);
  });

  app.post('/internal/requests/:id/decide', async (req, reply) => {
    const id = Id.safeParse((req.params as { id: string }).id);
    const b = DecideBody.safeParse(req.body);
    if (!id.success || !b.success) return reply.code(400).send({ error: 'invalid request' });
    return deps.requests.decide(id.data, { approve: b.data.approve, ...(b.data.reason ? { reason: b.data.reason } : {}) }, { jellyfinId: b.data.by.jellyfinId });
  });

  app.get('/internal/requests/changes', async (req, reply) => {
    const q = Since.safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: 'invalid request' });
    return deps.requests.changes(q.data.since);
  });

  const CheckBody = z.object({ code: z.string().max(100) }).strict();
  const GuideQuery = z.object({ kind: InviteKind });

  app.post('/internal/invites/check', async (req, reply) => {
    if (!deps.invites) return reply.code(503).send({ error: 'invites not configured' });
    const b = CheckBody.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'invalid request' });
    return b.data.code.length < 20 ? { ok: false } : deps.invites.check(b.data.code);
  });

  app.post('/internal/invites/accept', async (req, reply) => {
    if (!deps.invites) return reply.code(503).send({ error: 'invites not configured' });
    const b = JoinBody.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'invalid request' });
    const r = await deps.invites.accept(b.data);
    deps.log?.(r.ok ? 'invite accepted' : `invite refused (${r.status})`);
    return r.ok ? r : reply.code(r.status).send({ error: r.error });
  });

  app.post('/internal/traffic', { bodyLimit: 32_768 }, async (req, reply) => {
    const b = TrafficBody.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'invalid request' });
    deps.traffic?.(b.data);
    return reply.code(204).send();
  });

  app.get('/internal/progress', async (req, reply) => {
    if (!deps.progress) return reply.code(503).send({ error: 'progress not configured' });
    const q = ProgressQuery.safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: 'invalid request' });
    try {
      return { progress: await deps.progress(q.data.kind, q.data.tmdbId) };
    } catch {
      return reply.code(502).send({ error: "Can't reach the library right now." });
    }
  });

  app.get('/internal/guide', async (req, reply) => {
    if (!deps.invites) return reply.code(503).send({ error: 'invites not configured' });
    const q = GuideQuery.safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: 'invalid request' });
    return deps.invites.guideInfo(q.data.kind);
  });

  app.get('/internal/guest-settings', async (_req, reply) => {
    const answer = deps.guestSettings?.() ?? null;
    // null: this install keeps the guest's settings in the guest's own environment (env-only, or upgraded from 0.15).
    if (!answer) return reply.code(404).send({ error: 'not here' });
    return answer;
  });

  app.get('/internal/look', async (_req, reply) => {
    if (!deps.look) return reply.code(503).send({ error: 'look not configured' });
    return deps.look();
  });

  return app;
}

/** Store name → the guest's env name, for the names the guest site reads. */
const GUEST_NAMES: Record<string, string> = {
  JELLYFIN_URL: 'JELLYFIN_URL', JELLYFIN_API_KEY: 'JELLYFIN_API_KEY', PUBLIC_JELLYFIN_URL: 'PUBLIC_JELLYFIN_URL', TMDB_TOKEN: 'TMDB_TOKEN',
  OWNER_JELLYFIN_ID: 'OWNER_JELLYFIN_ID', KIDS_LIBRARIES: 'KIDS_LIBRARIES', GUEST_SITE_URL: 'GUEST_SITE_URL',
  TRUST_PROXY: 'TRUST_PROXY', CF_TUNNEL_FROM: 'CF_TUNNEL_FROM', SMTP_USER: 'SMTP_USER', SMTP_PASSWORD: 'SMTP_PASSWORD', SMTP_FROM: 'MAIL_FROM',
};

/** The guest site's settings out of the store's values; ready = it can open (Jellyfin, its public address, TMDB). */
export function guestSettingsFrom(values: Record<string, string | undefined>): { ready: boolean; env: Record<string, string> } {
  const env: Record<string, string> = {};
  for (const [from, to] of Object.entries(GUEST_NAMES)) { const v = values[from]; if (v) env[to] = v; }
  // Emails set up in the wizard go to anyone who asked for them (the 6b test allow-list is for test installs).
  if (env.SMTP_USER) env.EMAIL_ALLOW_ALL = '1';
  return { ready: !!(env.JELLYFIN_URL && env.JELLYFIN_API_KEY && env.PUBLIC_JELLYFIN_URL && env.TMDB_TOKEN), env };
}

/**
 * What the guest gets: the wizard's guest step done → the admin's values; an install upgraded from 0.15 (its guest
 * settings live in the guest's own environment) → null (404, the guest keeps its env); a fresh install before step 8 →
 * not ready (the "being set up" page).
 */
export function guestSettingsAnswer(values: Record<string, string | undefined>): { ready: boolean; env: Record<string, string> } | null {
  if (values.GUEST_STEP_DONE === '1') return guestSettingsFrom(values);
  if (values.WIZARD_DONE === '1') return null;
  return { ready: false, env: {} };
}
