import { INVALID_INVITE, NAME_TAKEN } from '@brigarr/contracts';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { maskJoinUrl, registerJoin, type JoinAdmin } from '../src/server/join';

const GOOD = 'g'.repeat(43);

async function world(o: { adminDown?: boolean } = {}) {
  const calls: string[] = [];
  const admin: JoinAdmin = {
    inviteCheck: async (code) => { calls.push('check'); if (o.adminDown) throw Object.assign(new Error('down'), { status: 503 }); return code === GOOD ? { ok: true, kind: 'regular' } : { ok: false }; },
    inviteAccept: async (b) => {
      calls.push(`accept ${b.username}`);
      if (o.adminDown) throw Object.assign(new Error("Brigarr's admin isn't answering right now."), { status: 503 });
      if (b.code !== GOOD) throw Object.assign(new Error(INVALID_INVITE), { status: 410 });
      if (b.username === 'taken') throw Object.assign(new Error(NAME_TAKEN), { status: 409 });
      return { ok: true, username: b.username };
    },
  };
  const app = Fastify({ trustProxy: false });
  let t = Date.parse('2026-11-26T10:00:00Z');
  registerJoin(app, {
    admin,
    signInWith: async (_req, username) => { calls.push(`signin ${username}`); return { ok: true, session: { signedIn: true, kidsLocked: false } as never }; },
    now: () => t,
  });
  return { app, calls, later: (ms: number) => { t += ms; } };
}
const post = (app: Awaited<ReturnType<typeof world>>['app'], url: string, body: unknown, ip = '10.0.0.1') =>
  app.inject({ method: 'POST', url, payload: body as object, remoteAddress: ip });

describe('guest join', () => {
  it('bad or used code → INVALID_INVITE for every case', async () => {
    const w = await world();
    expect((await post(w.app, '/api/join/check', { code: 'x'.repeat(43) })).json()).toEqual({ ok: false, error: INVALID_INVITE });
    expect((await post(w.app, '/api/join/check', { code: 'short' })).json()).toEqual({ ok: false, error: INVALID_INVITE });
    const r = await post(w.app, '/api/join', { code: 'x'.repeat(43), username: 'sam', password: 'long enough pw' });
    expect(r.statusCode).toBe(410);
    expect(r.json()).toEqual({ error: INVALID_INVITE });
    expect((await post(w.app, '/api/join/check', { code: GOOD })).json()).toEqual({ ok: true, kind: 'regular' });
  });

  it('rules are checked before the admin is asked', async () => {
    const w = await world();
    expect((await post(w.app, '/api/join', { code: GOOD, username: 'a b', password: 'long enough pw' })).statusCode).toBe(400);
    expect((await post(w.app, '/api/join', { code: GOOD, username: 'sam', password: 'short' })).statusCode).toBe(400);
    expect(w.calls).toEqual([]);
  });

  it('taken name → 409 with the admin\'s text', async () => {
    const w = await world();
    const r = await post(w.app, '/api/join', { code: GOOD, username: 'taken', password: 'long enough pw' });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: NAME_TAKEN });
  });

  it('success signs in and returns firstRun', async () => {
    const w = await world();
    const r = await post(w.app, '/api/join', { code: GOOD, username: 'sam', password: 'long enough pw' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ signedIn: true, kidsLocked: false, firstRun: true });
    expect(w.calls).toEqual(['accept sam', 'signin sam']);
  });

  it('admin down → 503 "Brigarr can\'t make accounts right now"', async () => {
    const w = await world({ adminDown: true });
    const r = await post(w.app, '/api/join', { code: GOOD, username: 'sam', password: 'long enough pw' });
    expect(r.statusCode).toBe(503);
    expect(r.json().error).toMatch(/^Brigarr can't make accounts right now/);
  });

  it('join is rate limited', async () => {
    const w = await world();
    for (let i = 0; i < 10; i++) await post(w.app, '/api/join/check', { code: 'x'.repeat(43) });
    const before = w.calls.length;
    expect((await post(w.app, '/api/join/check', { code: GOOD })).statusCode).toBe(429);
    expect(w.calls.length).toBe(before);
    expect((await post(w.app, '/api/join/check', { code: GOOD }, '10.0.0.2')).statusCode).toBe(200);
    w.later(16 * 60_000);
    expect((await post(w.app, '/api/join/check', { code: GOOD })).statusCode).toBe(200);
    // per code: 5 failed accepts on one code within 15 min → 429, from any IP
    const v = await world();
    for (let i = 0; i < 5; i++) await post(v.app, '/api/join', { code: GOOD, username: 'taken', password: 'long enough pw' }, `10.1.0.${i}`);
    expect((await post(v.app, '/api/join', { code: GOOD, username: 'sam', password: 'long enough pw' }, '10.2.0.1')).statusCode).toBe(429);
  });

  it('invite codes are masked in logged URLs', () => {
    expect(maskJoinUrl(`/join/${GOOD}`)).toBe('/join/…');
    expect(maskJoinUrl(`/join/${GOOD}?x=1`)).toBe('/join/…?x=1');
    expect(maskJoinUrl('/title/movie/5')).toBe('/title/movie/5');
  });
});
