import { describe, expect, it } from 'vitest';
import { guestBootstrap, mergeGuestEnv, settingsFingerprint } from '../src/server/remote-settings';
import { buildNotReadyServer } from '../src/server/not-ready';

describe('guest settings from the admin (setup wizard)', () => {
  it('bootstrap needs the admin address and token (file or value)', () => {
    expect(guestBootstrap({})).toBeNull();
    expect(guestBootstrap({ ADMIN_API_URL: 'http://brigarr-admin:8793', GUEST_API_TOKEN: 't'.repeat(64) })).toEqual({ url: 'http://brigarr-admin:8793', token: 't'.repeat(64) });
  });

  it('the admin’s values win over the guest’s own environment; bootstrap names stay', () => {
    const env = mergeGuestEnv({ PORT: '8792', TMDB_TOKEN: 'old', GUEST_SESSION_KEY: 'k' }, { TMDB_TOKEN: 'new', PORT: '1' });
    expect(env).toMatchObject({ PORT: '8792', TMDB_TOKEN: 'new', GUEST_SESSION_KEY: 'k' });
  });

  it('a change in the admin’s values changes the fingerprint (the guest restarts on it)', () => {
    expect(settingsFingerprint({ a: '1' })).toBe(settingsFingerprint({ a: '1' }));
    expect(settingsFingerprint({ a: '1' })).not.toBe(settingsFingerprint({ a: '2' }));
  });

  it('not ready: the "being set up" page, health answers', async () => {
    const app = await buildNotReadyServer({ version: '0.16.0' });
    const page = await app.inject({ method: 'GET', url: '/' });
    expect(page.statusCode).toBe(503);
    expect(page.body).toContain('This site is being set up');
    expect((await app.inject({ method: 'GET', url: '/api/health' })).json()).toEqual({ ok: true, version: '0.16.0', ready: false });
  });
});

import { loadGuestSettings } from '../src/server/remote-settings';

describe('loadGuestSettings', () => {
  const remote = (r: { ready: boolean; env: Record<string, string> } | Error) => ({ guestSettings: async () => { if (r instanceof Error) throw r; return r; } });

  it('an env-only admin (404) keeps the guest’s own 0.15 environment', async () => {
    const r = await loadGuestSettings({ TMDB_TOKEN: 'mine' }, remote(Object.assign(new Error('not here'), { status: 404 })));
    expect(r).toMatchObject({ env: { TMDB_TOKEN: 'mine' }, watch: null });
  });

  it('not ready → the "being set up" page; the admin not answering and no usable own settings → the same page', async () => {
    expect(await loadGuestSettings({}, remote({ ready: false, env: {} }))).toBe('not-ready');
    expect(await loadGuestSettings({}, remote(new Error('down')), { tries: 2, sleep: async () => {}, usable: () => false })).toBe('not-ready');
  });

  it('review I4: the admin still starting → retries, then the guest’s own settings if they work (0.15 behaviour)', async () => {
    let calls = 0;
    const down = { guestSettings: async () => { calls++; throw new Error('ECONNREFUSED'); } };
    const waits: number[] = [];
    const r = await loadGuestSettings({ TMDB_TOKEN: 'mine' }, down, { tries: 3, sleep: async (ms) => { waits.push(ms); }, usable: (e) => e.TMDB_TOKEN === 'mine' });
    expect(calls).toBe(3);
    expect(waits).toEqual([2000, 4000]);
    if (r === 'not-ready') throw new Error('expected the own settings');
    expect(r.env.TMDB_TOKEN).toBe('mine');
    expect(await r.watch!()).toBeNull(); // admin still down: keep going
    const back = await loadGuestSettings({ TMDB_TOKEN: 'mine' }, down, { tries: 1, sleep: async () => {}, usable: () => true });
    if (back === 'not-ready') throw new Error('x');
    let up = false;
    const flaky = { guestSettings: async () => { if (!up) throw new Error('down'); return { ready: true, env: { TMDB_TOKEN: 'admin' } }; } };
    const r2 = await loadGuestSettings({ TMDB_TOKEN: 'mine' }, flaky, { tries: 1, sleep: async () => {}, usable: () => true });
    if (r2 === 'not-ready') throw new Error('x');
    up = true;
    expect(await r2.watch!()).toBe('admin answers'); // restart to take the admin's settings
  });

  it('a first try that works needs no wait', async () => {
    const waits: number[] = [];
    await loadGuestSettings({}, remote({ ready: true, env: {} }), { tries: 3, sleep: async (ms) => { waits.push(ms); }, usable: () => true });
    expect(waits).toEqual([]);
  });

  it('ready: the admin’s values, and watch reports a change', async () => {
    let env = { TMDB_TOKEN: 'one' };
    const api = { guestSettings: async () => ({ ready: true, env }) };
    const r = await loadGuestSettings({ PORT: '8792' }, api);
    if (r === 'not-ready') throw new Error('expected ready');
    expect(r.env).toMatchObject({ PORT: '8792', TMDB_TOKEN: 'one' });
    expect(await r.watch!()).toBeNull();
    env = { TMDB_TOKEN: 'two' };
    expect(await r.watch!()).toBe('changed');
  });
});
