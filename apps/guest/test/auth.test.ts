import type { GuestUser, SignInResult } from '@brigarr/clients';
import Fastify, { type FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { createGuestAuth } from '../src/server/auth';
import { openGuestDb } from '../src/server/db';
import { registerGuestSecurity } from '../src/server/security';

const KEY = Buffer.alloc(32, 9);
const LIBS = [{ id: 'km', name: 'Kids Movies' }, { id: 'ks', name: 'Kids Shows' }, { id: 'mv', name: 'Movies' }];

interface World {
  app: FastifyInstance;
  users: Map<string, GuestUser & { password: string }>;
  clock: { t: number };
  jellyfinDown: { on: boolean };
  signIns: string[];
}

async function world(): Promise<World> {
  const users = new Map<string, GuestUser & { password: string }>([
    ['james', { id: 'u-james', name: 'James', isAdmin: true, isDisabled: false, allLibraries: true, libraryIds: [], maxParentalRating: null, password: 'pw-james' }],
    ['emily', { id: 'u-emily', name: 'Emily', isAdmin: false, isDisabled: false, allLibraries: true, libraryIds: [], maxParentalRating: null, password: 'pw-emily' }],
    ['kids', { id: 'u-kids', name: 'Kids', isAdmin: false, isDisabled: false, allLibraries: false, libraryIds: ['km', 'ks'], maxParentalRating: null, password: 'pw-kids' }],
    ['gone', { id: 'u-gone', name: 'Gone', isAdmin: false, isDisabled: true, allLibraries: true, libraryIds: [], maxParentalRating: null, password: 'pw-gone' }],
  ]);
  const clock = { t: Date.parse('2026-11-26T10:00:00Z') };
  const jellyfinDown = { on: false };
  const signIns: string[] = [];
  const byId = (id: string) => [...users.values()].find((u) => u.id === id)!;
  const jellyfin = {
    signIn: async (username: string, password: string): Promise<SignInResult> => {
      signIns.push(username);
      await new Promise((r) => setTimeout(r, 5));
      if (jellyfinDown.on) return { ok: false, reason: 'unreachable' };
      const u = users.get(username.toLowerCase());
      return u && u.password === password ? { ok: true, userId: u.id } : { ok: false, reason: 'bad-login' };
    },
    user: async (id: string) => { const { password: _p, ...u } = byId(id); return u; },
    libraries: async () => LIBS,
  };
  const app = Fastify();
  registerGuestSecurity(app);
  const auth = createGuestAuth({
    db: openGuestDb(':memory:'), jellyfin,
    cfg: { sessionKey: KEY, ownerJellyfinId: 'u-james', kidsLibraries: ['Kids Movies', 'Kids Shows'] },
    now: () => clock.t,
  });
  await auth.register(app);
  auth.routes(app);
  app.get('/api/whoami', { preHandler: auth.requireGuest }, async (req) => auth.currentViewer(req));
  return { app, users, clock, jellyfinDown, signIns };
}

/** A browser: keeps its cookie between requests. */
function browser(w: World, ip = '10.0.0.1') {
  let cookie = '';
  const send = async (method: 'GET' | 'POST', url: string, payload?: unknown, header = true) => {
    const res = await w.app.inject({
      method, url, remoteAddress: ip,
      headers: { ...(cookie ? { cookie } : {}), ...(method === 'POST' && header ? { 'x-brigarr': '1', 'content-type': 'application/json' } : {}) },
      ...(payload !== undefined ? { payload: JSON.stringify(payload) } : method === 'POST' ? { payload: '{}' } : {}),
    });
    const set = res.headers['set-cookie'];
    const first = Array.isArray(set) ? set[0] : set;
    if (first) cookie = first.split(';')[0]!;
    return res;
  };
  return {
    send,
    rawCookie: () => cookie,
    signIn: (username: string, password: string) => send('POST', '/api/signin', { username, password }),
    whoami: async () => (await send('GET', '/api/whoami')).json(),
  };
}

describe('guest sign-in', () => {
  it('sign-in makes a guest and a session with the Jellyfin role', async () => {
    const w = await world();
    const b = browser(w);
    const res = await b.signIn('James', 'pw-james');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ signedIn: true, kidsLocked: false, pinSet: false, lockOwner: null, viewer: { name: 'James', role: 'owner', kidsProfile: false } });
    expect((await b.whoami()).role).toBe('owner');
    const kid = browser(w, '10.0.0.2');
    await kid.signIn('kids', 'pw-kids');
    expect((await kid.whoami()).role).toBe('kid');
  });

  it('wrong password and unknown user answer the same 401', async () => {
    const w = await world();
    const a = await browser(w).signIn('james', 'nope');
    const b = await browser(w).signIn('nobody', 'nope');
    expect(a.statusCode).toBe(401);
    expect(b.statusCode).toBe(401);
    expect(a.json()).toEqual({ error: "That username and password didn't work." });
    expect(b.json()).toEqual(a.json());
  });

  it('2 failures for one name then 429 (below Jellyfin\'s own lockout of 3), other names still work', async () => {
    const w = await world();
    for (let i = 0; i < 2; i++) expect((await browser(w, `10.1.0.${i}`).signIn('emily', 'x')).statusCode).toBe(401);
    const blocked = await browser(w, '10.1.0.9').signIn('emily', 'pw-emily');
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json()).toEqual({ error: 'Too many tries. Wait a few minutes and try again.' });
    expect((await browser(w, '10.1.0.9').signIn('james', 'pw-james')).statusCode).toBe(200);
    w.clock.t += 16 * 60_000;
    expect((await browser(w, '10.1.0.9').signIn('emily', 'pw-emily')).statusCode).toBe(200);
  });

  it('attempts sent at the same time cannot get past the limits', async () => {
    const w = await world();
    const all = await Promise.all(Array.from({ length: 12 }, (_, i) => browser(w, `10.4.0.${i}`).signIn('emily', 'x')));
    expect(w.signIns.filter((n) => n === 'emily')).toHaveLength(2);
    expect(all.filter((r) => r.statusCode === 429)).toHaveLength(10);
    const ip = await Promise.all(Array.from({ length: 30 }, (_, i) => browser(w, '10.5.0.1').signIn(`p${i}`, 'x')));
    expect(ip.filter((r) => r.statusCode === 429)).toHaveLength(10);
  });

  it('a successful sign-in gives its attempt back', async () => {
    const w = await world();
    for (let i = 0; i < 5; i++) expect((await browser(w, '10.6.0.1').signIn('emily', 'pw-emily')).statusCode).toBe(200);
  });

  it('20 failures from one IP then 429', async () => {
    const w = await world();
    for (let i = 0; i < 20; i++) await browser(w, '10.2.0.1').signIn(`user${i}`, 'x');
    expect((await browser(w, '10.2.0.1').signIn('james', 'pw-james')).statusCode).toBe(429);
    expect((await browser(w, '10.2.0.2').signIn('james', 'pw-james')).statusCode).toBe(200);
  });

  it('jellyfin down at sign-in', async () => {
    const w = await world();
    w.jellyfinDown.on = true;
    for (let i = 0; i < 6; i++) {
      const res = await browser(w).signIn('emily', 'pw-emily');
      expect(res.statusCode).toBe(503);
      expect(res.json()).toEqual({ error: "Jellyfin isn't answering, try again soon." });
    }
    w.jellyfinDown.on = false;
    expect((await browser(w).signIn('emily', 'pw-emily')).statusCode).toBe(200);
  });

  it('disabled user cannot sign in', async () => {
    const w = await world();
    expect((await browser(w).signIn('gone', 'pw-gone')).statusCode).toBe(401);
  });

  it('role re-read after 15 minutes', async () => {
    const w = await world();
    const b = browser(w);
    await b.signIn('emily', 'pw-emily');
    w.users.set('emily', { ...w.users.get('emily')!, allLibraries: false, libraryIds: ['km'] });
    expect((await b.whoami()).role).toBe('member');
    w.clock.t += 16 * 60_000;
    expect((await b.whoami()).role).toBe('kid');
  });

  it('a session ends after 30 days unused, and is renewed by use', async () => {
    const w = await world();
    const b = browser(w);
    await b.signIn('emily', 'pw-emily');
    w.clock.t += 29 * 86_400_000;
    expect((await b.send('GET', '/api/whoami')).statusCode).toBe(200);
    w.clock.t += 29 * 86_400_000;
    expect((await b.send('GET', '/api/whoami')).statusCode).toBe(200);
    w.clock.t += 31 * 86_400_000;
    expect((await b.send('GET', '/api/whoami')).statusCode).toBe(401);
  });

  it('sign out everywhere ends every session of that guest', async () => {
    const w = await world();
    const phone = browser(w, '10.3.0.1');
    const pc = browser(w, '10.3.0.2');
    await phone.signIn('emily', 'pw-emily');
    await pc.signIn('emily', 'pw-emily');
    expect((await phone.send('POST', '/api/signout-everywhere')).statusCode).toBe(200);
    expect((await pc.send('GET', '/api/whoami')).statusCode).toBe(401);
    expect((await phone.send('GET', '/api/whoami')).statusCode).toBe(401);
  });

  it('actions need X-Brigarr', async () => {
    const w = await world();
    expect((await browser(w).send('POST', '/api/signin', { username: 'james', password: 'pw-james' }, false)).statusCode).toBe(403);
  });

  it('session cookie is HttpOnly Secure SameSite=Strict', async () => {
    const w = await world();
    const res = await browser(w).signIn('james', 'pw-james');
    const set = String(res.headers['set-cookie']);
    expect(set).toContain('HttpOnly');
    expect(set).toContain('Secure');
    expect(set).toContain('SameSite=Strict');
  });
});

describe('kids profile', () => {
  async function inKids(w: World) {
    const b = browser(w);
    await b.signIn('emily', 'pw-emily');
    expect((await b.send('POST', '/api/kids-profile/on')).statusCode).toBe(409);
    expect((await b.send('POST', '/api/pin', { pin: '2468' })).statusCode).toBe(200);
    expect((await b.send('POST', '/api/kids-profile/on')).statusCode).toBe(200);
    expect((await b.whoami()).kidsProfile).toBe(true);
    return b;
  }

  it('kids profile survives sign-out and another sign-in', async () => {
    const w = await world();
    const b = await inKids(w);
    await b.send('POST', '/api/signout');
    expect((await b.send('GET', '/api/session')).json()).toEqual({ signedIn: false, kidsLocked: true });
    await b.signIn('emily', 'pw-emily');
    expect((await b.whoami()).kidsProfile).toBe(true);
    await b.send('POST', '/api/signout');
    await b.signIn('james', 'pw-james');
    expect((await b.whoami()).kidsProfile).toBe(true);
    await b.send('POST', '/api/signout-everywhere');
    await b.signIn('emily', 'pw-emily');
    expect((await b.whoami()).kidsProfile).toBe(true);
  });

  it('leaving kids profile needs the lock owner PIN', async () => {
    const w = await world();
    const b = await inKids(w);
    expect((await b.send('POST', '/api/kids-profile/off', { pin: '1111' })).statusCode).toBe(403);
    expect((await b.send('POST', '/api/kids-profile/off', { pin: '2468' })).statusCode).toBe(200);
    expect((await b.whoami()).kidsProfile).toBe(false);
    await b.send('POST', '/api/signout');
    expect((await b.send('GET', '/api/session')).json()).toEqual({ signedIn: false, kidsLocked: false });
  });

  it('a kid account cannot set a PIN or switch profiles', async () => {
    const w = await world();
    const k = browser(w);
    await k.signIn('kids', 'pw-kids');
    expect((await k.send('POST', '/api/pin', { pin: '1234' })).statusCode).toBe(403);
    expect((await k.send('POST', '/api/kids-profile/on')).statusCode).toBe(403);
  });

  it('a PIN cannot be changed from inside kids profile', async () => {
    const w = await world();
    const b = await inKids(w);
    expect((await b.send('POST', '/api/pin', { pin: '0000' })).statusCode).toBe(403);
  });

  it('wrong PIN 5 times locks for 15 minutes', async () => {
    const w = await world();
    const b = await inKids(w);
    for (let i = 0; i < 5; i++) await b.send('POST', '/api/kids-profile/off', { pin: '9999' });
    const locked = await b.send('POST', '/api/kids-profile/off', { pin: '2468' });
    expect(locked.statusCode).toBe(429);
    w.clock.t += 16 * 60_000;
    expect((await b.send('POST', '/api/kids-profile/off', { pin: '2468' })).statusCode).toBe(200);
  });

  it('pin reset needs the lock owner Jellyfin password', async () => {
    const w = await world();
    const b = await inKids(w);
    // Another account's password doesn't count (and uses up one of the 2 tries).
    expect((await b.send('POST', '/api/pin/reset', { password: 'pw-james' })).statusCode).toBe(403);
    expect((await b.send('POST', '/api/pin/reset', { password: 'pw-emily' })).statusCode).toBe(200);
    expect((await b.whoami()).kidsProfile).toBe(false);
    expect((await b.send('GET', '/api/session')).json()).toMatchObject({ signedIn: true, kidsLocked: false, pinSet: false });
  });

  it('a second tab shares the kids profile', async () => {
    const w = await world();
    const b = await inKids(w);
    const tab = await w.app.inject({ method: 'GET', url: '/api/whoami', headers: { cookie: b.rawCookie() } });
    expect(tab.json().kidsProfile).toBe(true);
  });
});
