import { randomBytes } from 'node:crypto';
import type { FastifyInstance, preHandlerAsyncHookHandler } from 'fastify';
import { z } from 'zod';
import type { Accounts } from './accounts';
import type { AdminSession } from './auth-types';
import type { Store } from './store';
import { newSecret, otpauthUrl, verify as verifyCode } from './totp';

/** Setup wizard: Settings → Sign-in (admin accounts, your authenticator, single sign-on). */

const PENDING_MS = 10 * 60_000;

/** Default check that a sign-on provider answers: its discovery document. */
export async function discoverIssuer(issuer: string): Promise<void> {
  const base = issuer.endsWith('/') ? issuer : `${issuer}/`;
  const res = await fetch(new URL('.well-known/openid-configuration', base), { redirect: 'error', signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const doc = (await res.json()) as { issuer?: unknown };
  if (typeof doc.issuer !== 'string') throw new Error('not a discovery document');
}

export function registerSignInRoutes(app: FastifyInstance, deps: {
  accounts: Accounts; store: Store; admin: { preHandler: preHandlerAsyncHookHandler };
  current(req: unknown): AdminSession | null; discover?: (issuer: string) => Promise<void>; restart(): void;
}): void {
  const { accounts, store, admin } = deps;
  const pending = new Map<string, { userId: number; secret: string; until: number }>();
  const localId = (req: unknown): number | null => {
    const m = /^local:(\d+)$/.exec(deps.current(req)?.sub ?? '');
    return m ? Number(m[1]) : null;
  };
  const who = (req: unknown) => { const a = deps.current(req); return { sub: a?.sub ?? 'unknown', name: a?.name ?? 'unknown' }; };

  app.get('/api/settings/accounts', admin, async (req) => ({
    accounts: accounts.list(), you: localId(req),
    oidc: store.get('OIDC_ISSUER') ? { issuer: store.get('OIDC_ISSUER'), clientId: store.get('OIDC_CLIENT_ID'), redirectUrl: store.get('OIDC_REDIRECT_URL') } : null,
  }));

  app.post('/api/settings/accounts', admin, async (req, reply) => {
    const b = z.object({ username: z.string().max(40), password: z.string().max(200) }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'Name and password, please.' });
    try {
      const u = accounts.create({ ...b.data, role: 'admin' });
      req.log.info(`admin account ${u.username} made by ${who(req).name}`);
      return u;
    } catch (e) {
      return reply.code(400).send({ error: e instanceof Error ? e.message : 'Could not make the account.' });
    }
  });

  app.post('/api/settings/accounts/totp/start', admin, async (req, reply) => {
    const id = localId(req);
    const user = id === null ? null : accounts.get(id);
    if (!user) return reply.code(409).send({ error: 'Authenticator codes are for Brigarr’s own accounts; your sign-on provider handles yours.' });
    const token = randomBytes(16).toString('base64url');
    const secret = newSecret();
    // Review minor: drop the ones nobody finished, so the list can't grow.
    for (const [k, v] of pending) if (v.until < Date.now()) pending.delete(k);
    pending.set(token, { userId: user.id, secret, until: Date.now() + PENDING_MS });
    return { token, otpauth: otpauthUrl(secret, user.username) };
  });

  app.post('/api/settings/accounts/totp/confirm', admin, async (req, reply) => {
    const b = z.object({ token: z.string().max(64), code: z.string().max(12) }).safeParse(req.body);
    const p = b.success ? pending.get(b.data.token) : undefined;
    if (!b.success || !p || p.until < Date.now() || p.userId !== localId(req)) return reply.code(409).send({ error: 'Start the authenticator setup again.' });
    if (!verifyCode(p.secret, b.data.code.trim(), Date.now() / 1000)) return reply.code(400).send({ error: 'That code didn’t work. Try the newest one from the app.' });
    pending.delete(b.data.token);
    return { recovery: accounts.setTotp(p.userId, p.secret) };
  });

  app.put('/api/settings/oidc', admin, async (req, reply) => {
    const b = z.object({ issuer: z.string().url().max(300), clientId: z.string().min(1).max(200), clientSecret: z.string().min(1).max(500), redirectUrl: z.string().url().max(300) }).strict().safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'Fill in all four, please.' });
    try { await (deps.discover ?? discoverIssuer)(b.data.issuer); } catch {
      return reply.code(400).send({ error: 'Couldn’t reach the sign-on provider at that address (its /.well-known/openid-configuration).' });
    }
    const w = who(req);
    store.set('OIDC_ISSUER', b.data.issuer, w); store.set('OIDC_CLIENT_ID', b.data.clientId, w);
    store.set('OIDC_CLIENT_SECRET', b.data.clientSecret, w); store.set('OIDC_REDIRECT_URL', b.data.redirectUrl, w);
    // Sign-in is built at start: restart to use it (Docker's restart policy brings Brigarr back).
    setTimeout(deps.restart, 10).unref();
    return { ok: true, restarting: true };
  });
}
