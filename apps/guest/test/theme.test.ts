import type { Viewer } from '@brigarr/contracts';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { describe, expect, it } from 'vitest';
import { openGuestDb, type GuestDb } from '../src/server/db';
import { buildGuestServer } from '../src/server/routes';
import { createThemeStore } from '../src/server/theme';

const IMG_KEY = Buffer.alloc(32, 4);

function guestRow(db: GuestDb, jellyfinId: string): number {
  return Number(db.prepare("INSERT INTO guests (jellyfin_id, name, role, created_at) VALUES (?, 'Emily', 'member', 'x')").run(jellyfinId).lastInsertRowid);
}

async function server(db: GuestDb, viewer: Viewer | null, adminDefault: () => Promise<string> = async () => 'nord') {
  const auth = {
    register: async () => {},
    routes: () => {},
    currentViewer: async () => viewer,
    requireGuest: async (_req: FastifyRequest, reply: FastifyReply) => { if (!viewer) return reply.code(401).send({ error: 'sign-in required' }); },
  };
  const catalog = { home: async () => [], search: async () => [], title: async () => null, person: async () => null, allowedImage: async () => false };
  const images = { get: async () => null };
  return buildGuestServer({ version: '0.15.0', auth, catalog, images, imageKey: IMG_KEY, theme: createThemeStore({ db, defaultTheme: adminDefault }) } as never);
}

const put = (app: Awaited<ReturnType<typeof server>>, theme: unknown) =>
  app.inject({ method: 'PUT', url: '/api/me/theme', payload: { theme }, headers: { 'x-brigarr': '1' } });

describe('guest theme', () => {
  it('guest without a choice gets the admin default (signed in or not)', async () => {
    const db = openGuestDb(':memory:');
    const id = guestRow(db, 'j1');
    const signedOut = await server(db, null);
    expect((await signedOut.inject({ method: 'GET', url: '/api/theme' })).json()).toEqual({ theme: 'nord', mine: false });
    const app = await server(db, { guestId: id, jellyfinId: 'j1', name: 'Emily', role: 'member', kidsProfile: false });
    expect((await app.inject({ method: 'GET', url: '/api/theme' })).json()).toEqual({ theme: 'nord', mine: false });
  });

  it('the admin not answering falls back to Brigarr Night', async () => {
    const db = openGuestDb(':memory:');
    const app = await server(db, null, async () => { throw new Error('down'); });
    expect((await app.inject({ method: 'GET', url: '/api/theme' })).json()).toEqual({ theme: 'brigarr-night', mine: false });
  });

  it('guest choice survives a new session', async () => {
    const db = openGuestDb(':memory:');
    const id = guestRow(db, 'j1');
    const v: Viewer = { guestId: id, jellyfinId: 'j1', name: 'Emily', role: 'member', kidsProfile: false };
    const first = await server(db, v);
    expect((await put(first, 'dracula')).json()).toEqual({ theme: 'dracula', mine: true });
    const later = await server(db, v); // a new server and session, same person
    expect((await later.inject({ method: 'GET', url: '/api/theme' })).json()).toEqual({ theme: 'dracula', mine: true });
    expect((await put(later, null)).json()).toEqual({ theme: 'nord', mine: false });
  });

  it('unknown theme is refused and the stored value is unchanged', async () => {
    const db = openGuestDb(':memory:');
    const id = guestRow(db, 'j1');
    const app = await server(db, { guestId: id, jellyfinId: 'j1', name: 'Emily', role: 'member', kidsProfile: false });
    await put(app, 'forest');
    for (const bad of ['x'.repeat(500), 'nord; } body { display:none', 3, { a: 1 }]) {
      expect((await put(app, bad)).statusCode).toBe(400);
    }
    expect((db.prepare('SELECT theme FROM guests WHERE id = ?').get(id) as { theme: string }).theme).toBe('forest');
  });

  it('choosing needs a sign-in', async () => {
    const db = openGuestDb(':memory:');
    const app = await server(db, null);
    expect((await put(app, 'nord')).statusCode).toBe(401);
  });

  it('an old guest database gets the theme column', () => {
    const db = openGuestDb(':memory:');
    const cols = (db.prepare('PRAGMA table_info(guests)').all() as { name: string }[]).map((c) => c.name);
    expect(cols).toContain('theme');
  });
});

describe('theme default while the admin is down (polish #5)', () => {
  it('one call to the admin at a time, and a failure is remembered for a minute', async () => {
    const db = openGuestDb(':memory:');
    let calls = 0;
    let t = 0;
    const store = createThemeStore({ db, now: () => t, defaultTheme: async () => { calls++; await new Promise((r) => setTimeout(r, 5)); throw new Error('down'); } });
    const answers = await Promise.all([store.get(null), store.get(null), store.get(null)]);
    expect(answers.every((a) => a.theme === 'brigarr-night')).toBe(true);
    expect(calls).toBe(1);
    await store.get(null);
    expect(calls).toBe(1); // still within the minute
    t += 61_000;
    await store.get(null);
    expect(calls).toBe(2);
  });
});
