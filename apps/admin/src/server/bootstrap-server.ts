import secureSession from '@fastify/secure-session';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { Accounts } from './accounts';
import type { Database } from './db';
import { registerSecurity } from './security';
import { useSetupCode } from './setup-link';
import type { Store } from './store';
import { newSecret, otpauthUrl, verify as verifyCode } from './totp';

/**
 * Setup wizard, bootstrap mode: Brigarr has no apps (or nobody who can sign in) yet. Only the setup routes answer, and
 * only to a browser that opened the one-time link. Steps 1 (owner) and 2 (apps) happen here; then Brigarr restarts into
 * the full app, where the wizard carries on.
 */

/** The one-time setup code is a credential: never in a log line. */
export const hideSetupCode = (url: string): string => url.replace(/([?&]code=)[^&]*/g, '$1<hidden>');

export type AppName = 'sonarr' | 'radarr' | 'prowlarr' | 'sabnzbd' | 'jellyfin' | 'seerr';
export interface AppInput { url: string; apiKey?: string; username?: string; password?: string }
export type AppTest = { ok: true; version: string | null } | { ok: false; message: string; hint?: string };

/** What the bootstrap server needs from the wizard (Task 6's createWizard implements it). */
export interface WizardAppsPort {
  test(app: AppName, input: AppInput): Promise<AppTest>;
  save(apps: Partial<Record<AppName, AppInput>>): Promise<void>;
  status(): { mode: 'bundled' | 'existing'; saved: AppName[] };
}

declare module '@fastify/secure-session' {
  interface SessionData { setup: { expiresAt: number }; setupTotp: { secret: string } }
}

const SETUP_HOURS = 2;
const NOT_DONE = 'Setup isn’t finished — open the setup link from the install output.';
const App = z.enum(['sonarr', 'radarr', 'prowlarr', 'sabnzbd', 'jellyfin', 'seerr']);
const Input = z.object({ url: z.string().url().max(300), apiKey: z.string().max(200).optional(), username: z.string().max(100).optional(), password: z.string().max(200).optional() }).strict();

export async function buildBootstrapServer(deps: {
  db: Database; store: Store; accounts: Accounts; wizard: WizardAppsPort; sessionKey: Buffer;
  webDir?: string; now?: () => number; exit?: () => void; https?: { key: Buffer; cert: Buffer };
}): Promise<FastifyInstance> {
  const now = deps.now ?? Date.now;
  // One instance type for http and https (Fastify's overloads differ only in the server type).
  // Review minor: the one-time setup code is in the address; it never goes into the request log.
  const logger = { serializers: { req: (r: { method: string; url: string }) => ({ method: r.method, url: hideSetupCode(r.url) }) } };
  const app = Fastify((deps.https ? { logger, https: deps.https } : { logger: false }) as Parameters<typeof Fastify>[0]) as unknown as FastifyInstance;
  registerSecurity(app);
  await app.register(secureSession, {
    key: deps.sessionKey.subarray(0, 32), cookieName: 'brigarr_setup',
    cookie: { path: '/', httpOnly: true, secure: true, sameSite: 'strict', maxAge: SETUP_HOURS * 3600 },
  });

  const inSetup = (req: FastifyRequest) => { const s = req.session.get('setup'); return !!s && s.expiresAt > now(); };
  const guard = { preHandler: async (req: FastifyRequest, reply: FastifyReply) => { if (!inSetup(req)) return reply.code(401).send({ error: 'Open the setup link again.' }); } };

  app.get('/api/health', async () => ({ ok: true, setup: true }));

  app.post('/api/setup/session', async (req, reply) => {
    const code = (req.body as { code?: unknown } | undefined)?.code;
    if (typeof code !== 'string' || !useSetupCode(deps.db, code, now())) return reply.code(401).send({ error: 'That setup link has been used or has expired. Print a new one with brigarr-install --setup-link.' });
    req.session.set('setup', { expiresAt: now() + SETUP_HOURS * 3600_000 });
    return { ok: true };
  });

  app.get('/api/setup/status', guard, async () => ({ owner: deps.accounts.count() > 0, ...deps.wizard.status() }));

  app.post('/api/setup/owner', guard, async (req, reply) => {
    if (deps.accounts.count() > 0) return reply.code(409).send({ error: 'The owner account already exists.' });
    const b = z.object({ username: z.string().max(40), password: z.string().max(200) }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'Name and password, please.' });
    try {
      const u = deps.accounts.create({ username: b.data.username, password: b.data.password, role: 'owner' });
      req.log.info(`setup: owner account made (${u.username})`);
      return { ok: true, username: u.username };
    } catch (e) {
      return reply.code(400).send({ error: e instanceof Error ? e.message : 'Could not make the account.' });
    }
  });

  // Optional authenticator for the owner: the secret waits in the setup session until one right code confirms it.
  const owner = () => deps.accounts.list().find((u) => u.role === 'owner') ?? null;
  app.post('/api/setup/totp/start', guard, async (req, reply) => {
    const o = owner();
    if (!o) return reply.code(409).send({ error: 'Make the owner account first.' });
    const secret = newSecret();
    req.session.set('setupTotp', { secret });
    return { otpauth: otpauthUrl(secret, o.username) };
  });
  app.post('/api/setup/totp/confirm', guard, async (req, reply) => {
    const o = owner();
    const pending = req.session.get('setupTotp');
    const code = (req.body as { code?: unknown } | undefined)?.code;
    if (!o || !pending) return reply.code(409).send({ error: 'Start the authenticator setup again.' });
    if (typeof code !== 'string' || !verifyCode(pending.secret, code.trim(), now() / 1000)) return reply.code(400).send({ error: 'That code didn’t work. Try the newest one from the app.' });
    req.session.set('setupTotp', undefined);
    return { recovery: deps.accounts.setTotp(o.id, pending.secret) };
  });

  app.post('/api/setup/apps/test', guard, async (req, reply) => {
    const b = z.object({ app: App, input: Input }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'bad request' });
    return deps.wizard.test(b.data.app, b.data.input);
  });

  app.post('/api/setup/apps/save', guard, async (req, reply) => {
    const b = z.object({ apps: z.record(App, Input) }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'bad request' });
    try { await deps.wizard.save(b.data.apps); } catch (e) { return reply.code(400).send({ error: e instanceof Error ? e.message : 'Could not save the apps.' }); }
    return { ok: true };
  });

  app.post('/api/setup/restart', guard, async (_req, reply) => {
    // Docker's restart policy brings Brigarr back with the saved settings.
    setTimeout(() => (deps.exit ?? (() => process.exit(0)))(), 10).unref();
    return reply.code(202).send({ restarting: true });
  });

  if (deps.webDir && existsSync(join(deps.webDir, 'index.html'))) {
    await app.register(fastifyStatic, { root: deps.webDir, prefix: '/', wildcard: false, index: false });
    app.get('/setup', async (_req, reply) => reply.sendFile('index.html'));
  }
  app.setNotFoundHandler((_req, reply) => reply.code(503).send({ error: NOT_DONE }));
  return app;
}
