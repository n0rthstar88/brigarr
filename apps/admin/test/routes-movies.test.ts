import { describe, expect, it } from 'vitest';
import type { MovieDetails } from '@brigarr/contracts';
import { loadConfig } from '../src/server/config';
import { buildServer } from '../src/server/routes';
import { createLock } from '../src/server/apply-service';
import { NotFoundError } from '../src/server/classification-service';
import type { MovieService } from '../src/server/movie-service';
import { goodEnv, stubAuth } from './helpers';

const config = loadConfig({ ...goodEnv(), TMDB_TOKEN: 'tmdb-secret-6' });
const json = { 'x-brigarr': '1', 'content-type': 'application/json' };
const poster = async () => ({ contentType: 'image/jpeg', body: new Uint8Array([0xff]) });
const DETAILS = { id: 5, title: 'Lo' } as MovieDetails;

async function server(allow: boolean, over: Partial<MovieService> = {}, withMovies = true) {
  const calls: unknown[][] = [];
  const movies: MovieService = {
    get: async (id) => { calls.push(['get', id]); return DETAILS; },
    history: async (id) => { calls.push(['history', id]); return []; },
    monitor: async (id, b, who) => { calls.push(['monitor', id, b, who.name]); },
    search: async (id, who) => { calls.push(['search', id, who.name]); return 88; },
    refresh: async (id, who) => { calls.push(['refresh', id, who.name]); return 89; },
    command: async (id, c) => { calls.push(['command', id, c]); return { id: c, state: 'done', message: null }; },
    ...over,
  };
  const app = await buildServer({
    config, version: '0.1.0', db: {} as never, apply: {} as never, batches: {} as never, lock: createLock(),
    library: {} as never, classification: {} as never,
    jellyfin: { auditUsers: async () => [], countWatchHistory: async () => { throw new Error('unused'); } },
    auth: stubAuth(allow),
    posters: { sonarr: { getPoster: poster }, radarr: { getPoster: poster } },
    ...(withMovies ? { movies } : {}),
  });
  return { app, calls };
}

describe('movie routes', () => {
  it('GET answers the page; a gone movie is 404 with the page text', async () => {
    const s = await server(true);
    expect((await s.app.inject({ method: 'GET', url: '/api/movies/5' })).json()).toEqual(DETAILS);
    const g = await server(true, { get: async () => { throw new NotFoundError('x'); } });
    const res = await g.app.inject({ method: 'GET', url: '/api/movies/5' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "This movie isn't in Radarr any more." });
  });

  it('actions reach the service with the admin; bad input reaches nothing', async () => {
    const s = await server(true);
    for (const url of ['/api/movies/0', '/api/movies/x/history', '/api/movies/5/commands/abc']) {
      expect((await s.app.inject({ method: 'GET', url })).statusCode).toBe(400);
    }
    expect((await s.app.inject({ method: 'POST', url: '/api/movies/5/monitor', headers: json, payload: '{"monitored":"no"}' })).statusCode).toBe(400);
    expect(s.calls).toEqual([]);
    expect((await s.app.inject({ method: 'POST', url: '/api/movies/5/monitor', headers: json, payload: '{"monitored":false}' })).json()).toEqual({ ok: true });
    expect((await s.app.inject({ method: 'POST', url: '/api/movies/5/search', headers: json, payload: '{}' })).json()).toEqual({ commandId: 88 });
    expect((await s.app.inject({ method: 'POST', url: '/api/movies/5/refresh', headers: json, payload: '{}' })).json()).toEqual({ commandId: 89 });
    expect((await s.app.inject({ method: 'GET', url: '/api/movies/5/history' })).json()).toEqual({ events: [] });
    expect((await s.app.inject({ method: 'GET', url: '/api/movies/5/commands/88' })).json()).toEqual({ id: 88, state: 'done', message: null });
    expect(s.calls).toEqual([['monitor', 5, { monitored: false }, 'James'], ['search', 5, 'James'], ['refresh', 5, 'James'], ['history', 5], ['command', 5, 88]]);
  });

  it('no session is 401, POST without X-Brigarr is 403, no service is 503', async () => {
    const out = await server(false);
    expect((await out.app.inject({ method: 'GET', url: '/api/movies/5' })).statusCode).toBe(401);
    const ok = await server(true);
    expect((await ok.app.inject({ method: 'POST', url: '/api/movies/5/search', headers: { 'content-type': 'application/json' }, payload: '{}' })).statusCode).toBe(403);
    expect([...out.calls, ...ok.calls]).toEqual([]);
    expect((await (await server(true, {}, false)).app.inject({ method: 'GET', url: '/api/movies/5' })).statusCode).toBe(503);
  });
});
