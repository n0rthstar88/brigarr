import { describe, expect, it } from 'vitest';
import { ProwlarrClient } from '../src/prowlarr';
import openapi from './fixtures/prowlarr-openapi-paths.json';

const KEY = 'prowlarr-test-key';
const STORED = 'abc123'; // the indexer's real API key, as Prowlarr would hold it
const MASK = '********';

type Call = { method: string; path: string; query: URLSearchParams; body: unknown };

function newznab(over: Record<string, unknown> = {}) {
  return {
    id: 2, name: 'NZBFinder', definitionName: 'Newznab', implementation: 'Newznab', configContract: 'NewznabSettings',
    protocol: 'usenet', enable: true, appProfileId: 1, priority: 25, tags: [],
    fields: [
      { name: 'baseUrl', label: 'URL', type: 'textbox', privacy: 'normal', advanced: false, value: 'https://nzbfinder.ws' },
      { name: 'apiPath', label: 'API Path', type: 'textbox', privacy: 'normal', advanced: true, value: '/api' },
      { name: 'apiKey', label: 'API Key', type: 'textbox', privacy: 'apiKey', advanced: false, value: STORED },
      { name: 'baseSettings.limitsUnit', label: 'Limits Unit', type: 'select', privacy: 'normal', advanced: true, value: 0,
        selectOptions: [{ value: 0, name: 'Day' }, { value: 1, name: 'Hour' }] },
      { name: 'info', label: 'Info', type: 'info', privacy: 'normal', advanced: false, value: null },
    ],
    ...over,
  };
}

function setup(opts: { allowed?: ReadonlySet<string>; testAnswer?: [number, unknown]; backups?: unknown[] } = {}) {
  const calls: Call[] = [];
  let polls = 0;
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path: u.pathname, query: u.searchParams, body });
    const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
    if (method === 'GET' && u.pathname === '/api/v1/indexer') return json([newznab()]);
    if (method === 'GET' && u.pathname === '/api/v1/indexer/2') return json(newznab());
    if (method === 'GET' && u.pathname === '/api/v1/indexerstatus') return json([{ id: 1, indexerId: 2, disabledTill: '2026-11-28T12:00:00Z', mostRecentFailure: '2026-11-28T10:00:00Z', initialFailure: '2026-11-28T09:00:00Z' }]);
    if (method === 'GET' && u.pathname === '/api/v1/indexer/schema') {
      return json([
        { ...newznab({ id: 0, name: '', enable: false }), presets: [{ name: 'NZBgeek', fields: [{ name: 'baseUrl', value: 'https://api.nzbgeek.info' }] }] },
        { ...newznab({ id: 0, name: '', definitionName: '1337x', implementation: 'Cardigann', protocol: 'torrent' }), fields: [] },
      ]);
    }
    if (method === 'GET' && u.pathname === '/api/v1/system/status') return json({ version: '2.7.0.5723' });
    if (method === 'POST' && u.pathname === '/api/v1/indexer/test') { const [s, b] = opts.testAnswer ?? [200, {}]; return json(b, s); }
    if (method === 'POST' && u.pathname === '/api/v1/indexer') return json({ ...body, id: 9 }, 201);
    if (method === 'PUT' && u.pathname === '/api/v1/indexer/2') return json(body, 202);
    if (method === 'DELETE' && u.pathname === '/api/v1/indexer/2') return new Response('', { status: 200 });
    if (method === 'POST' && u.pathname === '/api/v1/command') return json({ id: 77, status: 'queued' }, 201);
    if (method === 'GET' && u.pathname === '/api/v1/command/77') return json({ id: 77, status: ++polls > 1 ? 'completed' : 'started' });
    if (method === 'DELETE' && u.pathname.startsWith('/api/v1/system/backup/')) return new Response('', { status: 200 });
    if (method === 'GET' && u.pathname === '/api/v1/system/backup') {
      if (opts.backups) return json(opts.backups);
      return json([{ name: 'prowlarr_backup_old.zip', type: 'scheduled', time: '2026-11-23T19:45:29Z' }, { name: 'prowlarr_backup_new.zip', type: 'manual', time: '2026-11-28T10:00:00Z' }]);
    }
    return new Response('nope', { status: 404 });
  }) as unknown as typeof fetch;
  const client = new ProwlarrClient({
    baseUrl: 'http://192.0.2.55:9696', apiKey: KEY, allowedHosts: opts.allowed ?? new Set(['192.0.2.55:9696']), fetchImpl, pollMs: 1, sleep: async () => {},
  });
  return { client, calls };
}

describe('ProwlarrClient', () => {
  it('indexers() maps fields and masks private fields', async () => {
    const { client, calls } = setup();
    const list = await client.indexers();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: 2, name: 'NZBFinder', definition: 'Newznab', protocol: 'usenet', enabled: true });
    const f = Object.fromEntries(list[0]!.fields.map((x) => [x.name, x]));
    expect(f.apiKey).toMatchObject({ type: 'password', value: { set: true } });
    expect(f.baseUrl).toMatchObject({ type: 'text', value: 'https://nzbfinder.ws', advanced: false });
    expect(f['baseSettings.limitsUnit']).toMatchObject({ type: 'select', options: [{ value: 0, label: 'Day' }, { value: 1, label: 'Hour' }] });
    expect(f.info).toMatchObject({ type: 'other' });
    expect(JSON.stringify(list)).not.toContain(STORED);
    expect(calls.every((c) => c.method === 'GET')).toBe(true);
  });

  it('a private field Prowlarr already masks still reads back as set, and an empty one as not set', async () => {
    const { client } = setup();
    const raw = newznab();
    const masked = { ...raw, fields: raw.fields.map((x) => (x.name === 'apiKey' ? { ...x, value: MASK } : x)) };
    const empty = { ...raw, fields: raw.fields.map((x) => (x.name === 'apiKey' ? { ...x, value: '' } : x)) };
    expect(client.mapIndexer(masked).fields.find((x) => x.name === 'apiKey')!.value).toEqual({ set: true });
    expect(client.mapIndexer(empty).fields.find((x) => x.name === 'apiKey')!.value).toBeNull();
  });

  it('health() returns Prowlarr status per indexer', async () => {
    const { client } = setup();
    expect(await client.health()).toEqual([{ indexerId: 2, disabledTill: '2026-11-28T12:00:00Z', mostRecentFailure: '2026-11-28T10:00:00Z' }]);
  });

  it('definitions() lists presets as their own definition and never a stored value', async () => {
    const { client } = setup();
    const defs = await client.definitions();
    expect(defs.map((d) => [d.definition, d.name, d.protocol])).toEqual([
      ['Newznab', 'Newznab', 'usenet'], ['Newznab#NZBgeek', 'NZBgeek', 'usenet'], ['1337x', '1337x', 'torrent'],
    ]);
    expect(defs[1]!.fields.find((x) => x.name === 'baseUrl')!.value).toBe('https://api.nzbgeek.info');
    expect(JSON.stringify(defs)).not.toContain(STORED);
  });

  it('update keeps an untouched private field', async () => {
    const { client, calls } = setup();
    await client.update(2, { definition: 'Newznab', name: 'NZBFinder', enabled: true, values: { apiKey: undefined, baseUrl: 'https://nzbfinder.ws/' } });
    const put = calls.find((c) => c.method === 'PUT')!;
    const fields = Object.fromEntries((put.body as { fields: { name: string; value: unknown }[] }).fields.map((x) => [x.name, x.value]));
    expect(fields.apiKey).toBe(STORED); // what Prowlarr gave back (its own mask in real life), never empty
    expect(fields.baseUrl).toBe('https://nzbfinder.ws/');
    expect(put.body).toMatchObject({ id: 2, name: 'NZBFinder', enable: true, appProfileId: 1 });
  });

  it('update sends a typed new key', async () => {
    const { client, calls } = setup();
    await client.update(2, { definition: 'Newznab', name: 'NZBFinder', enabled: true, values: { apiKey: 'new-key-999' } });
    const put = calls.find((c) => c.method === 'PUT')!;
    expect((put.body as { fields: { name: string; value: unknown }[] }).fields.find((x) => x.name === 'apiKey')!.value).toBe('new-key-999');
  });

  it('add builds from the definition (and its preset) and returns the new id', async () => {
    const { client, calls } = setup();
    expect(await client.add({ definition: 'Newznab#NZBgeek', name: 'NZBgeek', enabled: true, values: { apiKey: 'k-1' } })).toEqual({ id: 9 });
    const post = calls.find((c) => c.method === 'POST' && c.path === '/api/v1/indexer')!;
    const fields = Object.fromEntries((post.body as { fields: { name: string; value: unknown }[] }).fields.map((x) => [x.name, x.value]));
    expect(fields).toMatchObject({ baseUrl: 'https://api.nzbgeek.info', apiKey: 'k-1' });
    expect(post.body).toMatchObject({ name: 'NZBgeek', enable: true, appProfileId: 1, definitionName: 'Newznab' });
    expect((post.body as Record<string, unknown>).id).toBeUndefined();
  });

  it("test returns Prowlarr's validation message, without any key", async () => {
    const { client } = setup({ testAnswer: [400, [{ propertyName: 'ApiKey', errorMessage: 'Invalid API Key new-key-999', severity: 'error' }]] });
    const r = await client.test({ id: 2, definition: 'Newznab', name: 'NZBFinder', enabled: true, values: { apiKey: 'new-key-999' } });
    expect(r.ok).toBe(false);
    expect(r).toMatchObject({ message: expect.stringContaining('Invalid API Key') });
    expect(JSON.stringify(r)).not.toContain('new-key-999');
  });

  it('final review I1: a stored key inside an upstream URL never reaches the message (key never typed here)', async () => {
    const urls = [
      'Unable to connect to indexer: HTTP request failed: [503:ServiceUnavailable] [GET] at [https://api.nzbgeek.info/api?t=caps&apikey=STOREDKEY111]',
      'failed at [https://x.test/rss?passkey=STOREDKEY222&uid=12345678]',
      'failed at [https://x.test/api?t=caps&key=STOREDKEY333] token=STOREDKEY444 password=STOREDKEY555',
    ];
    for (const errorMessage of urls) {
      const { client } = setup({ testAnswer: [400, [{ propertyName: '', errorMessage, severity: 'error' }]] });
      const r = await client.test({ id: 2, definition: 'Newznab', name: 'NZBFinder', enabled: true, values: {} });
      expect(r).toMatchObject({ ok: false, message: expect.stringContaining('failed') });
      expect(JSON.stringify(r)).not.toMatch(/STOREDKEY|12345678/);
    }
  });

  it('final review I2: force adds forceSave=true; turning on or off always does', async () => {
    const { client, calls } = setup();
    await client.update(2, { definition: 'Newznab', name: 'NZBFinder', enabled: true, values: {} }, { force: true });
    await client.update(2, { definition: 'Newznab', name: 'NZBFinder', enabled: true, values: {} });
    await client.setEnabled(2, true);
    const puts = calls.filter((c) => c.method === 'PUT');
    expect(puts.map((c) => c.query.get('forceSave'))).toEqual(['true', null, 'true']);
  });

  it('polish #1: an empty value for a private field keeps the stored key (never wipes it)', async () => {
    const { client, calls } = setup();
    await client.update(2, { definition: 'Newznab', name: 'NZBFinder', enabled: true, values: { apiKey: '', baseUrl: 'https://nzbfinder.ws/x' } });
    const put = calls.find((c) => c.method === 'PUT')!;
    const fields = (put.body as { fields: { name: string; value: unknown }[] }).fields;
    expect(fields.find((f) => f.name === 'apiKey')!.value).toBe(STORED);
    expect(fields.find((f) => f.name === 'baseUrl')!.value).toBe('https://nzbfinder.ws/x');
  });

  it('polish #8: only typed keys are hidden; a typed URL stays readable', async () => {
    const { client } = setup({ testAnswer: [400, [{ propertyName: 'BaseUrl', errorMessage: 'Unable to connect to https://my.indexer.test with key typed-key-777', severity: 'error' }]] });
    const r = await client.test({ id: 2, definition: 'Newznab', name: 'NZBFinder', enabled: true, values: { baseUrl: 'https://my.indexer.test', apiKey: 'typed-key-777' } });
    expect(r).toEqual({ ok: false, message: 'Unable to connect to https://my.indexer.test with key ***' });
  });

  it('polish #8: a long error body cut short still gives Prowlarr’s first reason', async () => {
    const long = [{ errorMessage: 'Invalid API Key', severity: 'error', propertyName: 'ApiKey', attemptedValue: 'x'.repeat(5000) }];
    const { client } = setup({ testAnswer: [400, long] });
    const r = await client.test({ id: 2, definition: 'Newznab', name: 'NZBFinder', enabled: true, values: {} });
    expect(r).toEqual({ ok: false, message: 'Invalid API Key' });
  });

  it('test of an existing indexer sends its id so Prowlarr uses the stored key', async () => {
    const { client, calls } = setup();
    expect(await client.test({ id: 2, definition: 'Newznab', name: 'NZBFinder', enabled: true, values: {} })).toEqual({ ok: true });
    expect(calls.find((c) => c.path === '/api/v1/indexer/test')!.body).toMatchObject({ id: 2 });
  });

  it('remove/add/update/test refused when the host is not allowed (no non-GET call made)', async () => {
    const { client, calls } = setup({ allowed: new Set(['192.0.2.99']) });
    const input = { definition: 'Newznab', name: 'X', enabled: true, values: {} };
    await expect(client.remove(2)).rejects.toThrow('writes not allowed');
    await expect(client.add(input)).rejects.toThrow('writes not allowed');
    await expect(client.update(2, input)).rejects.toThrow('writes not allowed');
    await expect(client.setEnabled(2, false)).rejects.toThrow('writes not allowed');
    await expect(client.backup()).rejects.toThrow('writes not allowed');
    expect((await client.test(input)).ok).toBe(false);
    expect(calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
  });

  it('polish #7: Prowlarr keeps its newest 10 manual backups too, never a scheduled one', async () => {
    const backups = [
      ...Array.from({ length: 12 }, (_, i) => ({ id: 100 + i, name: `m${i}.zip`, type: 'manual', time: new Date(Date.UTC(2026, 10, 1 + i)).toISOString() })),
      { id: 500, name: 's.zip', type: 'scheduled', time: '2026-10-01T00:00:00Z' },
    ];
    const { client, calls } = setup({ backups });
    expect(await client.backup()).toEqual({ name: 'm11.zip' });
    expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.path)).toEqual(['/api/v1/system/backup/100', '/api/v1/system/backup/101']);
  });

  it('backup waits for the command and returns the newest backup name', async () => {
    const { client, calls } = setup();
    expect(await client.backup()).toEqual({ name: 'prowlarr_backup_new.zip' });
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ name: 'Backup' });
  });

  it('version() reads the system status', async () => {
    expect(await setup().client.version()).toBe('2.7.0.5723');
  });

  it('every call exists in the Prowlarr 2.7.0.5723 OpenAPI fixture', async () => {
    const { client, calls } = setup();
    const input = { definition: 'Newznab#NZBgeek', name: 'N', enabled: true, values: { apiKey: 'k' } };
    await client.indexers(); await client.health(); await client.definitions(); await client.version();
    await client.add(input); await client.update(2, input); await client.setEnabled(2, false); await client.remove(2);
    await client.test(input); await client.backup();
    const spec = openapi as Record<string, Record<string, { parameters: string[]; requestBody?: string }>>;
    for (const c of calls) {
      const tpl = c.path.replace(/\/\d+$/, '/{id}');
      const op = spec[tpl]?.[c.method.toLowerCase()];
      expect(op, `${c.method} ${tpl}`).toBeDefined();
      for (const name of c.query.keys()) expect(op!.parameters.includes(name), `${c.method} ${tpl} ?${name}`).toBe(true);
      if (c.body !== undefined) expect(op!.requestBody, `${c.method} ${tpl} body`).toBeDefined();
    }
  });
});

describe('ProwlarrClient applications (wizard)', () => {
  function app(handler: (method: string, path: string, body: unknown) => unknown) {
    const calls: { method: string; path: string; body: unknown }[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const u = new URL(url); const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, path: u.pathname, body });
      return new Response(JSON.stringify(handler(method, u.pathname, body)), { status: 200 });
    }) as typeof fetch;
    return { client: new ProwlarrClient({ baseUrl: 'http://prowlarr.test:9696', apiKey: KEY, allowedHosts: new Set(['prowlarr.test:9696']), fetchImpl }), calls };
  }

  it('addApplication fills the Sonarr schema with full sync and posts it', async () => {
    const { client, calls } = app((m, p) => {
      if (p === '/api/v1/applications/schema') return [{ implementation: 'Sonarr', configContract: 'SonarrSettings', fields: [{ name: 'prowlarrUrl', value: '' }, { name: 'baseUrl', value: '' }, { name: 'apiKey', value: '' }, { name: 'syncCategories', value: [5000] }] }, { implementation: 'Radarr', fields: [] }];
      if (m === 'POST' && p === '/api/v1/applications') return { id: 3 };
      return [];
    });
    expect(await client.addApplication({ app: 'sonarr', prowlarrUrl: 'http://prowlarr:9696', appUrl: 'http://sonarr:8989', apiKey: 'sonarr-key-1' })).toEqual({ id: 3 });
    const body = calls.find((c) => c.method === 'POST')!.body as { name: string; syncLevel: string; fields: { name: string; value: unknown }[] };
    expect(body.name).toBe('Sonarr');
    expect(body.syncLevel).toBe('fullSync');
    expect(Object.fromEntries(body.fields.map((f) => [f.name, f.value]))).toMatchObject({ prowlarrUrl: 'http://prowlarr:9696', baseUrl: 'http://sonarr:8989', apiKey: 'sonarr-key-1', syncCategories: [5000] });
  });

  it('applications lists name and base URL', async () => {
    const { client } = app(() => [{ id: 1, name: 'Sonarr', fields: [{ name: 'baseUrl', value: 'http://sonarr:8989' }] }]);
    expect(await client.applications()).toEqual([{ id: 1, name: 'Sonarr', baseUrl: 'http://sonarr:8989' }]);
  });
});
