import type { Server } from 'node:net';

/** An IPv4 subnet, e.g. the guest-admin Docker network. */
export interface Cidr { base: number; mask: number }

function ip4(s: string): number | null {
  const p = s.split('.');
  if (p.length !== 4) return null;
  let n = 0;
  for (const x of p) {
    if (!/^\d{1,3}$/.test(x) || Number(x) > 255) return null;
    n = n * 256 + Number(x);
  }
  return n >>> 0;
}

export function parseCidr(s: string): Cidr {
  const m = /^([\d.]+)\/(\d{1,2})$/.exec(s.trim());
  const ip = m ? ip4(m[1]!) : null;
  const bits = m ? Number(m[2]) : NaN;
  if (ip === null || !(bits >= 0 && bits <= 32)) throw new Error(`not an IPv4 subnet: ${s}`);
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return { base: (ip & mask) >>> 0, mask };
}

export function inCidr(addr: string | undefined, c: Cidr): boolean {
  if (!addr) return false;
  const ip = ip4(addr.startsWith('::ffff:') ? addr.slice(7) : addr);
  return ip !== null && ((ip & c.mask) >>> 0) === c.base;
}

/**
 * Drops TCP connections before TLS or HTTP by where they come from:
 * 'refuse' = never from this subnet (the main admin site vs the guest piece),
 * 'only' = only from this subnet (the internal API, for the guest piece alone).
 */
export function gateConnections(server: Server, c: Cidr, mode: 'refuse' | 'only'): void {
  server.prependListener('connection', (sock) => {
    if (inCidr(sock.remoteAddress, c) === (mode === 'refuse')) sock.destroy();
  });
}
