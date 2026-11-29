import { describe, expect, it } from 'vitest';
import { SabClient } from '../src/sabnzbd';

const KEY = 'sab-secret-key-123';
const SERVERS = {
  config: {
    servers: [
      { name: 'news.giganews.com', displayname: 'news.giganews.com', host: 'news.giganews.com', port: 563, username: 'giga-user', password: '*****', connections: 30, ssl: 1, enable: 1, priority: 1 },
      { name: 'news.newshosting.com', displayname: 'Newshosting', host: 'news.newshosting.com', port: 563, username: 'nh-user', password: '', connections: 100, ssl: 1, enable: 0, priority: 2 },
    ],
  },
};

type Call = { url: URL; method: string; form: Record<string, string> };

function setup(opts: { allowed?: ReadonlySet<string>; reply?: (u: URL) => unknown } = {}) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const form: Record<string, string> = {};
    if (init?.body instanceof FormData) for (const [k, v] of init.body.entries()) form[k] = String(v);
    calls.push({ url: u, method: init?.method ?? 'GET', form });
    const mode = u.searchParams.get('mode');
    const name = u.searchParams.get('name');
    if (opts.reply) return Response.json(opts.reply(u));
    if (mode === 'get_config') return Response.json(SERVERS);
    if (mode === 'config' && name === 'create_backup') return Response.json({ value: { result: true, message: '/config/backups/sabnzbd_config_2026.11.28.zip' } });
    if (mode === 'config' && name === 'test_server') return Response.json({ value: { result: true, message: 'Connection Successful!' } });
    return Response.json({ status: true });
  }) as unknown as typeof fetch;
  const sab = new SabClient({ url: 'http://sab.test:8080', apiKey: KEY, allowedHosts: opts.allowed ?? new Set(['sab.test']), fetchImpl });
  return { sab, calls };
}

const input = { name: 'news.giganews.com', host: 'news.giganews.com', port: 563, ssl: true, username: 'giga-user', connections: 30, priority: 1, enabled: true };

describe('SabClient Usenet servers', () => {
  it('servers() never returns the password', async () => {
    const { sab, calls } = setup();
    const list = await sab.servers();
    expect(list).toEqual([
      { name: 'news.giganews.com', host: 'news.giganews.com', port: 563, ssl: true, username: 'giga-user', password: { set: true }, connections: 30, priority: 1, enabled: true },
      { name: 'news.newshosting.com', host: 'news.newshosting.com', port: 563, ssl: true, username: 'nh-user', password: { set: false }, connections: 100, priority: 2, enabled: false },
    ]);
    expect(JSON.stringify(list)).not.toContain('*****');
    expect(calls[0]!.url.searchParams.get('section')).toBe('servers');
    expect(calls[0]!.method).toBe('GET');
  });

  it('saveServer without password does not send one', async () => {
    const { sab, calls } = setup();
    await sab.saveServer(input);
    const c = calls[0]!;
    expect(c.method).toBe('POST');
    expect(c.url.searchParams.get('mode')).toBe('set_config');
    expect(c.url.searchParams.get('section')).toBe('servers');
    expect(c.form).toMatchObject({ keyword: 'news.giganews.com', host: 'news.giganews.com', port: '563', ssl: '1', username: 'giga-user', connections: '30', priority: '1', enable: '1' });
    expect('password' in c.form).toBe(false);
  });

  it('saveServer with a password sends it once, in the body and never in the URL', async () => {
    const { sab, calls } = setup();
    await sab.saveServer({ ...input, password: 'new-pass-777' });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.form.password).toBe('new-pass-777');
    expect(calls[0]!.url.toString()).not.toContain('new-pass-777');
  });

  it('a new server is named after its host when no name is given', async () => {
    const { sab, calls } = setup();
    await sab.saveServer({ ...input, name: undefined, host: 'news.eweka.nl' });
    expect(calls[0]!.form.keyword).toBe('news.eweka.nl');
  });

  it("testServer maps SAB's failure text and keeps the typed password out of it", async () => {
    const { sab, calls } = setup({ reply: () => ({ value: { result: false, message: 'Authentication failed, check username/password (new-pass-777)' } }) });
    const r = await sab.testServer({ ...input, password: 'new-pass-777' });
    expect(r).toEqual({ ok: false, message: 'Authentication failed, check username/password (***)' });
    expect(calls[0]!.url.searchParams.get('name')).toBe('test_server');
    expect(calls[0]!.form).toMatchObject({ server: 'news.giganews.com', host: 'news.giganews.com', password: 'new-pass-777' });
  });

  // SAB 5.1.3 test_nntp_server: a masked password (all '*') with `server` set is swapped for the stored one; an empty one is tested as empty.
  it('testServer of a saved server without a typed password lets SAB use the stored one', async () => {
    const { sab, calls } = setup();
    expect(await sab.testServer(input)).toEqual({ ok: true });
    expect(calls[0]!.form.server).toBe('news.giganews.com');
    expect(calls[0]!.form.password).toMatch(/^\*+$/);
  });

  it('deleteServer sends del_config for that server', async () => {
    const { sab, calls } = setup();
    await sab.deleteServer('news.newshosting.com');
    expect(calls[0]!.url.searchParams.get('mode')).toBe('del_config');
    expect(calls[0]!.form).toMatchObject({ section: 'servers', keyword: 'news.newshosting.com' });
  });

  it('writes refused when sabnzbd is not allowed', async () => {
    const { sab, calls } = setup({ allowed: new Set() });
    await expect(sab.saveServer(input)).rejects.toThrow('writes are off');
    await expect(sab.deleteServer('x')).rejects.toThrow('writes are off');
    await expect(sab.backupConfig()).rejects.toThrow('writes are off');
    expect((await sab.testServer(input)).ok).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it('backupConfig returns the backup name', async () => {
    const { sab, calls } = setup();
    expect(await sab.backupConfig()).toEqual({ name: 'sabnzbd_config_2026.11.28.zip' });
    expect(calls[0]!.url.searchParams.get('name')).toBe('create_backup');
  });

  it('a refused set_config throws', async () => {
    const { sab } = setup({ reply: () => ({ status: false, error: 'nope' }) });
    await expect(sab.saveServer(input)).rejects.toThrow('request refused');
  });
});
