import type { TrafficMinute, TrafficSnapshot } from '@brigarr/contracts';
import { isIP } from 'node:net';
import type { FastifyInstance, FastifyRequest } from 'fastify';

/** Phase 7c: who visits the guest site, counted per minute (60 kept) for Checkmk via the admin's status page. */

const KEEP_MIN = 60;
const bare = (a: string | undefined): string => (a ?? '').replace(/^::ffff:/, '');
const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);

/** The TRUST_PROXY list (exact IPv4 or a.b.c.d/n) as a test. */
export function trustedBy(list: string[]): (addr: string) => boolean {
  const nets = list.map((p) => {
    const [ip, bits] = p.split('/');
    const n = ip!.split('.').reduce((a, x) => (a << 8) + Number(x), 0) >>> 0;
    const b = bits === undefined ? 32 : Number(bits);
    const mask = b === 0 ? 0 : (~0 << (32 - b)) >>> 0;
    return { net: (n & mask) >>> 0, mask };
  });
  return (addr) => {
    const a = bare(addr);
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(a)) return false;
    const n = a.split('.').reduce((x, y) => (x << 8) + Number(y), 0) >>> 0;
    return nets.some((c) => ((n & c.mask) >>> 0) === c.net);
  };
}

/**
 * Cloudflare's visitor IP and country, believed only when the connection comes from the trusted proxy (NPM) AND the hop
 * before NPM is cloudflared (CF_TUNNEL_FROM): a LAN/Tailscale client reaching NPM directly can't pick its own IP.
 * Otherwise the forwarded IP (`req.ip`, Fastify's trustProxy) and no country.
 */
export function clientOf(
  req: { ip: string; socket: { remoteAddress?: string }; headers: Record<string, string | string[] | undefined> },
  trusted: (addr: string) => boolean, tunnel: (addr: string) => boolean,
): { ip: string; country: string | null } {
  const peer = bare(req.socket.remoteAddress);
  const hop = bare(req.ip) || peer;
  if (!trusted(peer) || !tunnel(hop)) return { ip: hop, country: null };
  const ip = one(req.headers['cf-connecting-ip'])?.trim() ?? '';
  if (!isIP(ip)) return { ip: hop, country: null };
  const country = one(req.headers['cf-ipcountry'])?.trim().toUpperCase();
  return { ip, country: country && /^[A-Z0-9]{2}$/.test(country) && country !== 'XX' ? country : null };
}

export function createTraffic(o: { now?: () => number } = {}) {
  const now = o.now ?? Date.now;
  const buckets = new Map<string, { requests: number; ips: Map<string, number>; nonUs: number; failedSignIns: number }>();
  const key = (): string => new Date(now()).toISOString().slice(0, 16);
  function bucket() {
    const k = key();
    let b = buckets.get(k);
    if (!b) {
      b = { requests: 0, ips: new Map(), nonUs: 0, failedSignIns: 0 };
      buckets.set(k, b);
      const cut = new Date(now() - KEEP_MIN * 60_000).toISOString().slice(0, 16);
      for (const old of buckets.keys()) if (old <= cut) buckets.delete(old);
    }
    return b;
  }
  return {
    seen(c: { ip: string; country: string | null }): void {
      const b = bucket();
      b.requests++;
      b.ips.set(c.ip, (b.ips.get(c.ip) ?? 0) + 1);
      if (c.country && c.country !== 'US' && c.country !== 'XX') b.nonUs++;
    },
    failedSignIn(): void { bucket().failedSignIns++; },
    snapshot(): TrafficSnapshot {
      bucket();
      const minutes: TrafficMinute[] = [...buckets.entries()].sort(([a], [b]) => a.localeCompare(b)).filter(([, b]) => b.requests || b.failedSignIns).map(([minute, b]) => {
        let topIp: string | null = null;
        let topIpCount = 0;
        for (const [ip, n] of b.ips) if (n > topIpCount) { topIp = ip; topIpCount = n; }
        return { minute, requests: b.requests, topIp, topIpCount, nonUs: b.nonUs, failedSignIns: b.failedSignIns };
      });
      return { at: new Date(now()).toISOString(), minutes };
    },
  };
}
export type Traffic = ReturnType<typeof createTraffic>;

/** Counts every request but the health check, and failed sign-ins (a 401 from POST /api/signin). */
const CLIENT = Symbol('brigarr.client');
type WithClient = FastifyRequest & { [CLIENT]?: string };

/** The visitor's IP for limits: Cloudflare's, through the trusted proxy (set by registerTraffic); else Fastify's. */
export function clientIpOf(req: FastifyRequest): string {
  return (req as WithClient)[CLIENT] ?? req.ip;
}

export function registerTraffic(app: FastifyInstance, traffic: Traffic, trusted: (addr: string) => boolean, tunnel: (addr: string) => boolean): void {
  app.addHook('onRequest', async (req) => {
    const c = clientOf({ ip: req.ip, socket: req.raw.socket, headers: req.headers }, trusted, tunnel);
    (req as WithClient)[CLIENT] = c.ip;
    if (req.url.split('?')[0] !== '/api/health') traffic.seen(c);
  });
  app.addHook('onResponse', async (req, reply) => {
    if (req.method === 'POST' && req.url.split('?')[0] === '/api/signin' && reply.statusCode === 401) traffic.failedSignIn();
  });
}
