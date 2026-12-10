import { describe, expect, it } from 'vitest';
import type { ShowDetails } from '@brigarr/contracts';
import { loadConfig } from '../src/server/config';
import { buildServer } from '../src/server/routes';
import { createLock } from '../src/server/apply-service';
import { NotFoundError } from '../src/server/classification-service';
import type { ShowService } from '../src/server/show-service';
import { goodEnv, stubAuth } from './helpers';

const config = loadConfig({ ...goodEnv(), TMDB_TOKEN: 'tmdb-secret-6' });
const json = { 'x-brigarr': '1', 'content-type': 'application/json' };
const poster = async () => ({ contentType: 'image/jpeg', body: new Uint8Array([0xff]) });
const DETAILS = { id: 243, title: 'As Told By Ginger' } as ShowDetails;

interface Call { fn: string; args: unknown[] }

async function server(allow: boolean, over: Partial<ShowService> = {}, withShows = true) {
  const calls: Call[] = [];
  const shows: ShowService = {
    get: async (id) => { calls.push({ fn: 'get', args: [id] }); return DETAILS; },
    history: async (id, e) => { calls.push({ fn: 'history', args: [id, e] }); return []; },
    monitor: async (id, b, who) => { calls.push({ fn: 'monitor', args: [id, b, who.name] }); },
    search: async (id, b, who) => { calls.push({ fn: 'search', args: [id, b, who.name] }); return 77; },
    refresh: async (id, who) => { calls.push({ fn: 'refresh', args: [id, who.name] }); return 78; },
    command: async (id, c) => { calls.push({ fn: 'command', args: [id, c] }); return { id: c, state: 'done', message: null }; },
    ...over,
  };
  const app = await buildServer({
    config, version: '0.1.0', db: {} as never, apply: {} as never, batches: {} as never, lock: createLock(),
    library: {} as never, classification: {} as never,
    jellyfin: { auditUsers: async () => [], countWatchHistory: async () => { throw new Error('unused'); } },
    auth: stubAuth(allow),
    posters: { sonarr: { getPoster: poster }, radarr: { getPoster: poster } },
    ...(withShows ? { shows } : {}),
  });
  return { app, calls };
}

describe('show routes', () => {
  it('GET /api/shows/:id answers the page', async () => {
    const s = await server(true);
    const res = await s.app.inject({ method: 'GET', url: '/api/shows/243' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(DETAILS);
  });

  it('a show Sonarr no longer has is 404 with the page text', async () => {
    const s = await server(true, { get: async () => { throw new NotFoundError('gone'); } });
    const res = await s.app.inject({ method: 'GET', url: '/api/shows/9' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "This show isn't in Sonarr any more." });
  });

  it('bad ids and bodies are 400 and reach nothing', async () => {
    const s = await server(true);
    for (const url of ['/api/shows/0', '/api/shows/abc', '/api/shows/243/episodes/x/history', '/api/shows/243/commands/0']) {
      expect((await s.app.inject({ method: 'GET', url })).statusCode).toBe(400);
    }
    for (const [url, body] of [['/api/shows/243/monitor', { scope: 'season', monitored: true }], ['/api/shows/243/search', { scope: 'episodes', episodeIds: [] }]] as const) {
      expect((await s.app.inject({ method: 'POST', url, headers: json, payload: JSON.stringify(body) })).statusCode).toBe(400);
    }
    expect(s.calls).toEqual([]);
  });

  it('the actions reach the service with the admin', async () => {
    const s = await server(true);
    expect((await s.app.inject({ method: 'POST', url: '/api/shows/243/monitor', headers: json, payload: JSON.stringify({ scope: 'season', season: 1, monitored: false }) })).json()).toEqual({ ok: true });
    expect((await s.app.inject({ method: 'POST', url: '/api/shows/243/search', headers: json, payload: JSON.stringify({ scope: 'series' }) })).json()).toEqual({ commandId: 77 });
    expect((await s.app.inject({ method: 'POST', url: '/api/shows/243/refresh', headers: json, payload: '{}' })).json()).toEqual({ commandId: 78 });
    expect((await s.app.inject({ method: 'GET', url: '/api/shows/243/commands/77' })).json()).toEqual({ id: 77, state: 'done', message: null });
    expect((await s.app.inject({ method: 'GET', url: '/api/shows/243/episodes/18657/history' })).json()).toEqual({ events: [] });
    expect(s.calls).toEqual([
      { fn: 'monitor', args: [243, { scope: 'season', season: 1, monitored: false }, 'James'] },
      { fn: 'search', args: [243, { scope: 'series' }, 'James'] },
      { fn: 'refresh', args: [243, 'James'] },
      { fn: 'command', args: [243, 77] },
      { fn: 'history', args: [243, 18657] },
    ]);
  });

  it('no session is 401; POST without X-Brigarr is 403', async () => {
    const out = await server(false);
    expect((await out.app.inject({ method: 'GET', url: '/api/shows/243' })).statusCode).toBe(401);
    expect((await out.app.inject({ method: 'POST', url: '/api/shows/243/refresh', headers: json, payload: '{}' })).statusCode).toBe(401);
    const ok = await server(true);
    expect((await ok.app.inject({ method: 'POST', url: '/api/shows/243/refresh', headers: { 'content-type': 'application/json' }, payload: '{}' })).statusCode).toBe(403);
    expect([...out.calls, ...ok.calls]).toEqual([]);
  });

  it('without the service the routes answer 503', async () => {
    const s = await server(true, {}, false);
    expect((await s.app.inject({ method: 'GET', url: '/api/shows/243' })).statusCode).toBe(503);
  });
});
