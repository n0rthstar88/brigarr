import { parseBuildInfo } from '@brigarr/contracts';
import secureSession from '@fastify/secure-session';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import * as client from 'openid-client';
import type { AdminSession, AuthPlugin } from './auth-types';
import type { Config } from './config';
import type { Accounts } from './accounts';
import { SIGNIN_CSS, signInHtml } from './signin-page';

export type { AdminSession, AuthPlugin } from './auth-types';

const SESSION_HOURS = 12;
const LOGIN_MINUTES = 10;

/** The three openid-client calls we use, so tests can inject a fake. */
export interface OidcLike {
  buildAuthorizationUrl(params: { state: string; nonce: string; codeChallenge: string }): URL | Promise<URL>;
  authorizationCodeGrant(
    currentUrl: URL,
    checks: { pkceCodeVerifier: string; expectedState: string; expectedNonce: string },
  ): Promise<{ claims: Record<string, unknown>; accessToken: string }>;
  fetchUserInfo(accessToken: string, sub: string): Promise<Record<string, unknown>>;
}

interface LoginState {
  state: string;
  nonce: string;
  verifier: string;
  expiresAt: number;
  /** 8c: this login is the one automatic restart. */
  retry?: boolean;
  /** Polish: where to go after sign-in (checked by safeNext). */
  next?: string;
}

declare module '@fastify/secure-session' {
  interface SessionData {
    admin: AdminSession;
    login: LoginState;
    /** Setup wizard: password right, authenticator code still to come. */
    pending: { userId: number; next: string | null; expiresAt: number };
  }
}

/** Real Authentik adapter (discovery happens on first use). */
export function createOidc(config: Config): OidcLike {
  const o = config.oidc;
  if (!o) throw new Error('OIDC sign-in is not configured');
  let configuration: Promise<client.Configuration> | null = null;
  const conf = () =>
    (configuration ??= client.discovery(new URL(o.issuer), o.clientId, o.clientSecret));
  const confOrRetry = async () => {
    try {
      return await conf();
    } catch (e) {
      configuration = null; // try discovery again next time
      throw e;
    }
  };
  return {
    async buildAuthorizationUrl({ state, nonce, codeChallenge }) {
      return client.buildAuthorizationUrl(await confOrRetry(), {
        redirect_uri: o.redirectUrl,
        scope: 'openid profile email', // Authentik's profile scope carries the groups claim
        state,
        nonce,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
      });
    },
    async authorizationCodeGrant(currentUrl, checks) {
      const tokens = await client.authorizationCodeGrant(await confOrRetry(), currentUrl, checks);
      return { claims: (tokens.claims() ?? {}) as Record<string, unknown>, accessToken: tokens.access_token };
    },
    async fetchUserInfo(accessToken, sub) {
      return (await client.fetchUserInfo(await confOrRetry(), accessToken, sub)) as Record<string, unknown>;
    },
  };
}

function stringList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

/** A path inside Brigarr to come back to after sign-in: same site only (no `//host`, no scheme), never the auth routes. */
function safeNext(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 300 || !/^\/[A-Za-z0-9/_\-.?=&%]*$/.test(v) || v.startsWith('//') || v.startsWith('/auth/')) return null;
  return v;
}

/** A form post only counts from Brigarr's own page (stops another site signing you in or out). */
function sameSite(req: FastifyRequest): boolean {
  const origin = req.headers.origin;
  // With Referrer-Policy no-referrer (ours), browsers send Origin: null on form posts; then Sec-Fetch-Site decides.
  if (typeof origin === 'string' && origin !== 'null') {
    try { return new URL(origin).host === req.headers.host; } catch { return false; }
  }
  return req.headers['sec-fetch-site'] === 'same-origin';
}

export function createAuth(config: Config, oidc: OidcLike | null = config.oidc ? createOidc(config) : null, now: () => number = Date.now, accounts?: Accounts): AuthPlugin {
  // Setup wizard: Brigarr's own sign-in page whenever it has accounts (or no OIDC at all); otherwise straight to OIDC.
  const localFirst = () => !oidc || (!!accounts && accounts.count() > 0);
  const signinPath = () => (localFirst() ? '/auth/signin' : '/auth/login');

  function deny(req: FastifyRequest, reply: FastifyReply) {
    if (req.url.startsWith('/api/')) return reply.code(401).send({ error: 'sign-in required' });
    // Polish: a deep link (e.g. Discord's /settings/indexers) comes back to the same page after sign-in.
    const next = req.url === '/' ? null : safeNext(req.url);
    return reply.redirect(next ? `${signinPath()}?next=${encodeURIComponent(next)}` : signinPath());
  }

  async function register(app: FastifyInstance) {
    await app.register(secureSession, {
      key: config.sessionKey.subarray(0, 32),
      cookieName: 'brigarr_admin',
      cookie: { path: '/', httpOnly: true, secure: true, sameSite: 'lax', maxAge: SESSION_HOURS * 3600 },
    });

    app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 4096 }, (_req, body, done) => {
      done(null, Object.fromEntries(new URLSearchParams(String(body))));
    });

    const page = (reply: FastifyReply, code: number, v: Partial<Parameters<typeof signInHtml>[0]>) =>
      reply.code(code).type('text/html; charset=utf-8').header('cache-control', 'no-store')
        .send(signInHtml({ oidc: !!oidc, next: null, error: null, needCode: false, about: parseBuildInfo(null, { version: process.env.APP_VERSION ?? 'dev', repo: config.brigarrRepo }), ...v }));
    const startSession = (req: FastifyRequest, user: { id: number; username: string }) =>
      req.session.set('admin', { sub: `local:${user.id}`, name: user.username, groups: [config.adminGroup], expiresAt: now() + SESSION_HOURS * 3600_000 });

    app.get('/auth/methods', async () => ({ local: !!accounts && accounts.count() > 0, oidc: !!oidc }));
    app.get('/auth/signin.css', async (_req, reply) => reply.type('text/css').header('cache-control', 'max-age=3600').send(SIGNIN_CSS));
    app.get('/auth/signin', async (req, reply) => page(reply, 200, { next: safeNext((req.query as Record<string, unknown>).next) }));

    app.post('/auth/local', async (req, reply) => {
      if (!sameSite(req)) return reply.code(403).type('text/plain; charset=utf-8').send('Sign in from Brigarr’s own page.');
      if (!accounts) return reply.code(404).send({ error: 'not found' });
      const b = (req.body ?? {}) as Record<string, string | undefined>;
      const pending = req.session.get('pending');
      if (b.code !== undefined && pending && pending.expiresAt > now()) {
        const c = accounts.signInCode(pending.userId, b.code, req.ip);
        if (!c.ok) {
          req.log.info(`local sign-in: authenticator code ${c.reason}`);
          if (c.reason === 'locked') {
            req.session.set('pending', undefined); // start again with the password after the wait
            return page(reply, 429, { next: pending.next, error: 'Too many tries. Wait 15 minutes and try again.' });
          }
          return page(reply, 401, { needCode: true, next: pending.next, error: 'That code didn’t work. Try the newest one.' });
        }
        const user = accounts.get(pending.userId)!;
        req.session.set('pending', undefined);
        startSession(req, user);
        req.log.info(`local sign-in ok user=${user.username}`);
        return reply.code(303).redirect(pending.next ?? '/');
      }
      const next = safeNext(b.next);
      const r = accounts.verify(b.username ?? '', b.password ?? '', req.ip);
      if (!r.ok) {
        req.log.info(`local sign-in ${r.reason}`);
        return r.reason === 'locked'
          ? page(reply, 429, { next, error: 'Too many tries. Wait 15 minutes and try again.' })
          : page(reply, 401, { next, error: 'That name and password didn’t work.' });
      }
      if (r.user.totp) {
        req.session.set('pending', { userId: r.user.id, next, expiresAt: now() + 5 * 60_000 });
        return page(reply, 200, { needCode: true, next });
      }
      startSession(req, r.user);
      req.log.info(`local sign-in ok user=${r.user.username}`);
      return reply.code(303).redirect(next ?? '/');
    });

    if (oidc) {
    app.get('/auth/login', async (req, reply) => {
      const verifier = client.randomPKCECodeVerifier();
      const login: LoginState = {
        state: client.randomState(),
        nonce: client.randomNonce(),
        verifier,
        expiresAt: now() + LOGIN_MINUTES * 60_000,
        // 8c: set when Brigarr started this login over by itself, so a second failure shows the message (no loop).
        ...((req.query as Record<string, unknown>).retry === '1' ? { retry: true } : {}),
        ...(safeNext((req.query as Record<string, unknown>).next) ? { next: safeNext((req.query as Record<string, unknown>).next)! } : {}),
      };
      const codeChallenge = await client.calculatePKCECodeChallenge(verifier);
      req.session.set('login', login);
      const target = await oidc.buildAuthorizationUrl({ state: login.state, nonce: login.nonce, codeChallenge });
      return reply.redirect(target.href);
    });

    app.get('/auth/callback', async (req, reply) => {
      const login = req.session.get('login');
      const state = (req.query as Record<string, unknown>).state;
      req.session.set('login', undefined);
      if (!login || login.expiresAt < now() || typeof state !== 'string' || state !== login.state) {
        // 8c: an expired or mismatched login (e.g. finished hours after it started) starts over once by itself.
        // No login at all (cookie lost or blocked) or a second failure shows the message, so it can't loop.
        if (login && !login.retry) return reply.redirect(`/auth/login?retry=1${login.next ? `&next=${encodeURIComponent(login.next)}` : ''}`);
        return reply.code(400).type('text/plain').send('Sign-in expired or invalid. Try again.');
      }
      const currentUrl = new URL(req.url, config.oidc?.redirectUrl ?? config.adminUrl);
      let sub = '';
      let groups: string[] = [];
      let name = '';
      try {
        const { claims, accessToken } = await oidc.authorizationCodeGrant(currentUrl, {
          pkceCodeVerifier: login.verifier,
          expectedState: login.state,
          expectedNonce: login.nonce,
        });
        sub = String(claims.sub ?? '');
        groups = stringList(claims.groups);
        name = typeof claims.name === 'string' ? claims.name : '';
        if (groups.length === 0 && sub) {
          const info = await oidc.fetchUserInfo(accessToken, sub);
          groups = stringList(info.groups);
          if (!name && typeof info.name === 'string') name = info.name;
        }
      } catch (e) {
        req.log.warn({ err: e instanceof Error ? e.name : 'error' }, 'sign-in code exchange failed');
        return reply.code(400).type('text/plain').send('Sign-in expired or invalid. Try again.');
      }
      if (!sub || !groups.includes(config.adminGroup)) {
        req.session.delete();
        return reply.code(403).type('text/plain').send("This account isn't allowed to use Brigarr admin.");
      }
      req.session.set('admin', { sub, name: name || sub, groups, expiresAt: now() + SESSION_HOURS * 3600_000 });
      return reply.redirect(login.next ?? '/');
    });

    }

    app.post('/auth/logout', async (req) => {
      req.session.delete();
      return { ok: true };
    });

    app.get('/auth/signed-out', async (_req, reply) =>
      reply
        .type('text/html; charset=utf-8')
        .send('<!doctype html><meta charset="utf-8"><title>Brigarr</title><p>Signed out of Brigarr.</p><p><a href="' + signinPath() + '">Sign in again</a></p>'),
    );
  }

  async function requireAdmin(req: FastifyRequest, reply: FastifyReply) {
    const admin = req.session?.get('admin');
    if (!admin || admin.expiresAt <= now()) return deny(req, reply);
    if (!admin.groups.includes(config.adminGroup)) return reply.code(403).send({ error: 'not allowed' });
  }

  function currentAdmin(req: FastifyRequest): AdminSession | null {
    const admin = req.session?.get('admin');
    if (!admin || admin.expiresAt <= now() || !admin.groups.includes(config.adminGroup)) return null;
    return admin;
  }

  return { register, requireAdmin, currentAdmin };
}
