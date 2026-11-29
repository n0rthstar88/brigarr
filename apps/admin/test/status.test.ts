import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { openDb } from '../src/server/db';
import { createHeartbeats } from '../src/server/heartbeats';
import { buildStatus, registerStatusRoute } from '../src/server/status';

const base = () => ({ version: '0.12.0', heartbeats: createHeartbeats({ startedAt: Date.now() }), db: openDb(':memory:') });

describe('status parts', () => {
  it('db part reads', async () => {
    const d = base();
    expect((await buildStatus(d)).parts.db).toEqual({ state: 'ok', text: 'db ok' });
    d.db.close();
    expect((await buildStatus(d)).parts.db).toEqual({ state: 'crit', text: "database can't be read" });
  });
  it('discord part', async () => {
    const at = async (s: { mode: string; connected: boolean; lastError: string | null } | undefined) => (await buildStatus({ ...base(), ...(s ? { discord: () => s } : {}) })).parts.discord;
    expect(await at({ mode: 'bot', connected: true, lastError: null })).toEqual({ state: 'ok', text: 'discord connected' });
    expect(await at({ mode: 'bot', connected: false, lastError: 'sign-in: bad token' })).toEqual({ state: 'warn', text: 'discord not connected: sign-in: bad token' });
    expect(await at({ mode: 'webhook', connected: true, lastError: null })).toEqual({ state: 'ok', text: 'discord webhook' });
    expect(await at(undefined)).toBeUndefined();
  });
  it('updater part', async () => {
    expect((await buildStatus({ ...base(), updater: async () => { throw new Error('x'); } })).parts.updater).toEqual({ state: 'warn', text: 'updater not answering' });
    expect((await buildStatus({ ...base(), updater: async () => ({ ok: true }) })).parts.updater).toEqual({ state: 'ok', text: 'updater ok' });
    expect((await buildStatus(base())).parts.updater).toBeUndefined();
  });
  it('writes part says all off', async () => {
    expect((await buildStatus({ ...base(), writes: () => ({ stage: 'off', on: [], invites: 'off' }) })).parts.writes).toEqual({ state: 'ok', text: 'stage off; writes: all off' });
    expect((await buildStatus(base())).parts.writes).toBeUndefined();
  });
  it('writes part lists what is on and invites mode', async () => {
    expect((await buildStatus({ ...base(), writes: () => ({ stage: 'all', on: ['sonarr', 'radarr'], invites: 'test' }) })).parts.writes).toEqual({ state: 'ok', text: 'stage all; writes on: sonarr, radarr; invites test' });
    expect((await buildStatus({ ...base(), writes: () => ({ stage: 'setup', on: ['sonarr', 'radarr', 'jellyfin', 'seerr'], invites: 'off' }) })).parts.writes).toEqual({ state: 'ok', text: 'stage setup; writes on: sonarr, radarr, jellyfin, seerr' });
    expect((await buildStatus({ ...base(), writes: () => ({ stage: 'off', on: [], invites: 'on' }) })).parts.writes).toEqual({ state: 'ok', text: 'stage off; writes: all off; invites on' });
  });
  it('version and no traffic without a guest', async () => {
    const a = await buildStatus(base());
    expect(a.version).toBe('0.12.0');
    expect(a.traffic).toBeNull();
  });
});

describe('status route', () => {
  async function app() {
    const a = Fastify();
    registerStatusRoute(a, { token: 't'.repeat(32), allowedFrom: new Set(['192.0.2.214']), build: async () => ({ version: 'v', parts: {}, traffic: null }) });
    return a;
  }
  it('token and address', async () => {
    const a = await app();
    const auth = { authorization: `Bearer ${'t'.repeat(32)}` };
    expect((await a.inject({ url: '/api/status', headers: auth, remoteAddress: '192.0.2.214' })).json()).toEqual({ version: 'v', parts: {}, traffic: null });
    expect((await a.inject({ url: '/api/status', headers: { authorization: 'Bearer nope' }, remoteAddress: '192.0.2.214' })).statusCode).toBe(404);
    expect((await a.inject({ url: '/api/status', headers: auth, remoteAddress: '192.0.2.50' })).statusCode).toBe(404);
    expect((await a.inject({ url: '/api/status', remoteAddress: '192.0.2.214' })).statusCode).toBe(404);
    expect((await a.inject({ url: '/api/status', headers: auth, remoteAddress: '::ffff:192.0.2.214' })).statusCode).toBe(200);
  });
});

describe('status traffic (phase 7c)', () => {
  const M = (min: number, o: Partial<{ requests: number; topIp: string | null; topIpCount: number; nonUs: number; failedSignIns: number }> = {}) =>
    ({ minute: new Date(NOW - min * 60_000).toISOString().slice(0, 16), requests: 10, topIp: '203.0.113.9', topIpCount: 2, nonUs: 0, failedSignIns: 0, ...o });
  const NOW = Date.parse('2026-11-26T21:00:30Z');
  const at = async (minutes: ReturnType<typeof M>[], lastPushAgoMs = 30_000) =>
    buildStatus({ ...base(), now: () => NOW, guest: () => ({ lastPush: NOW - lastPushAgoMs, snapshot: { at: '', minutes } }) });

  it('traffic worst minute of the last 15', async () => {
    let a = await at([M(1, { requests: 100 }), M(5, { requests: 3_500 }), M(20, { requests: 50_000 })]);
    expect(a.traffic).toMatchObject({ state: 'warn', worst: { requests: 3_500 } });
    a = await at([M(2, { topIpCount: 250, topIp: '198.51.100.7' })]);
    expect(a.traffic!.state).toBe('warn');
    expect(a.traffic!.text).toContain('198.51.100.7');
    a = await at([M(2, { topIpCount: 150 })]);
    expect(a.traffic!.text).not.toContain('203.0.113.9');
    expect((await at([M(2, { topIpCount: 700 })])).traffic!.state).toBe('crit');
    expect((await at([M(1, { requests: 11_000 })])).traffic!.state).toBe('crit');
    expect((await at([M(1, { failedSignIns: 11 }), M(9, { failedSignIns: 10 })])).traffic).toMatchObject({ state: 'warn', worst: { failedSignIns15: 21 } });
    expect((await at([M(1, { failedSignIns: 101 })])).traffic!.state).toBe('crit');
    const nonUs = await at([M(3, { nonUs: 1 })]);
    expect(nonUs.traffic!.state).toBe('warn');
    expect(nonUs.traffic!.text).toContain('1 visit from outside the US got through');
    expect((await at([M(1)])).traffic).toMatchObject({ state: 'ok', worst: { requests: 10, topIpCount: 2, nonUs: 0, failedSignIns15: 0 } });
  });

  it('guest silent 3 minutes → crit; waiting at start', async () => {
    expect((await at([], 30_000)).parts.guest).toEqual({ state: 'ok', text: 'guest ok' });
    expect((await at([], 3 * 60_000 + 1_000)).parts.guest).toEqual({ state: 'crit', text: "guest site hasn't reported for 3 min" });
    const fresh = await buildStatus({ ...base(), now: () => NOW, startedAt: NOW - 60_000, guest: () => ({ lastPush: null, snapshot: null }) });
    expect(fresh.parts.guest).toEqual({ state: 'ok', text: 'waiting for the guest site' });
    expect(fresh.traffic).toBeNull();
    const late = await buildStatus({ ...base(), now: () => NOW, startedAt: NOW - 4 * 60_000, guest: () => ({ lastPush: null, snapshot: null }) });
    expect(late.parts.guest!.state).toBe('crit');
  });
});
