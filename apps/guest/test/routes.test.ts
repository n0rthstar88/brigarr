import type { Viewer } from '@brigarr/contracts';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildGuestServer } from '../src/server/routes';
import { signImage } from '../src/server/imgsig';
import { GuestError } from '../src/server/requests';

const IMG_KEY = Buffer.alloc(32, 4);
const sig = (size: string, file: string, k: string, id: number) => signImage(IMG_KEY, size, file, k, id);

const kid: Viewer = { guestId: 2, jellyfinId: 'k', name: 'Kids', role: 'kid', kidsProfile: false };

async function server(signedIn: boolean, o: { throwOnTitle?: boolean; createError?: GuestError; webDir?: string; progress?: (k: 'movie' | 'show', id: number) => Promise<unknown> } = {}) {
  const calls: string[] = [];
  const auth = {
    register: async () => {},
    routes: () => {},
    currentViewer: async () => (signedIn ? kid : null),
    requireGuest: async (_req: FastifyRequest, reply: FastifyReply) => { if (!signedIn) return reply.code(401).send({ error: 'sign-in required' }); },
  };
  const catalog = {
    home: async () => [{ id: 'trending', title: 'T', items: [], error: null }],
    search: async () => { throw new Error('tmdb down'); },
    title: async (_v: Viewer, kind: string, id: number) => { if (o.throwOnTitle) throw new Error('secret internal detail'); calls.push(`title:${kind}:${id}`); return id === 1 ? ({ title: 'ok' } as never) : null; },
    person: async () => null,
    allowedImage: async (_v: Viewer, k: string, id: number) => !(k === 'movie' && id === 666),
  };
  const images = { get: async () => ({ contentType: 'image/jpeg', body: new Uint8Array([1]) }) };
  const requests = {
    create: async (_v: Viewer, b: unknown) => { calls.push(`create:${JSON.stringify(b)}`); if (o.createError) throw o.createError; return { id: 'r1', state: 'requested' } as never; },
    mine: async () => [],
    approvals: () => [],
    decide: async (_v: Viewer, id: number, b: unknown) => { calls.push(`decide:${id}:${JSON.stringify(b)}`); },
  };
  const progress = o.progress ? async (k: 'movie' | 'show', id: number) => { calls.push(`progress:${k}:${id}`); return o.progress!(k, id) as never; } : undefined;
  const app = await buildGuestServer({ version: '0.7.0', auth, catalog, images, imageKey: IMG_KEY, requests, ...(progress ? { progress } : {}), ...(o.webDir ? { webDir: o.webDir } : {}) });
  return { app, calls };
}

describe('guest routes', () => {
  it('health is public and carries the version', async () => {
    const { app } = await server(false);
    expect((await app.inject({ method: 'GET', url: '/api/health' })).json()).toEqual({ ok: true, version: '0.7.0' });
  });

  it('/about is served the page without a session (the web app routes it)', async () => {
    const web = mkdtempSync(join(tmpdir(), 'brigarr-web-'));
    try {
      writeFileSync(join(web, 'index.html'), '<!doctype html><div id="root"></div>');
      const { app } = await server(false, { webDir: web });
      const res = await app.inject({ method: 'GET', url: '/about' });
      expect(res.statusCode).toBe(200);
      expect(res.body).toContain('<div id="root">');
    } finally {
      rmSync(web, { recursive: true, force: true });
    }
  });

  it('about is public and carries only the build facts', async () => {
    const { app } = await server(false);
    const res = await app.inject({ method: 'GET', url: '/api/about' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ version: '0.7.0', commit: null, buildDate: null, repo: 'n0rthstar88/brigarr' });
  });

  it('need a session', async () => {
    const { app } = await server(false);
    for (const url of ['/api/home', '/api/search?q=x', '/api/title/movie/1', '/api/person/1', '/img/w342/abcdefghij.jpg?k=movie&id=1']) {
      expect((await app.inject({ method: 'GET', url })).statusCode).toBe(401);
    }
  });

  it('title answers 404 for a hidden title and 400 for a bad kind or id', async () => {
    const { app, calls } = await server(true);
    expect((await app.inject({ method: 'GET', url: '/api/title/movie/2' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/title/movie/1' })).json()).toEqual({ title: 'ok' });
    expect((await app.inject({ method: 'GET', url: '/api/title/person/1' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/api/title/movie/abc' })).statusCode).toBe(400);
    expect(calls).toEqual(['title:movie:2', 'title:movie:1']);
  });

  it('hidden title image answers 404 for a kid; bad image params are 400', async () => {
    const { app } = await server(true);
    expect((await app.inject({ method: 'GET', url: `/img/w342/abcdefghij.jpg?k=movie&id=666&s=${sig('w342', '/abcdefghij.jpg', 'movie', 666)}` })).statusCode).toBe(404);
    const ok = await app.inject({ method: 'GET', url: `/img/w342/abcdefghij.jpg?k=movie&id=1&s=${sig('w342', '/abcdefghij.jpg', 'movie', 1)}` });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['cache-control']).toBe('private, max-age=86400');
    expect((await app.inject({ method: 'GET', url: '/img/w342/abcdefghij.jpg?k=nope&id=1' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/img/w342/abcdefghij.jpg' })).statusCode).toBe(400);
  });

  it('an image whose file does not belong to the named title is refused', async () => {
    const { app } = await server(true);
    expect((await app.inject({ method: 'GET', url: '/img/w342/abcdefghij.jpg?k=person&id=1&s=0000000000000000' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/img/w342/zzzzzzzzzz.jpg?k=movie&id=1&s=' + sig('w342', '/abcdefghij.jpg', 'movie', 1) })).statusCode).toBe(404);
  });

  it('errors never show their message to the page', async () => {
    const { app } = await server(true, { throwOnTitle: true });
    const res = await app.inject({ method: 'GET', url: '/api/title/movie/1' });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: 'Something went wrong. Try again soon.' });
  });

  it('search failing says so plainly', async () => {
    const { app } = await server(true);
    const res = await app.inject({ method: 'GET', url: '/api/search?q=lo' });
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({ error: "Search isn't working right now. Try again soon." });
    expect((await app.inject({ method: 'GET', url: '/api/search?q=' })).statusCode).toBe(400);
  });

  it('security headers on every answer', async () => {
    const { app } = await server(false);
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
    expect(res.headers['x-frame-options']).toBe('DENY');
  });
});

describe('request routes (6b)', () => {
  it('need a session', async () => {
    const { app } = await server(false);
    for (const url of ['/api/requests', '/api/approvals']) expect((await app.inject({ method: 'GET', url })).statusCode).toBe(401);
  });
  it('create validates the body and maps refusals to plain answers', async () => {
    const { app, calls } = await server(true);
    const post = (payload: unknown) => app.inject({ method: 'POST', url: '/api/requests', headers: { 'x-brigarr': '1', 'content-type': 'application/json' }, payload: JSON.stringify(payload) });
    expect((await post({ kind: 'show', tmdbId: 5 })).statusCode).toBe(400);
    expect((await post({ kind: 'movie', tmdbId: 2 })).statusCode).toBe(200);
    expect(calls).toEqual(['create:{"kind":"movie","tmdbId":2}']);
    const refused = await server(true, { createError: new GuestError(409, "You've already asked for this.") });
    const res = await refused.app.inject({ method: 'POST', url: '/api/requests', headers: { 'x-brigarr': '1', 'content-type': 'application/json' }, payload: JSON.stringify({ kind: 'movie', tmdbId: 2 }) });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: "You've already asked for this." });
  });
  it('a decline needs a reason', async () => {
    const { app, calls } = await server(true);
    const post = (payload: unknown) => app.inject({ method: 'POST', url: '/api/approvals/7', headers: { 'x-brigarr': '1', 'content-type': 'application/json' }, payload: JSON.stringify(payload) });
    expect((await post({ approve: false })).statusCode).toBe(400);
    expect((await post({ approve: false, reason: 'no' })).statusCode).toBe(200);
    expect(calls).toEqual(['decide:7:{"approve":false,"reason":"no"}']);
  });
});

describe('guide route (phase 6d)', () => {
  async function guideServer(viewer: Viewer | null, adminDown = false) {
    const asked: string[] = [];
    const auth = {
      register: async () => {}, routes: () => {},
      currentViewer: async () => viewer,
      requireGuest: async (_req: FastifyRequest, reply: FastifyReply) => { if (!viewer) return reply.code(401).send({ error: 'sign-in required' }); },
    };
    const app = await buildGuestServer({
      version: '0.9.0', auth, catalog: {} as never, images: {} as never, imageKey: IMG_KEY,
      guide: {
        source: { guide: async (kind) => { asked.push(kind); if (adminDown) throw new Error('down'); return { ownerName: 'Pat', houseRules: 'Be kind.', kind }; } },
        jellyfinUrl: 'https://jf.example', siteUrl: 'https://req.example',
      },
    });
    return { app, asked };
  }
  it('needs sign-in', async () => {
    const { app } = await guideServer(null);
    expect((await app.inject({ method: 'GET', url: '/api/guide' })).statusCode).toBe(401);
  });
  it('fills in addresses and the username; kid when the role or the kids profile says so', async () => {
    const member: Viewer = { guestId: 1, jellyfinId: 'm', name: 'Sam', role: 'member', kidsProfile: false };
    const a = await guideServer(member);
    expect((await a.app.inject({ method: 'GET', url: '/api/guide' })).json()).toEqual({ ownerName: 'Pat', houseRules: 'Be kind.', kind: 'regular', jellyfinUrl: 'https://jf.example', siteUrl: 'https://req.example', username: 'Sam' });
    const k = await guideServer({ ...member, kidsProfile: true });
    expect((await k.app.inject({ method: 'GET', url: '/api/guide' })).json().kind).toBe('kid');
    expect(k.asked).toEqual(['kid']);
    const kidRole = await guideServer(kid);
    expect((await kidRole.app.inject({ method: 'GET', url: '/api/guide' })).json().kind).toBe('kid');
  });
  it('admin down: the guide still shows, without house rules', async () => {
    const member: Viewer = { guestId: 1, jellyfinId: 'm', name: 'Sam', role: 'member', kidsProfile: false };
    const { app } = await guideServer(member, true);
    expect((await app.inject({ method: 'GET', url: '/api/guide' })).json()).toMatchObject({ ownerName: 'the owner', houseRules: '', kind: 'regular' });
  });
});

describe('guest progress route', () => {
  const READY = { kind: 'movie', state: 'ready', percent: null };

  it('answers progress for a title the viewer can see', async () => {
    const { app, calls } = await server(true, { progress: async () => READY });
    expect((await app.inject({ method: 'GET', url: '/api/title/movie/1/progress' })).json()).toEqual({ progress: READY });
    expect(calls).toEqual(['title:movie:1', 'progress:movie:1']);
  });

  it('a hidden title is 404 and the admin is never asked; bad input is 400; no session is 401', async () => {
    const { app, calls } = await server(true, { progress: async () => READY });
    expect((await app.inject({ method: 'GET', url: '/api/title/movie/2/progress' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/title/tv/1/progress' })).statusCode).toBe(400);
    expect(calls).toEqual(['title:movie:2']);
    expect((await (await server(false, { progress: async () => READY })).app.inject({ method: 'GET', url: '/api/title/movie/1/progress' })).statusCode).toBe(401);
  });

  it('the admin down, or not configured, is simply no progress', async () => {
    const down = await server(true, { progress: async () => { throw new Error('admin down'); } });
    expect((await down.app.inject({ method: 'GET', url: '/api/title/show/1/progress' })).json()).toEqual({ progress: null });
    const none = await server(true);
    expect((await none.app.inject({ method: 'GET', url: '/api/title/show/1/progress' })).json()).toEqual({ progress: null });
  });
});

