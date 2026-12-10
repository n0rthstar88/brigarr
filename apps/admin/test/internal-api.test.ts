import { describe, expect, it } from 'vitest';
import { buildInternalApi, guestSettingsFrom } from '../src/server/internal-api';

const TOKEN = 'g'.repeat(64);
const body = { guestRequestId: '7379aba1-3001-4093-b308-a9d2a561e3ea', requester: { jellyfinId: 'u', name: 'n' }, kind: 'movie', tmdbId: 1 };

const GOOD = 'c'.repeat(43);
const logs: string[] = [];
async function api() {
  const calls: unknown[] = [];
  const app = await buildInternalApi({
    token: TOKEN,
    requests: {
      create: async (b) => { calls.push(['create', b]); return { adminId: 1, state: 'requested' }; },
      decide: async (id, b, who) => { calls.push(['decide', id, b, who]); return { id } as never; },
      changes: (since) => { calls.push(['changes', since]); return { changes: [], cursor: since }; },
    },
    invites: {
      check: (code) => { calls.push(['check', code]); return code === GOOD ? { ok: true, kind: 'kid' } : { ok: false }; },
      accept: async (b) => { calls.push(['accept', b.username]); return b.username === 'taken' ? { ok: false, status: 409, error: 'That name is taken, pick another.' } : { ok: true, username: b.username }; },
      guideInfo: async (kind) => ({ ownerName: 'Pat', houseRules: 'Be kind.', kind }),
    },
    log: (line) => logs.push(line),
    traffic: (snap) => { calls.push(['traffic', snap.minutes.length]); },
  });
  return { app, calls };
}
const auth = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };

describe('internal API', () => {
  it('refuses without the token', async () => {
    const { app, calls } = await api();
    for (const headers of [{}, { authorization: 'Bearer nope' }, { authorization: TOKEN }]) {
      expect((await app.inject({ method: 'GET', url: '/internal/requests/changes?since=0', headers })).statusCode).toBe(401);
    }
    expect(calls).toEqual([]);
  });

  it('only three routes', async () => {
    const { app } = await api();
    for (const [method, url] of [['GET', '/api/library'], ['GET', '/api/health'], ['POST', '/api/apply/quality'], ['GET', '/internal/requests']] as const) {
      expect((await app.inject({ method, url, headers: auth, ...(method === 'POST' ? { payload: '{}' } : {}) })).statusCode).toBe(404);
    }
    expect((await app.inject({ method: 'POST', url: '/internal/requests', headers: auth, payload: JSON.stringify(body) })).json()).toEqual({ adminId: 1, state: 'requested' });
    expect((await app.inject({ method: 'GET', url: '/internal/requests/changes?since=4', headers: auth })).json()).toEqual({ changes: [], cursor: 4 });
  });

  it('decide passes the guest as the decider and validates the body', async () => {
    const { app, calls } = await api();
    expect((await app.inject({ method: 'POST', url: '/internal/requests/3/decide', headers: auth, payload: JSON.stringify({ approve: false, by: { jellyfinId: 'u-j' } }) })).statusCode).toBe(400);
    await app.inject({ method: 'POST', url: '/internal/requests/3/decide', headers: auth, payload: JSON.stringify({ approve: true, by: { jellyfinId: 'u-j' } }) });
    expect(calls).toEqual([['decide', 3, { approve: true }, { jellyfinId: 'u-j' }]]);
  });

  it('body over 8 KB is 413; a bad request body is 400', async () => {
    const { app } = await api();
    expect((await app.inject({ method: 'POST', url: '/internal/requests', headers: auth, payload: JSON.stringify({ ...body, pad: 'x'.repeat(9000) }) })).statusCode).toBe(413);
    expect((await app.inject({ method: 'POST', url: '/internal/requests', headers: auth, payload: JSON.stringify({ ...body, kind: 'show' }) })).statusCode).toBe(400);
  });
});

describe('internal invite routes (phase 6d)', () => {
  it('invite routes need the token', async () => {
    const { app, calls } = await api();
    expect((await app.inject({ method: 'POST', url: '/internal/invites/check', headers: { 'content-type': 'application/json' }, payload: JSON.stringify({ code: GOOD }) })).statusCode).toBe(401);
    expect(calls).toEqual([]);
  });
  it('check, accept and guide', async () => {
    const { app } = await api();
    expect((await app.inject({ method: 'POST', url: '/internal/invites/check', headers: auth, payload: JSON.stringify({ code: GOOD }) })).json()).toEqual({ ok: true, kind: 'kid' });
    expect((await app.inject({ method: 'POST', url: '/internal/invites/check', headers: auth, payload: JSON.stringify({ code: 'short' }) })).json()).toEqual({ ok: false });
    const ok = await app.inject({ method: 'POST', url: '/internal/invites/accept', headers: auth, payload: JSON.stringify({ code: GOOD, username: 'sam', password: 'long enough pw' }) });
    expect(ok.json()).toEqual({ ok: true, username: 'sam' });
    const taken = await app.inject({ method: 'POST', url: '/internal/invites/accept', headers: auth, payload: JSON.stringify({ code: GOOD, username: 'taken', password: 'long enough pw' }) });
    expect(taken.statusCode).toBe(409);
    expect(taken.json()).toEqual({ error: 'That name is taken, pick another.' });
    expect((await app.inject({ method: 'GET', url: '/internal/guide?kind=kid', headers: auth })).json()).toEqual({ ownerName: 'Pat', houseRules: 'Be kind.', kind: 'kid' });
    expect((await app.inject({ method: 'GET', url: '/internal/guide?kind=boss', headers: auth })).statusCode).toBe(400);
  });
  it('accept body over 8 KB refused', async () => {
    const { app, calls } = await api();
    const r = await app.inject({ method: 'POST', url: '/internal/invites/accept', headers: auth, payload: JSON.stringify({ code: GOOD, username: 'sam', password: 'x'.repeat(9000) }) });
    expect(r.statusCode).toBe(413);
    expect(calls).toEqual([]);
  });
  it('the code never appears in a log line', async () => {
    const { app } = await api();
    logs.length = 0;
    await app.inject({ method: 'POST', url: '/internal/invites/accept', headers: auth, payload: JSON.stringify({ code: GOOD, username: 'sam', password: 'long enough pw' }) });
    await app.inject({ method: 'POST', url: '/internal/invites/check', headers: auth, payload: JSON.stringify({ code: GOOD }) });
    expect(logs.join('\n')).not.toContain(GOOD);
    expect(logs.join('\n')).not.toContain('long enough pw');
  });
  it('traffic push needs the token; too many minutes or too big refused (phase 7c)', async () => {
    const { app, calls } = await api();
    const minute = (i: number) => ({ minute: `2026-11-26T20:${String(i % 60).padStart(2, '0')}`, requests: 5, topIp: '203.0.113.9', topIpCount: 3, nonUs: 0, failedSignIns: 0 });
    const snap = (n: number) => ({ at: '2026-11-26T21:00:00.000Z', minutes: Array.from({ length: n }, (_, i) => minute(i)) });
    expect((await app.inject({ method: 'POST', url: '/internal/traffic', headers: { 'content-type': 'application/json' }, payload: snap(1) })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/internal/traffic', headers: auth, payload: snap(60) })).statusCode).toBe(204);
    expect((await app.inject({ method: 'POST', url: '/internal/traffic', headers: auth, payload: snap(61) })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/internal/traffic', headers: auth, payload: { at: 'x', minutes: [{ ...minute(1), topIp: 'x'.repeat(46) }] } })).statusCode).toBe(400);
    expect(calls).toContainEqual(['traffic', 60]);
  });
});

describe('internal API: guest settings (setup wizard)', () => {
  const store = {
    SONARR_API_KEY: 'sonarr-secret', JELLYFIN_URL: 'http://jellyfin:8096', JELLYFIN_API_KEY: 'jf-secret', PUBLIC_JELLYFIN_URL: 'https://watch.example',
    TMDB_TOKEN: 'tmdb-secret', OWNER_JELLYFIN_ID: 'a'.repeat(32), GUEST_SITE_URL: 'https://media.example', SMTP_USER: 'x@example.com', SMTP_PASSWORD: 'app-pw-1234', SMTP_FROM: 'x@example.com',
  };
  async function guestApi(values: Record<string, string>) {
    const seen: string[] = [];
    const app = await buildInternalApi({
      token: TOKEN, requests: { create: async () => ({}) as never, decide: async () => ({}) as never, changes: () => ({ changes: [], cursor: 0 }) },
      log: (l) => seen.push(l),
      guestSettings: () => guestSettingsFrom(values),
    });
    return { app, seen };
  }

  it('answers only the guest’s names, never Sonarr/Radarr/SAB keys', async () => {
    const { app } = await guestApi(store);
    const r = (await app.inject({ method: 'GET', url: '/internal/guest-settings', headers: auth })).json() as { ready: boolean; env: Record<string, string> };
    expect(r.ready).toBe(true);
    expect(r.env).toEqual({
      JELLYFIN_URL: 'http://jellyfin:8096', JELLYFIN_API_KEY: 'jf-secret', PUBLIC_JELLYFIN_URL: 'https://watch.example', TMDB_TOKEN: 'tmdb-secret',
      OWNER_JELLYFIN_ID: 'a'.repeat(32), GUEST_SITE_URL: 'https://media.example', SMTP_USER: 'x@example.com', SMTP_PASSWORD: 'app-pw-1234', MAIL_FROM: 'x@example.com', EMAIL_ALLOW_ALL: '1',
    });
    expect(JSON.stringify(r)).not.toContain('sonarr-secret');
  });

  it('not ready without TMDB or the public Jellyfin address; wrong token → 401; never logged', async () => {
    const { app, seen } = await guestApi({ JELLYFIN_URL: 'http://jellyfin:8096', JELLYFIN_API_KEY: 'jf-secret' });
    expect((await app.inject({ method: 'GET', url: '/internal/guest-settings', headers: auth })).json()).toMatchObject({ ready: false });
    expect((await app.inject({ method: 'GET', url: '/internal/guest-settings', headers: { authorization: 'Bearer nope' } })).statusCode).toBe(401);
    expect(seen.join('\n')).not.toContain('jf-secret');
  });

  it('no guest settings on this install (env-only): 404, so the guest uses its own environment', async () => {
    const { app } = await api();
    expect((await app.inject({ method: 'GET', url: '/internal/guest-settings', headers: auth })).statusCode).toBe(404);
  });
});

describe('internal API: guest progress', () => {
  async function progressApi(answer: unknown = { kind: 'movie', state: 'ready', percent: null }, fails = false) {
    const calls: unknown[] = [];
    const app = await buildInternalApi({
      token: TOKEN,
      requests: { create: async () => ({ adminId: 1, state: 'requested' }), decide: async () => ({}), changes: (since) => ({ changes: [], cursor: since }) },
      progress: async (kind, tmdbId) => { calls.push([kind, tmdbId]); if (fails) throw new Error('down'); return answer as never; },
    });
    return { app, calls };
  }

  it('answers progress by kind and TMDB id, behind the token', async () => {
    const { app, calls } = await progressApi();
    expect((await app.inject({ method: 'GET', url: '/internal/progress?kind=movie&tmdbId=555' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/internal/progress?kind=tv&tmdbId=555', headers: auth })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/internal/progress?kind=movie&tmdbId=555', headers: auth })).json()).toEqual({ progress: { kind: 'movie', state: 'ready', percent: null } });
    expect(calls).toEqual([['movie', 555]]);
  });

  it('the app down is 502', async () => {
    const { app } = await progressApi(null, true);
    expect((await app.inject({ method: 'GET', url: '/internal/progress?kind=show&tmdbId=1', headers: auth })).statusCode).toBe(502);
  });
});

