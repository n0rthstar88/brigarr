import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { gateConnections, inCidr, parseCidr } from '../src/server/net-gate';

describe('net gate', () => {
  it('matches IPv4 and IPv4-mapped addresses inside the subnet only', () => {
    const c = parseCidr('172.30.93.0/24');
    expect(inCidr('172.30.93.7', c)).toBe(true);
    expect(inCidr('::ffff:172.30.93.250', c)).toBe(true);
    expect(inCidr('172.30.94.1', c)).toBe(false);
    expect(inCidr('::1', c)).toBe(false);
    expect(inCidr(undefined, c)).toBe(false);
  });

  it('refuses bad subnets', () => {
    expect(() => parseCidr('172.30.93.0')).toThrow();
    expect(() => parseCidr('172.30.300.0/24')).toThrow();
    expect(() => parseCidr('172.30.93.0/33')).toThrow();
  });

  async function served(mode: 'refuse' | 'only', cidr: string): Promise<string> {
    const app = Fastify();
    app.get('/x', async () => 'ok');
    gateConnections(app.server, parseCidr(cidr), mode);
    await app.listen({ host: '127.0.0.1', port: 0 });
    const port = (app.server.address() as { port: number }).port;
    try {
      return await fetch(`http://127.0.0.1:${port}/x`).then((r) => r.text(), () => 'closed');
    } finally {
      await app.close();
    }
  }

  it('refuse drops connections from the subnet and lets others in', async () => {
    expect(await served('refuse', '127.0.0.0/8')).toBe('closed');
    expect(await served('refuse', '10.0.0.0/8')).toBe('ok');
  });

  it('only lets the subnet in', async () => {
    expect(await served('only', '127.0.0.0/8')).toBe('ok');
    expect(await served('only', '10.0.0.0/8')).toBe('closed');
  });
});
