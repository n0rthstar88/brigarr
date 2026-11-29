import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHelperServer } from '../src/server';

const TOKEN = 'a'.repeat(64);
let root: string;
let url: string;
let close: () => Promise<void>;
let lines: string[];

beforeEach(async () => {
  const base = mkdtempSync(join(tmpdir(), 'helper-srv-'));
  root = join(base, 'data', 'Media-Server');
  mkdirSync(join(root, 'Anime', 'x'), { recursive: true });
  writeFileSync(join(root, 'Anime', 'x', 'tvshow.nfo'), 'x');
  lines = [];
  const server = createHelperServer({ token: TOKEN, roots: [root], backupDir: join(base, 'b'), dryRun: false, log: (l) => lines.push(l) });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => new Promise((r) => server.close(() => r()));
});
afterEach(() => close());

const post = (path: string, body: unknown, token: string | null = TOKEN) =>
  fetch(url + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });

describe('helper server', () => {
  it('refuses a missing or wrong token and changes nothing', async () => {
    const nfo = join(root, 'Anime', 'x', 'tvshow.nfo');
    expect((await post('/v1/remove-metadata', { paths: [nfo] }, null)).status).toBe(401);
    expect((await post('/v1/remove-metadata', { paths: [nfo] }, 'b'.repeat(64))).status).toBe(401);
    expect(existsSync(nfo)).toBe(true);
  });

  it('removes metadata with the token and logs without the token', async () => {
    const nfo = join(root, 'Anime', 'x', 'tvshow.nfo');
    const res = await post('/v1/remove-metadata', { paths: [nfo] });
    expect(res.status).toBe(200);
    expect((await res.json()).removed).toEqual([nfo]);
    expect(existsSync(nfo)).toBe(false);
    expect(lines.join('\n')).toContain('remove-metadata');
    expect(lines.join('\n')).not.toContain(TOKEN);
  });

  it('answers 400 for a refused path, 404 for unknown routes, 413 for a big body', async () => {
    expect((await post('/v1/remove-metadata', { paths: ['/etc/passwd'] })).status).toBe(400);
    expect((await post('/v1/docker', {})).status).toBe(404);
    expect((await post('/v1/mkdir', { path: 'x'.repeat(70_000) })).status).toBe(413);
  });

  it('health needs no token', async () => {
    const res = await fetch(url + '/v1/health');
    expect(await res.json()).toEqual({ ok: true, dryRun: false });
  });
});
