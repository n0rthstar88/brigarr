import { describe, expect, it, vi } from 'vitest';
import { HelperClient } from '../src/helper';

const TOKEN = 'h'.repeat(64);

function setup(allowedHosts: ReadonlySet<string>, answer: unknown = { ok: true }) {
  const calls: { url: string; method: string; body: unknown; auth: string | null }[] = [];
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined, auth: new Headers(init?.headers).get('Authorization') });
    return Response.json(answer);
  }) as unknown as typeof fetch;
  return { client: new HelperClient({ url: 'http://brigarr-helper:8791', token: TOKEN, allowedHosts, fetchImpl }), calls };
}

describe('HelperClient', () => {
  it('sends the token and the paths', async () => {
    const { client, calls } = setup(new Set(['brigarr-helper']), { removed: ['/data/a/tvshow.nfo'], backedUp: ['/backups/x'], dryRun: false });
    expect(await client.removeMetadata(['/data/a/tvshow.nfo'])).toEqual({ removed: ['/data/a/tvshow.nfo'], backedUp: ['/backups/x'], dryRun: false });
    expect(calls[0]).toEqual({ url: 'http://brigarr-helper:8791/v1/remove-metadata', method: 'POST', body: { paths: ['/data/a/tvshow.nfo'] }, auth: `Bearer ${TOKEN}` });
    const m = setup(new Set(['brigarr-helper']), { path: '/data/x', created: true, dryRun: false });
    await m.client.mkdir('/data/x');
    expect(m.calls[0]!.body).toEqual({ path: '/data/x' });
  });

  it('helper client refused when host not in WRITE_HOSTS', async () => {
    const { client, calls } = setup(new Set());
    await expect(client.removeMetadata(['/data/a/tvshow.nfo'])).rejects.toThrow('writes are off');
    await expect(client.mkdir('/data/x')).rejects.toThrow('writes are off');
    expect(calls).toHaveLength(0);
  });
});
