import { describe, expect, it, vi } from 'vitest';
import { SabClient } from '../src/sabnzbd';
import addUrlRes from './fixtures/phase4/sab-addurl-response.json';
import addFileRes from './fixtures/phase4/sab-addfile-response.json';
import hist from './fixtures/phase4/sab-history-completed-files-moved.json';

const KEY = 'sab-secret-key-123';

function setup(reply: unknown, allowedHosts: ReadonlySet<string> = new Set(['sab.test']), status = 200) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(reply), { status });
  });
  const sab = new SabClient({ url: 'http://sab.test:8080/', apiKey: KEY, allowedHosts, fetchImpl: fetchImpl as unknown as typeof fetch });
  return { sab, calls };
}

describe('SabClient', () => {
  it('addUrl sends mode=addurl with cat and returns nzo_ids[0]', async () => {
    const { sab, calls } = setup(addUrlRes);
    expect(await sab.addUrl('http://nzb-web:8000/x.nzb', 'manual')).toBe('4959e4e0-4f52-4ebe-ba6f-79a568dc0648');
    const u = new URL(calls[0]!.url);
    expect(u.searchParams.get('mode')).toBe('addurl');
    expect(u.searchParams.get('cat')).toBe('manual');
    expect(u.searchParams.get('apikey')).toBe(KEY);
    expect(calls[0]!.init?.method).toBe('POST');
  });

  it('encodes the URL once on the wire (R23)', async () => {
    const { sab, calls } = setup(addUrlRes);
    await sab.addUrl('http://nzb-web:8000/x.nzb?a=1&b=2', 'manual');
    expect(calls[0]!.url).toBe(
      `http://sab.test:8080/api?mode=addurl&cat=manual&name=http%3A%2F%2Fnzb-web%3A8000%2Fx.nzb%3Fa%3D1%26b%3D2&output=json&apikey=${KEY}`,
    );
  });

  it('addUrl can name the job so SABnzbd never names it after the link', async () => {
    const { sab, calls } = setup(addUrlRes);
    await sab.addUrl('http://x/getnzb/a.nzb&r=KEY', 'manual', 'Brigarr download');
    expect(calls[0]!.url).toContain('&nzbname=Brigarr%20download&');
  });

  it('addFile uploads multipart field name and returns the nzo id', async () => {
    const { sab, calls } = setup(addFileRes);
    expect(await sab.addFile('a.nzb', new TextEncoder().encode('<nzb/>'), 'manual')).toBe('31ec3ac8-5c3e-4a3e-8357-8afe13e13c00');
    const body = calls[0]!.init?.body as FormData;
    expect(body).toBeInstanceOf(FormData);
    expect((body.get('name') as File).name).toBe('a.nzb');
    expect(new URL(calls[0]!.url).searchParams.get('mode')).toBe('addfile');
    expect((calls[0]!.init?.headers as Record<string, string>)['Content-Type']).toBeUndefined();
  });

  it('history maps slots', async () => {
    const { sab, calls } = setup(hist);
    const slots = await sab.history(50);
    expect(slots.length).toBeGreaterThan(0);
    expect(slots[0]).toEqual({
      nzoId: '7c6c5e78-1a79-41c7-953e-6774e2093537',
      name: 'Hellsing.Ultimate.Abridged.S01E04.1080p.WEB-DL.AAC2.0.H.264-BRIGTEST',
      category: 'shows',
      status: 'Completed',
      storage: '/data3/SABNZBD/complete/shows/Hellsing.Ultimate.Abridged.S01E04.1080p.WEB-DL.AAC2.0.H.264-BRIGTEST',
    });
    expect(calls[0]!.init?.method).toBe('GET');
    expect(new URL(calls[0]!.url).searchParams.get('limit')).toBe('50');
  });

  it('deleteHistory sends the delete and files flag', async () => {
    const { sab, calls } = setup({ status: true });
    await sab.deleteHistory('nzo1', true);
    const u = new URL(calls[0]!.url);
    expect([u.searchParams.get('mode'), u.searchParams.get('name'), u.searchParams.get('value'), u.searchParams.get('del_files')]).toEqual(['history', 'delete', 'nzo1', '1']);
  });

  it('deleteHistory refused when host not allow-listed (no request made)', async () => {
    const { sab, calls } = setup({ status: true }, new Set(['other.test']));
    await expect(sab.deleteHistory('nzo1', false)).rejects.toThrow(/not allowed/);
    await expect(sab.addUrl('http://x/y.nzb', 'c')).rejects.toThrow(/not allowed/);
    await expect(sab.addFile('a.nzb', new Uint8Array([1]), 'c')).rejects.toThrow(/not allowed/);
    expect(calls).toHaveLength(0);
  });

  it('a status:false read is a refusal; status:true without ids is "no job id returned"', async () => {
    await expect(setup({ status: false, error: 'API Key Incorrect' }).sab.history(5)).rejects.toThrow('sabnzbd: request refused');
    await expect(setup({ status: true, nzo_ids: [] }).sab.addUrl('http://x/y.nzb', 'c')).rejects.toThrow('sabnzbd: no job id returned');
  });

  it('errors never contain the api key', async () => {
    const bad = setup({ status: false, error: `bad ${KEY}` });
    for (const p of [bad.sab.addUrl('http://x/y.nzb', 'c'), bad.sab.deleteHistory('n', false)]) {
      const e = await p.catch((x: Error) => x);
      expect(String((e as Error).message)).not.toContain(KEY);
    }
    const http = setup({}, new Set(['sab.test']), 500);
    const e = await http.sab.history(5).catch((x: Error) => x);
    expect((e as Error).message).toBe('sabnzbd: HTTP 500');
    const down = new SabClient({ url: 'http://sab.test', apiKey: KEY, allowedHosts: new Set(), fetchImpl: (async () => { throw new Error(`fail ${KEY}`); }) as unknown as typeof fetch });
    const e2 = await down.history(5).catch((x: Error) => x);
    expect((e2 as Error).message).not.toContain(KEY);
  });
});

describe('SabClient.queue (phase 6b)', () => {
  it('sab queue maps percent and time left', async () => {
    const { sab, calls } = setup({ queue: { slots: [{ nzo_id: 'SABnzbd_nzo_a', filename: 'Lo.2009.1080p', cat: 'movies', percentage: '42', timeleft: '0:12:30', mb: '2150.5', status: 'Downloading' }, { nzo_id: 'SABnzbd_nzo_b', filename: 'X', cat: 'shows', percentage: '0', timeleft: '0:00:00', mb: '10', status: 'Queued' }] } });
    expect(await sab.queue()).toEqual([
      { nzoId: 'SABnzbd_nzo_a', name: 'Lo.2009.1080p', category: 'movies', percent: 42, etaSec: 750, sizeMb: 2150.5, status: 'Downloading' },
      { nzoId: 'SABnzbd_nzo_b', name: 'X', category: 'shows', percent: 0, etaSec: null, sizeMb: 10, status: 'Queued' },
    ]);
    expect(new URL(calls[0]!.url).searchParams.get('mode')).toBe('queue');
  });
});

describe('SabClient for setup (wizard)', () => {
  it('categories() reads name, dir and script', async () => {
    const { sab, calls } = setup({ config: { categories: [{ name: '*', dir: '', script: 'Default' }, { name: 'movies', dir: 'movies', script: 'brigarr_hook.py' }] } });
    expect(await sab.categories()).toEqual([{ name: '*', dir: '', script: 'Default' }, { name: 'movies', dir: 'movies', script: 'brigarr_hook.py' }]);
    expect(new URL(calls[0]!.url).searchParams.get('section')).toBe('categories');
  });

  it('saveCategory posts set_config for the category with its dir in the body', async () => {
    const { sab, calls } = setup({ status: true });
    await sab.saveCategory({ name: 'shows', dir: 'shows' });
    const u = new URL(calls[0]!.url);
    expect([u.searchParams.get('mode'), u.searchParams.get('section'), u.searchParams.get('keyword')]).toEqual(['set_config', 'categories', 'shows']);
    expect(calls[0]!.init?.method).toBe('POST');
    expect((calls[0]!.init?.body as FormData).get('dir')).toBe('shows');
  });

  it('setSwitches writes each misc switch', async () => {
    const { sab, calls } = setup({ status: true });
    await sab.setSwitches({ ignore_samples: 1, fail_hopeless_jobs: 1, script_can_fail: 1 });
    expect(calls.map((c) => new URL(c.url).searchParams.get('keyword'))).toEqual(['ignore_samples', 'fail_hopeless_jobs', 'script_can_fail']);
    expect(calls.every((c) => new URL(c.url).searchParams.get('section') === 'misc')).toBe(true);
  });
});

describe('SabClient.servers on a fresh SABnzbd (found by the bundled install)', () => {
  it('no servers yet: SABnzbd leaves the list out, which means none, not an error', async () => {
    expect(await setup({ config: {} }).sab.servers()).toEqual([]);
    expect(await setup({ config: { servers: [] } }).sab.servers()).toEqual([]);
  });

  it('a reply without config at all is still an error', async () => {
    await expect(setup({ status: false }).sab.servers()).rejects.toThrow('no server list');
  });
});

describe('SabClient.testServer password (found by the bundled install)', () => {
  const input = { host: 'news.example', port: 563, ssl: true, username: '', connections: 4, priority: 0, enabled: true };
  it('a NEW server with no password tests with an empty one (no stored password to keep)', async () => {
    const { sab, calls } = setup({ value: { result: true } });
    await sab.testServer(input);
    expect((calls[0]!.init?.body as FormData).get('password')).toBe('');
  });
  it('an EXISTING server (named) with no typed password keeps the stored one (the masked placeholder)', async () => {
    const { sab, calls } = setup({ value: { result: true } });
    await sab.testServer({ ...input, name: 'news.example' });
    expect(String((calls[0]!.init?.body as FormData).get('password'))).toMatch(/^\*+$/);
  });
});
