import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { createAuth, type OidcLike } from '../src/server/auth';
import { loadConfig } from '../src/server/config';
import { goodEnv } from './helpers';

const config = loadConfig(goodEnv());

function fakeOidc(claims: Record<string, unknown>): OidcLike & { lastState?: string } {
  const fake: OidcLike & { lastState?: string } = {
    buildAuthorizationUrl(params) {
      fake.lastState = params.state;
      return new URL(`https://auth.example.test/authorize?state=${params.state}&code_challenge=${params.codeChallenge}`);
    },
    async authorizationCodeGrant() {
      return { claims: { sub: 'u1', name: 'James', ...claims }, accessToken: 'at' };
    },
    async fetchUserInfo() {
      return {};
    },
  };
  return fake;
}

async function setup(claims: Record<string, unknown>, clock = { t: Date.parse('2026-11-22T12:00:00Z') }) {
  const oidc = fakeOidc(claims);
  const auth = createAuth(config, oidc, () => clock.t);
  const app = Fastify();
  await auth.register(app);
  app.get('/api/library', { preHandler: auth.requireAdmin }, async () => ({ ok: true }));
  app.get('/', { preHandler: auth.requireAdmin }, async () => 'home');
  app.get('/whoami', async (req) => ({ admin: auth.currentAdmin(req) }));
  return { app, oidc, clock, auth };
}

function cookieOf(res: { headers: Record<string, unknown> }): string {
  const raw = res.headers['set-cookie'];
  const first = Array.isArray(raw) ? raw[0] : raw;
  return String(first ?? '').split(';')[0]!;
}

async function signIn(app: Awaited<ReturnType<typeof setup>>['app'], oidc: ReturnType<typeof fakeOidc>, state?: string) {
  const login = await app.inject({ method: 'GET', url: '/auth/login' });
  const loginCookie = cookieOf(login);
  return app.inject({
    method: 'GET',
    url: `/auth/callback?code=abc&state=${state ?? oidc.lastState}`,
    headers: { cookie: loginCookie },
  });
}

describe('admin sign-in', () => {
  it('redirects to Authentik with state and PKCE, keeping the verifier out of the URL', async () => {
    const { app } = await setup({ groups: ['brigarr-admins'] });
    const res = await app.inject({ method: 'GET', url: '/auth/login' });
    expect(res.statusCode).toBe(302);
    const location = String(res.headers.location);
    expect(location).toMatch(/^https:\/\/auth\.example\.test\/authorize\?state=.+&code_challenge=.+/);
    expect(location).not.toMatch(/verifier/i);
    const setCookie = String(res.headers['set-cookie']);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/Secure/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
  });

  it('signs in a member of the admin group', async () => {
    const { app, oidc } = await setup({ groups: ['brigarr-admins'] });
    const cb = await signIn(app, oidc);
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toBe('/');
    const res = await app.inject({ method: 'GET', url: '/api/library', headers: { cookie: cookieOf(cb) } });
    expect(res.statusCode).toBe(200);
  });

  it('refuses someone outside the admin group', async () => {
    const { app, oidc } = await setup({ groups: ['users'] });
    const cb = await signIn(app, oidc);
    expect(cb.statusCode).toBe(403);
    expect(cb.body).toContain("This account isn't allowed");
    const res = await app.inject({ method: 'GET', url: '/api/library', headers: { cookie: cookieOf(cb) } });
    expect(res.statusCode).toBe(401);
  });

  it('rejects a callback with the wrong state (never signs in; starts over once)', async () => {
    const { app, oidc } = await setup({ groups: ['brigarr-admins'] });
    const res = await signIn(app, oidc, 'forged');
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('/auth/login?retry=1');
    expect((await app.inject({ method: 'GET', url: '/whoami', headers: { cookie: cookieOf(res) } })).json().admin).toBeNull();
  });

  it('a signed-out page visit comes back to that page after sign-in (polish: Discord links)', async () => {
    const { app, oidc, auth } = await setup({ groups: ['brigarr-admins'] });
    app.get('/settings/:tab', { preHandler: auth.requireAdmin }, async () => 'x');
    expect((await app.inject({ method: 'GET', url: '/settings/indexers' })).headers.location).toBe('/auth/login?next=%2Fsettings%2Findexers');
    expect((await app.inject({ method: 'GET', url: '/' })).headers.location).toBe('/auth/login');
    const login = await app.inject({ method: 'GET', url: '/auth/login?next=%2Fsettings%2Findexers' });
    const cb = await app.inject({ method: 'GET', url: `/auth/callback?code=abc&state=${oidc.lastState}`, headers: { cookie: cookieOf(login) } });
    expect(cb.headers.location).toBe('/settings/indexers');
  });

  it('next only ever points inside Brigarr', async () => {
    const { app, oidc } = await setup({ groups: ['brigarr-admins'] });
    for (const bad of ['//evil.test/x', 'https://evil.test', '/\\evil.test', 'settings', '/auth/logout']) {
      const login = await app.inject({ method: 'GET', url: `/auth/login?next=${encodeURIComponent(bad)}` });
      const cb = await app.inject({ method: 'GET', url: `/auth/callback?code=abc&state=${oidc.lastState}`, headers: { cookie: cookieOf(login) } });
      expect(cb.headers.location, bad).toBe('/');
    }
  });

  it('the automatic restart keeps where you were going', async () => {
    const { app, oidc, clock } = await setup({ groups: ['brigarr-admins'] });
    const login = await app.inject({ method: 'GET', url: '/auth/login?next=%2Fsettings%2Findexers' });
    clock.t += 11 * 60_000;
    const first = await app.inject({ method: 'GET', url: `/auth/callback?code=abc&state=${oidc.lastState}`, headers: { cookie: cookieOf(login) } });
    expect(first.headers.location).toBe('/auth/login?retry=1&next=%2Fsettings%2Findexers');
  });

  it('expired sign-in restarts once, then shows the message', async () => {
    const { app, oidc, clock } = await setup({ groups: ['brigarr-admins'] });
    const login = await app.inject({ method: 'GET', url: '/auth/login' });
    clock.t += 11 * 60_000; // finished after the 10-minute window (8b live run)
    const first = await app.inject({ method: 'GET', url: `/auth/callback?code=abc&state=${oidc.lastState}`, headers: { cookie: cookieOf(login) } });
    expect(first.statusCode).toBe(302);
    expect(first.headers.location).toBe('/auth/login?retry=1');
    // The retry login is fresh: finishing it in time signs in.
    const retry = await app.inject({ method: 'GET', url: '/auth/login?retry=1', headers: { cookie: cookieOf(first) } });
    expect(retry.statusCode).toBe(302);
    const ok = await app.inject({ method: 'GET', url: `/auth/callback?code=abc&state=${oidc.lastState}`, headers: { cookie: cookieOf(retry) } });
    expect(ok.statusCode).toBe(302);
    expect(ok.headers.location).toBe('/');
    // A retry that fails again shows the message instead of looping.
    const retry2 = await app.inject({ method: 'GET', url: '/auth/login?retry=1' });
    clock.t += 11 * 60_000;
    const again = await app.inject({ method: 'GET', url: `/auth/callback?code=abc&state=${oidc.lastState}`, headers: { cookie: cookieOf(retry2) } });
    expect(again.statusCode).toBe(400);
    expect(again.body).toContain('Sign-in expired or invalid. Try again.');
  });

  it('rejects a callback with no login in progress', async () => {
    const { app } = await setup({ groups: ['brigarr-admins'] });
    expect((await app.inject({ method: 'GET', url: '/auth/callback?code=abc&state=x' })).statusCode).toBe(400);
  });

  it('expires sessions after 12 hours', async () => {
    const { app, oidc, clock } = await setup({ groups: ['brigarr-admins'] });
    const cookie = cookieOf(await signIn(app, oidc));
    clock.t += 12 * 3600_000 + 1;
    expect((await app.inject({ method: 'GET', url: '/api/library', headers: { cookie } })).statusCode).toBe(401);
    const page = await app.inject({ method: 'GET', url: '/', headers: { cookie } });
    expect(page.statusCode).toBe(302);
    expect(page.headers.location).toBe('/auth/login');
  });

  it('signs out', async () => {
    const { app, oidc } = await setup({ groups: ['brigarr-admins'] });
    const cookie = cookieOf(await signIn(app, oidc));
    const out = await app.inject({ method: 'POST', url: '/auth/logout', headers: { cookie } });
    expect(out.statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/library', headers: { cookie: cookieOf(out) } })).statusCode).toBe(401);
  });

  it('accepts groups from userinfo when the token has none', async () => {
    const oidc = fakeOidc({});
    oidc.fetchUserInfo = async () => ({ groups: ['brigarr-admins'] });
    const auth = createAuth(config, oidc, () => Date.parse('2026-11-22T12:00:00Z'));
    const app = Fastify();
    await auth.register(app);
    expect((await signIn(app, oidc)).statusCode).toBe(302);
  });

  it('shows the friendly retry page when the code exchange fails, without upstream text', async () => {
    const oidc = fakeOidc({ groups: ['brigarr-admins'] });
    oidc.authorizationCodeGrant = async () => { throw new Error('boom upstream detail'); };
    const auth = createAuth(config, oidc, () => Date.parse('2026-11-22T12:00:00Z'));
    const app = Fastify();
    await auth.register(app);
    const res = await signIn(app, oidc);
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain('Sign-in expired or invalid. Try again.');
    expect(res.body).not.toContain('boom');
  });

  it('tells routes who is signed in', async () => {
    const { app, oidc } = await setup({ groups: ['brigarr-admins'] });
    const cb = await signIn(app, oidc);
    const me = await app.inject({ method: 'GET', url: '/whoami', headers: { cookie: cookieOf(cb) } });
    expect(me.json().admin).toMatchObject({ sub: 'u1', name: 'James' });
    expect((await app.inject({ method: 'GET', url: '/whoami' })).json().admin).toBeNull();
  });

  it('has a public signed-out page', async () => {
    const { app } = await setup({ groups: ['brigarr-admins'] });
    const res = await app.inject({ method: 'GET', url: '/auth/signed-out' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/html/);
    expect(res.body).toContain('Signed out of Brigarr.');
    expect(res.body).toContain('<a href="/auth/login">Sign in again</a>');
  });
});

// ---- Setup wizard: built-in accounts ----
import { chmodSync as chmodK, mkdtempSync as mkdtempK, writeFileSync as writeK } from 'node:fs';
import { randomBytes as rndK } from 'node:crypto';
import { tmpdir as tmpK } from 'node:os';
import { join as joinK } from 'node:path';
import { createAccounts } from '../src/server/accounts';
import { openDb as openDbK } from '../src/server/db';
import { openStore as openStoreK, type Store as StoreK } from '../src/server/store';
import { codeAt } from '../src/server/totp';

async function localSetup(o: { oidc?: boolean; totp?: boolean } = {}) {
  const dir = mkdtempK(joinK(tmpK(), 'brigarr-auth-'));
  const key = joinK(dir, 'k'); writeK(key, rndK(32)); chmodK(key, 0o600);
  const db = openDbK(':memory:');
  const store = openStoreK(db, key) as StoreK;
  const clock = { t: Date.parse('2026-11-22T12:00:00Z') };
  const accounts = createAccounts({ db, store, now: () => clock.t });
  const u = accounts.create({ username: 'owner', password: 'correct horse battery', role: 'owner' });
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  if (o.totp) accounts.setTotp(u.id, secret);
  const cfg = o.oidc === false ? { ...config, oidc: null } : config;
  const auth = createAuth(cfg, o.oidc === false ? null : fakeOidc({ groups: ['brigarr-admins'] }), () => clock.t, accounts);
  const app = Fastify();
  await auth.register(app);
  app.get('/api/library', { preHandler: auth.requireAdmin }, async () => ({ ok: true }));
  app.get('/settings/:tab', { preHandler: auth.requireAdmin }, async () => 'x');
  app.get('/whoami', async (req) => ({ admin: auth.currentAdmin(req) }));
  return { app, clock, secret };
}

const form = (fields: Record<string, string>, extra: Record<string, string> = {}) => ({
  method: 'POST' as const, url: '/auth/local', payload: new URLSearchParams(fields).toString(),
  headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://localhost', host: 'localhost', ...extra },
});

describe('built-in accounts sign-in', () => {
  it('local sign-in sets the same session shape as OIDC and goes to next', async () => {
    const { app } = await localSetup();
    const res = await app.inject(form({ username: 'owner', password: 'correct horse battery', next: '/settings/indexers' }));
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe('/settings/indexers');
    const me = (await app.inject({ method: 'GET', url: '/whoami', headers: { cookie: cookieOf(res) } })).json().admin;
    expect(me).toMatchObject({ sub: 'local:1', name: 'owner', groups: ['brigarr-admins'] });
  });

  it('wrong password re-shows the page with a plain message and no session', async () => {
    const { app } = await localSetup();
    const res = await app.inject(form({ username: 'owner', password: 'nope nope nope' }));
    expect(res.statusCode).toBe(401);
    expect(res.body).toContain('That name and password didn’t work.');
    expect(res.body).not.toContain('nope nope nope');
  });

  it('an account with an authenticator needs the code next', async () => {
    const { app, clock, secret } = await localSetup({ totp: true });
    const first = await app.inject(form({ username: 'owner', password: 'correct horse battery' }));
    expect(first.statusCode).toBe(200);
    expect(first.body).toContain('name="code"');
    expect((await app.inject({ method: 'GET', url: '/whoami', headers: { cookie: cookieOf(first) } })).json().admin).toBeNull();
    const second = await app.inject(form({ code: codeAt(secret, clock.t / 1000) }, { cookie: cookieOf(first) }));
    expect(second.statusCode).toBe(303);
    expect((await app.inject({ method: 'GET', url: '/whoami', headers: { cookie: cookieOf(second) } })).json().admin).toMatchObject({ sub: 'local:1' });
  });

  it('no OIDC: /auth/login is 404, methods say local only, a signed-out page goes to the sign-in page', async () => {
    const { app } = await localSetup({ oidc: false });
    expect((await app.inject({ method: 'GET', url: '/auth/login' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/auth/methods' })).json()).toEqual({ local: true, oidc: false });
    expect((await app.inject({ method: 'GET', url: '/settings/indexers' })).headers.location).toBe('/auth/signin?next=%2Fsettings%2Findexers');
    const page = await app.inject({ method: 'GET', url: '/auth/signin' });
    expect(page.body).toContain('name="password"');
    expect(page.body).not.toContain('href="/auth/login"');
  });

  it('OIDC on and a local owner: both offered', async () => {
    const { app } = await localSetup();
    expect((await app.inject({ method: 'GET', url: '/auth/methods' })).json()).toEqual({ local: true, oidc: true });
    expect((await app.inject({ method: 'GET', url: '/auth/signin' })).body).toContain('href="/auth/login"');
  });

  it('a real browser form (Origin: null because of no-referrer, Sec-Fetch-Site same-origin) is accepted', async () => {
    const { app } = await localSetup();
    const res = await app.inject(form({ username: 'owner', password: 'correct horse battery' }, { origin: 'null', 'sec-fetch-site': 'same-origin' }));
    expect(res.statusCode).toBe(303);
    const cross = await app.inject(form({ username: 'owner', password: 'correct horse battery' }, { origin: 'null', 'sec-fetch-site': 'cross-site' }));
    expect(cross.statusCode).toBe(403);
    expect(String(cross.headers['content-type'])).toContain('charset=utf-8');
  });

  it('a sign-in posted from another site is refused', async () => {
    const { app } = await localSetup();
    const res = await app.inject(form({ username: 'owner', password: 'correct horse battery' }, { origin: 'https://evil.test' }));
    expect(res.statusCode).toBe(403);
  });

  it('too many tries: 429 with a plain message', async () => {
    const { app } = await localSetup();
    for (let i = 0; i < 5; i++) await app.inject(form({ username: 'owner', password: 'bad password!!' }));
    const res = await app.inject(form({ username: 'owner', password: 'correct horse battery' }));
    expect(res.statusCode).toBe(429);
    expect(res.body).toContain('Too many tries. Wait 15 minutes and try again.');
  });
});
