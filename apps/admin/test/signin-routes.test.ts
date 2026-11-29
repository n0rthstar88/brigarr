import Fastify from 'fastify';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createAccounts } from '../src/server/accounts';
import { openDb } from '../src/server/db';
import { registerSignInRoutes } from '../src/server/signin-routes';
import { openStore, type Store } from '../src/server/store';
import { codeAt } from '../src/server/totp';

async function world(sub = 'local:1', discover: (issuer: string) => Promise<void> = async () => {}) {
  const dir = mkdtempSync(join(tmpdir(), 'brigarr-sr-'));
  const key = join(dir, 'k'); writeFileSync(key, randomBytes(32)); chmodSync(key, 0o600);
  const db = openDb(':memory:');
  const store = openStore(db, key) as Store;
  const accounts = createAccounts({ db, store });
  accounts.create({ username: 'owner', password: 'correct horse battery', role: 'owner' });
  const app = Fastify();
  let restarted = false;
  registerSignInRoutes(app, { accounts, store, admin: { preHandler: async () => {} }, current: () => ({ sub, name: 'owner', groups: [], expiresAt: 0 }), discover, restart: () => { restarted = true; } });
  return { app, accounts, store, restarted: () => restarted };
}

describe('Settings → Sign-in routes', () => {
  it('lists accounts and adds an admin (same password rule as the owner)', async () => {
    const w = await world();
    expect((await w.app.inject({ method: 'POST', url: '/api/settings/accounts', payload: { username: 'second', password: 'short' } })).json()).toEqual({ error: 'The password needs at least 10 characters.' });
    expect((await w.app.inject({ method: 'POST', url: '/api/settings/accounts', payload: { username: 'second', password: 'another long pw' } })).statusCode).toBe(200);
    expect((await w.app.inject({ method: 'GET', url: '/api/settings/accounts' })).json()).toEqual({
      accounts: [{ id: 1, username: 'owner', role: 'owner', totp: false }, { id: 2, username: 'second', role: 'admin', totp: false }], you: 1, oidc: null,
    });
  });

  it('turns the authenticator on for yourself: QR link, then one right code, recovery codes once', async () => {
    const w = await world();
    const start = await w.app.inject({ method: 'POST', url: '/api/settings/accounts/totp/start' });
    const { otpauth, token } = start.json() as { otpauth: string; token: string };
    const secret = /secret=([A-Z2-7]+)/.exec(otpauth)![1]!;
    expect((await w.app.inject({ method: 'POST', url: '/api/settings/accounts/totp/confirm', payload: { token, code: '000000' } })).statusCode).toBe(400);
    const ok = await w.app.inject({ method: 'POST', url: '/api/settings/accounts/totp/confirm', payload: { token, code: codeAt(secret, Date.now() / 1000) } });
    expect((ok.json() as { recovery: string[] }).recovery).toHaveLength(8);
    expect(w.accounts.list()[0]!.totp).toBe(true);
  });

  it('single sign-on admins have no Brigarr password, so no authenticator here', async () => {
    const w = await world('authentik-sub-123');
    const r = await w.app.inject({ method: 'POST', url: '/api/settings/accounts/totp/start' });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: 'Authenticator codes are for Brigarr’s own accounts; your sign-on provider handles yours.' });
  });

  it('OIDC save needs a provider that answers, keeps the secret out of answers, then restarts', async () => {
    const bad = await world('local:1', async () => { throw new Error('nope'); });
    const body = { issuer: 'https://sso.example/application/o/brigarr/', clientId: 'brigarr', clientSecret: 'super-secret-oidc', redirectUrl: 'https://192.0.2.5:8790/auth/callback' };
    const r = await bad.app.inject({ method: 'PUT', url: '/api/settings/oidc', payload: body });
    expect(r.statusCode).toBe(400);
    expect(r.json()).toEqual({ error: 'Couldn’t reach the sign-on provider at that address (its /.well-known/openid-configuration).' });
    const good = await world();
    const ok = await good.app.inject({ method: 'PUT', url: '/api/settings/oidc', payload: body });
    expect(ok.json()).toEqual({ ok: true, restarting: true });
    expect(ok.body).not.toContain('super-secret-oidc');
    expect(good.store.get('OIDC_CLIENT_SECRET')).toBe('super-secret-oidc');
    await new Promise((res) => setTimeout(res, 20));
    expect(good.restarted()).toBe(true);
    expect((await good.app.inject({ method: 'GET', url: '/api/settings/accounts' })).json().oidc).toEqual({ issuer: body.issuer, clientId: 'brigarr', redirectUrl: body.redirectUrl });
  });
});
