import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { clientIpOf, clientOf, createTraffic, registerTraffic, trustedBy } from '../src/server/traffic';

const trusted = trustedBy(['192.0.2.213']);
const req = (peer: string, h: Record<string, string> = {}) => ({ socket: { remoteAddress: peer }, headers: h });

describe('client identity', () => {
  const tunnel = trustedBy(['192.0.2.55']);
  const req = (peer: string, ip: string, h: Record<string, string> = {}) => ({ ip, socket: { remoteAddress: peer }, headers: h });
  it('Cloudflare headers believed only from NPM with cloudflared as the hop before it', () => {
    const h = { 'cf-connecting-ip': '203.0.113.9', 'cf-ipcountry': 'DE' };
    expect(clientOf(req('192.0.2.213', '192.0.2.55', h), trusted, tunnel)).toEqual({ ip: '203.0.113.9', country: 'DE' });
    expect(clientOf(req('::ffff:192.0.2.213', '192.0.2.55', h), trusted, tunnel)).toEqual({ ip: '203.0.113.9', country: 'DE' });
  });
  it('a LAN client through NPM keeps its own (forwarded) IP and no country, whatever it sends', () => {
    const h = { 'cf-connecting-ip': '203.0.113.9', 'cf-ipcountry': 'DE' };
    expect(clientOf(req('192.0.2.213', '192.0.2.77', h), trusted, tunnel)).toEqual({ ip: '192.0.2.77', country: null });
    expect(clientOf(req('192.0.2.213', '192.0.2.77'), trusted, tunnel)).toEqual({ ip: '192.0.2.77', country: null });
  });
  it('not through NPM: the socket address, headers ignored', () => {
    expect(clientOf(req('192.0.2.50', '192.0.2.50', { 'cf-connecting-ip': '203.0.113.9' }), trusted, tunnel)).toEqual({ ip: '192.0.2.50', country: null });
  });
  it('a Cloudflare IP header that is not an IP is ignored', () => {
    expect(clientOf(req('192.0.2.213', '192.0.2.55', { 'cf-connecting-ip': 'a|b', 'cf-ipcountry': 'DE' }), trusted, tunnel)).toEqual({ ip: '192.0.2.55', country: null });
    expect(clientOf(req('192.0.2.213', '192.0.2.55', { 'cf-connecting-ip': '2001:db8::1' }), trusted, tunnel)).toEqual({ ip: '2001:db8::1', country: null });
  });
  it('CIDR in TRUST_PROXY', () => {
    expect(trustedBy(['172.30.0.0/16'])('172.30.4.5')).toBe(true);
    expect(trustedBy(['172.30.0.0/16'])('172.31.4.5')).toBe(false);
  });
});

describe('traffic counters', () => {
  it('counts per minute and keeps 60', () => {
    let t = Date.parse('2026-11-26T20:00:10Z');
    const tr = createTraffic({ now: () => t });
    for (const ip of ['A', 'A', 'A', 'B']) tr.seen({ ip, country: 'US' });
    expect(tr.snapshot().minutes).toEqual([{ minute: '2026-11-26T20:00', requests: 4, topIp: 'A', topIpCount: 3, nonUs: 0, failedSignIns: 0 }]);
    t += 61 * 60_000;
    tr.seen({ ip: 'C', country: 'US' });
    const m = tr.snapshot().minutes;
    expect(m.map((x) => x.minute)).toEqual(['2026-11-26T21:01']);
  });
  it('non-US counted only when the country is known', () => {
    const tr = createTraffic();
    tr.seen({ ip: 'A', country: 'US' });
    tr.seen({ ip: 'A', country: null });
    tr.seen({ ip: 'A', country: 'XX' });
    tr.seen({ ip: 'A', country: 'DE' });
    expect(tr.snapshot().minutes[0]!.nonUs).toBe(1);
  });
  it('failed sign-ins counted; health not counted', async () => {
    const tr = createTraffic();
    const app = Fastify();
    registerTraffic(app, tr, trusted, trustedBy([]));
    app.post('/api/signin', async (_r, reply) => reply.code(401).send({ error: 'no' }));
    app.get('/api/health', async () => ({ ok: true }));
    app.get('/x', async () => 'x');
    await app.inject({ method: 'POST', url: '/api/signin' });
    await app.inject({ url: '/api/health' });
    await app.inject({ url: '/x' });
    const [m] = tr.snapshot().minutes;
    expect(m).toMatchObject({ requests: 2, failedSignIns: 1 });
  });
});

describe('limits key on the visitor IP (phase 7c)', () => {
  it('clientIpOf gives the Cloudflare IP through the trusted proxy, else Fastify ip', async () => {
    const app = Fastify({ trustProxy: ['192.0.2.213'] });
    registerTraffic(app, createTraffic(), trusted, trustedBy(['192.0.2.55']));
    app.get('/who', async (req) => clientIpOf(req));
    const via = (xff: string, h: Record<string, string> = {}) => app.inject({ url: '/who', remoteAddress: '192.0.2.213', headers: { 'x-forwarded-for': xff, ...h } });
    expect((await via('203.0.113.9, 192.0.2.55', { 'cf-connecting-ip': '203.0.113.9' })).body).toBe('203.0.113.9');
    expect((await via('192.0.2.77', { 'cf-connecting-ip': '1.2.3.4' })).body).toBe('192.0.2.77');
    expect((await via('192.0.2.77')).body).toBe('192.0.2.77');
    expect((await app.inject({ url: '/who', remoteAddress: '192.0.2.50', headers: { 'cf-connecting-ip': '203.0.113.9' } })).body).toBe('192.0.2.50');
    const bare = Fastify();
    bare.get('/who', async (req) => clientIpOf(req));
    expect((await bare.inject({ url: '/who', remoteAddress: '192.0.2.60' })).body).toBe('192.0.2.60');
  });
});

describe('the traffic hook runs before the security hook (final review I3)', () => {
  it('a POST refused for a missing x-brigarr header is still counted', async () => {
    const { buildGuestServer } = await import('../src/server/routes');
    const tr = createTraffic();
    const app = await buildGuestServer({
      version: 't', traffic: { counter: tr, trusted, tunnel: trustedBy([]) },
      auth: { register: async () => {}, routes: () => {}, currentViewer: async () => null, requireGuest: async () => {} },
      catalog: {} as never, images: {} as never, imageKey: Buffer.alloc(32),
    } as never);
    const r = await app.inject({ method: 'POST', url: '/api/signin', payload: {} });
    expect(r.statusCode).toBe(403);
    expect(tr.snapshot().minutes[0]!.requests).toBe(1);
  });
});
