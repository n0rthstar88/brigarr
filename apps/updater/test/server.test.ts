import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { Busy } from '../src/jobs';
import { createUpdaterServer } from '../src/server';

const TOKEN = 't'.repeat(40);
async function serve(allowedFrom = ['127.0.0.1']) {
  const calls: string[] = [];
  const jobs = {
    dryRun: true,
    status: async () => [{ service: 'sonarr' }] as never,
    check: async () => [] as never,
    disk: async () => ({ freeBytes: 5 }),
    update: (s: string) => { calls.push(`update ${s}`); if (s !== 'sonarr') throw new Error(`not a covered service: ${s}`); if (calls.length > 2) throw new Busy('Another update is still running.'); return { id: 'j1' } as never; },
    rollback: (s: string, o: { restoreConfig: boolean }) => { calls.push(`rollback ${s} ${o.restoreConfig}`); return { id: 'j2' } as never; },
    job: (id: string) => (id === 'j1' ? ({ id } as never) : null),
    current: () => null,
    lastAll: () => ({}),
  };
  const server = createUpdaterServer({ token: TOKEN, allowedFrom, jobs, tls: null, version: '0.10.0', log: () => undefined });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const req = (path: string, o: { method?: string; body?: unknown; token?: string | null } = {}) =>
    fetch(`${base}${path}`, {
      method: o.method ?? 'GET',
      headers: { ...(o.token === null ? {} : { authorization: `Bearer ${o.token ?? TOKEN}` }), 'content-type': 'application/json' },
      ...(o.body !== undefined ? { body: JSON.stringify(o.body) } : {}),
    }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }), () => ({ status: 0, body: null }));
  return { server, req, calls, close: () => new Promise((r) => server.close(r)) };
}

describe('updater server', () => {
  it('health is open, everything else needs the token', async () => {
    const s = await serve();
    expect(await s.req('/v1/health', { token: null })).toEqual({ status: 200, body: { ok: true, version: '0.10.0', dryRun: true } });
    expect((await s.req('/v1/status', { token: null })).status).toBe(401);
    expect((await s.req('/v1/status', { token: 'x'.repeat(40) })).status).toBe(401);
    expect((await s.req('/v1/status')).body).toEqual([{ service: 'sonarr' }]);
    await s.close();
  });
  it('loopback still needs the token for actions', async () => {
    const s = await serve(['10.9.9.9']);
    expect((await s.req('/v1/health', { token: null })).status).toBe(200);
    expect((await s.req('/v1/status', { token: null })).status).toBe(401);
    await s.close();
  });
  it('only listed services; names never reach a shell', async () => {
    const s = await serve();
    expect((await s.req('/v1/update', { method: 'POST', body: { service: 'sonarr; rm -rf /' } })).status).toBe(400);
    expect((await s.req('/v1/update', { method: 'POST', body: { service: 42 } })).status).toBe(400);
    expect(await s.req('/v1/update', { method: 'POST', body: { service: 'sonarr' } })).toEqual({ status: 202, body: { id: 'j1' } });
    expect((await s.req('/v1/rollback', { method: 'POST', body: { service: 'sonarr', restoreConfig: true } })).body).toEqual({ id: 'j2' });
    expect(s.calls).toEqual(['update sonarr; rm -rf /', 'update sonarr', 'rollback sonarr true']);
    await s.close();
  });
  it('unknown routes 404; jobs by id', async () => {
    const s = await serve();
    expect((await s.req('/v1/compose/up', { method: 'POST', body: {} })).status).toBe(404);
    expect((await s.req('/v1/jobs/j1')).body).toEqual({ id: 'j1' });
    expect((await s.req('/v1/jobs/nope')).status).toBe(404);
    await s.close();
  });
  it('busy → 409', async () => {
    const s = await serve();
    await s.req('/v1/update', { method: 'POST', body: { service: 'sonarr' } });
    await s.req('/v1/update', { method: 'POST', body: { service: 'sonarr' } });
    const r = await s.req('/v1/update', { method: 'POST', body: { service: 'sonarr' } });
    expect(r).toEqual({ status: 409, body: { error: 'Another update is still running.' } });
    await s.close();
  });
});

describe('address gate', () => {
  it("the container's own health check (loopback) gets in; the token still guards actions", async () => {
    const { isAllowed } = await import('../src/server');
    const set = new Set(['192.0.2.216']);
    expect(isAllowed('127.0.0.1', set)).toBe(true);
    expect(isAllowed('::1', set)).toBe(true);
    expect(isAllowed('::ffff:192.0.2.216', set)).toBe(true);
    expect(isAllowed('192.0.2.50', set)).toBe(false);
  });
});
