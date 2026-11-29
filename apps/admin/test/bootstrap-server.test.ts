import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createAccounts } from '../src/server/accounts';
import { buildBootstrapServer, type WizardAppsPort } from '../src/server/bootstrap-server';
import { openDb } from '../src/server/db';
import { issueSetupCode } from '../src/server/setup-link';
import { openStore, type Store } from '../src/server/store';
import { codeAt } from '../src/server/totp';

const H = { 'x-brigarr': '1' };

async function world() {
  const dir = mkdtempSync(join(tmpdir(), 'brigarr-boot-'));
  const key = join(dir, 'k'); writeFileSync(key, randomBytes(32)); chmodSync(key, 0o600);
  const db = openDb(':memory:');
  const store = openStore(db, key) as Store;
  const accounts = createAccounts({ db, store });
  const calls: string[] = [];
  const wizard: WizardAppsPort = {
    test: async (app) => { calls.push(`test:${app}`); return { ok: true, version: '1.0' }; },
    save: async () => { calls.push('save'); },
    status: () => ({ mode: 'existing', saved: [] }),
  };
  let exited = false;
  const app = await buildBootstrapServer({ db, store, accounts, wizard, sessionKey: randomBytes(32), exit: () => { exited = true; } });
  const code = issueSetupCode(db, Date.now());
  const session = async () => {
    const r = await app.inject({ method: 'POST', url: '/api/setup/session', headers: H, payload: { code } });
    const raw = r.headers['set-cookie'];
    return { status: r.statusCode, cookie: String(Array.isArray(raw) ? raw[0] : raw).split(';')[0]! };
  };
  return { app, accounts, calls, session, exited: () => exited, code };
}

describe('bootstrap (setup) server', () => {
  it('without the setup session every /api/setup route is 401', async () => {
    const w = await world();
    for (const [method, url] of [['GET', '/api/setup/status'], ['POST', '/api/setup/owner'], ['POST', '/api/setup/apps/test'], ['POST', '/api/setup/apps/save'], ['POST', '/api/setup/restart']] as const) {
      expect((await w.app.inject({ method, url, headers: H, payload: {} })).statusCode, url).toBe(401);
    }
  });

  it('the code opens a setup session once; a second browser with the same code is refused', async () => {
    const w = await world();
    expect((await w.session()).status).toBe(200);
    expect((await w.session()).status).toBe(401);
  });

  it('owner creation works once: a second POST is 409', async () => {
    const w = await world();
    const { cookie } = await w.session();
    const mk = () => w.app.inject({ method: 'POST', url: '/api/setup/owner', headers: { ...H, cookie }, payload: { username: 'owner', password: 'correct horse battery' } });
    expect((await mk()).statusCode).toBe(200);
    expect(w.accounts.count()).toBe(1);
    expect((await mk()).statusCode).toBe(409);
  });

  it('a short password is refused with its reason', async () => {
    const w = await world();
    const { cookie } = await w.session();
    const r = await w.app.inject({ method: 'POST', url: '/api/setup/owner', headers: { ...H, cookie }, payload: { username: 'owner', password: 'short' } });
    expect(r.statusCode).toBe(400);
    expect(r.json()).toEqual({ error: 'The password needs at least 10 characters.' });
  });

  it('authenticator: start gives a QR link, a right code turns it on and returns recovery codes once', async () => {
    const w = await world();
    const { cookie } = await w.session();
    await w.app.inject({ method: 'POST', url: '/api/setup/owner', headers: { ...H, cookie }, payload: { username: 'owner', password: 'correct horse battery' } });
    const start = (await w.app.inject({ method: 'POST', url: '/api/setup/totp/start', headers: { ...H, cookie } }));
    const cookie2 = String(start.headers['set-cookie'] ?? cookie).split(';')[0]!;
    const { otpauth } = start.json() as { otpauth: string };
    expect(otpauth).toMatch(/^otpauth:\/\/totp\/Brigarr:owner\?secret=[A-Z2-7]{32}&/);
    const secret = /secret=([A-Z2-7]+)/.exec(otpauth)![1]!;
    const bad = await w.app.inject({ method: 'POST', url: '/api/setup/totp/confirm', headers: { ...H, cookie: cookie2 }, payload: { code: '000000' } });
    expect(bad.statusCode).toBe(400);
    const ok = await w.app.inject({ method: 'POST', url: '/api/setup/totp/confirm', headers: { ...H, cookie: cookie2 }, payload: { code: codeAt(secret, Date.now() / 1000) } });
    expect((ok.json() as { recovery: string[] }).recovery).toHaveLength(8);
    expect(w.accounts.list()[0]!.totp).toBe(true);
  });

  it('apps test and save go to the wizard', async () => {
    const w = await world();
    const { cookie } = await w.session();
    expect((await w.app.inject({ method: 'POST', url: '/api/setup/apps/test', headers: { ...H, cookie }, payload: { app: 'sonarr', input: { url: 'http://192.0.2.10:8989', apiKey: 'k' } } })).json()).toEqual({ ok: true, version: '1.0' });
    expect((await w.app.inject({ method: 'POST', url: '/api/setup/apps/save', headers: { ...H, cookie }, payload: { apps: {} } })).statusCode).toBe(200);
    expect(w.calls).toEqual(['test:sonarr', 'save']);
  });

  it('non-setup paths answer 503 with the plain sentence; health answers', async () => {
    const w = await world();
    const r = await w.app.inject({ method: 'GET', url: '/api/library' });
    expect(r.statusCode).toBe(503);
    expect(r.json()).toEqual({ error: 'Setup isn’t finished — open the setup link from the install output.' });
    expect((await w.app.inject({ method: 'GET', url: '/api/health' })).json()).toMatchObject({ ok: true, setup: true });
  });

  it('restart answers 202, then exits so Docker starts Brigarr with the new settings', async () => {
    const w = await world();
    const { cookie } = await w.session();
    const r = await w.app.inject({ method: 'POST', url: '/api/setup/restart', headers: { ...H, cookie } });
    expect(r.statusCode).toBe(202);
    await new Promise((res) => setTimeout(res, 20));
    expect(w.exited()).toBe(true);
  });
});

describe('setup code in the log (review minor)', () => {
  it('is hidden in a logged address', async () => {
    const { hideSetupCode } = await import('../src/server/bootstrap-server');
    expect(hideSetupCode('/setup?code=ABCD-1234&x=1')).toBe('/setup?code=<hidden>&x=1');
    expect(hideSetupCode('/api/setup/status')).toBe('/api/setup/status');
  });
});
