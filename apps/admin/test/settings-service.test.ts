import { ClientError, type Indexer, type IndexerInput, type ServerInput, type UsenetServer } from '@brigarr/clients';
import { WRITES_OFF } from '@brigarr/contracts';
import { describe, expect, it } from 'vitest';
import { ConflictError, createLock } from '../src/server/apply-service';
import { openDb } from '../src/server/db';
import { createSettingsService, type SettingsEdit } from '../src/server/settings-service';
import type { WriteStage } from '../src/server/stages';
import { ALL_WRITES_ON, type WritesOn } from '../src/server/writes';
import { james } from './helpers';

const TYPED = 'typed-secret-123';

function indexer(over: Partial<Indexer> = {}): Indexer {
  return {
    id: 2, name: 'NZBFinder', definition: 'Newznab', protocol: 'usenet', enabled: true,
    fields: [
      { name: 'baseUrl', label: 'URL', type: 'text', value: 'https://nzbfinder.ws', advanced: false },
      { name: 'apiKey', label: 'API Key', type: 'password', value: { set: true }, advanced: false },
    ],
    ...over,
  };
}

function setup(opts: { writes?: Partial<WritesOn>; stage?: WriteStage; failSave?: (i: ServerInput) => boolean; refuseUpdate?: boolean } = {}) {
  const log: string[] = [];
  const state = { indexers: [indexer()], servers: [
    { name: 'news.giganews.com', host: 'news.giganews.com', port: 563, ssl: true, username: 'u1', password: { set: true }, connections: 30, priority: 1, enabled: true },
    { name: 'news.newshosting.com', host: 'news.newshosting.com', port: 563, ssl: true, username: 'u2', password: { set: true }, connections: 100, priority: 2, enabled: true },
  ] as UsenetServer[] };
  const updates: Array<{ id: number; input: IndexerInput }> = [];
  const saves: ServerInput[] = [];
  const prowlarr = {
    indexers: async () => structuredClone(state.indexers),
    health: async () => [],
    definitions: async () => [{ definition: 'Newznab#NZBgeek', name: 'NZBgeek', protocol: 'usenet' as const, fields: indexer().fields }],
    test: async (input: IndexerInput) => { log.push(`prowlarr:test:${input.name}`); return { ok: true as const }; },
    add: async (input: IndexerInput) => { log.push(`prowlarr:add:${input.name}`); return { id: 9 }; },
    update: async (id: number, input: IndexerInput, o?: { force?: boolean }) => {
      if (opts.refuseUpdate) throw new ClientError('prowlarr', 'HTTP 400', 400, JSON.stringify([{ propertyName: 'BaseUrl', errorMessage: 'Unable to connect to indexer, check the URL', severity: 'error' }]));
      log.push(`prowlarr:update:${id}${o?.force ? ':force' : ''}`); updates.push({ id, input });
    },
    remove: async (id: number) => { log.push(`prowlarr:remove:${id}`); },
    setEnabled: async (id: number, on: boolean) => { log.push(`prowlarr:enable:${id}:${on}`); },
    backup: async () => { log.push('prowlarr:backup'); return { name: 'prowlarr_backup.zip' }; },
  };
  const sab = {
    servers: async () => structuredClone(state.servers),
    testServer: async (i: ServerInput) => { log.push(`sab:test:${i.host}`); return { ok: true as const }; },
    saveServer: async (i: ServerInput) => {
      if (opts.failSave?.(i)) throw new Error('boom');
      saves.push(i);
      log.push(`sab:save:${i.name ?? i.host}:${i.priority}`);
    },
    deleteServer: async (name: string) => { log.push(`sab:delete:${name}`); },
    backupConfig: async () => { log.push('sab:backup'); return { name: 'sabnzbd_config.zip' }; },
  };
  const arr = (app: string) => ({ backup: async () => { log.push(`${app}:backup`); return { name: `${app}_backup.zip` }; } });
  const db = openDb(':memory:');
  const lock = createLock();
  const svc = createSettingsService({
    db, lock, prowlarr, sab, sonarr: arr('sonarr'), radarr: arr('radarr'),
    writesOn: () => ({ ...ALL_WRITES_ON, ...opts.writes }), stage: opts.stage ?? 'all', now: () => new Date('2026-11-28T12:00:00Z'),
  });
  return { svc, log, state, updates, saves, db, lock };
}

const updateEdit = (values: IndexerInput['values']): SettingsEdit => ({ kind: 'indexer', op: 'update', id: 2, input: { definition: 'Newznab', name: 'NZBFinder', enabled: true, values } });

async function run(s: ReturnType<typeof setup>, edit: SettingsEdit) {
  const plan = await s.svc.preview(edit);
  const started = await s.svc.apply(edit, plan.fingerprint, james);
  await s.svc.whenIdle();
  return { plan, run: s.svc.run(started.id)! };
}

describe('settings service: indexers', () => {
  it('indexer change backs up Prowlarr, Sonarr and Radarr before writing', async () => {
    const s = setup();
    const { plan, run: r } = await run(s, updateEdit({ baseUrl: 'https://nzbfinder.ws/new' }));
    expect(plan.kind).toBe('indexers');
    expect(plan.changes).toHaveLength(1);
    expect(plan.changes[0]!.summary.endsWith(' Prowlarr will also make this change in Sonarr and Radarr.')).toBe(true);
    expect(plan.changes[0]!.summary).toContain('URL');
    expect(s.log).toEqual(['prowlarr:backup', 'sonarr:backup', 'radarr:backup', 'prowlarr:update:2']);
    expect(r).toMatchObject({ kind: 'indexers', status: 'done', done: [plan.changes[0]!.id], failed: null });
    expect(r.backups.map((b) => b.app)).toEqual(['prowlarr', 'sonarr', 'radarr']);
  });

  it('indexer change is blocked when sonarr or radarr writes are off', async () => {
    for (const off of ['sonarr', 'radarr', 'prowlarr'] as const) {
      const s = setup({ writes: { [off]: false } });
      const { plan, run: r } = await run(s, updateEdit({ baseUrl: 'https://x' }));
      expect(plan.changes[0]!.blockedBy).toBe(WRITES_OFF);
      expect(s.log).toEqual([]);
      expect(r.skipped).toEqual([plan.changes[0]!.id]);
    }
  });

  it('indexer changes are blocked below stage setup', async () => {
    const s = setup({ stage: 'off' });
    expect((await s.svc.preview(updateEdit({ baseUrl: 'https://x' }))).changes[0]!.blockedBy).toBe(WRITES_OFF);
  });

  it('final review I2: Save anyway sends force, a normal save does not', async () => {
    const s = setup();
    await run(s, { ...updateEdit({ baseUrl: 'https://nzbfinder.ws/a' }), force: true } as SettingsEdit);
    const t = setup();
    await run(t, updateEdit({ baseUrl: 'https://nzbfinder.ws/b' }));
    expect(s.log).toContain('prowlarr:update:2:force');
    expect(t.log).toContain('prowlarr:update:2');
  });

  it('final review I2: a refused save names Prowlarr’s reason, not just the HTTP status', async () => {
    const s = setup({ refuseUpdate: true });
    const { run: r } = await run(s, updateEdit({ baseUrl: 'https://nzbfinder.ws/c' }));
    expect(r.failed?.message).toBe('Prowlarr refused: Unable to connect to indexer, check the URL');
  });

  it('untouched password keeps the stored value', async () => {
    const s = setup();
    await run(s, updateEdit({ apiKey: { set: true }, baseUrl: 'https://nzbfinder.ws/new' }));
    expect(s.updates).toHaveLength(1);
    expect(s.updates[0]!.input.values.apiKey).toBeUndefined();
    expect('apiKey' in s.updates[0]!.input.values).toBe(false);
  });

  it('a typed key is sent, but never appears in the plan, the run or change_log', async () => {
    const s = setup();
    const { plan } = await run(s, updateEdit({ apiKey: TYPED }));
    expect(s.updates[0]!.input.values.apiKey).toBe(TYPED);
    expect(plan.changes[0]!.summary).toContain('API Key');
    const rows = s.db.prepare('SELECT * FROM change_log').all();
    const runs = s.db.prepare('SELECT * FROM apply_runs').all();
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify([plan, rows, runs])).not.toContain(TYPED);
  });

  it('apply logs to change_log without any secret value (add)', async () => {
    const s = setup();
    await run(s, { kind: 'indexer', op: 'add', input: { definition: 'Newznab#NZBgeek', name: 'NZBgeek', enabled: true, values: { apiKey: TYPED } } });
    expect(s.log).toContain('prowlarr:add:NZBgeek');
    const rows = s.db.prepare('SELECT action, target, after_json FROM change_log').all() as Array<{ action: string }>;
    expect(rows.map((r) => r.action)).toEqual(['apply:indexer-add']);
    expect(JSON.stringify(rows)).not.toContain(TYPED);
  });

  it('polish #2: two tabs changing only the key: the second Apply is refused', async () => {
    const s = setup();
    const a = updateEdit({ apiKey: 'key-from-tab-a' });
    const b = updateEdit({ apiKey: 'key-from-tab-b' });
    const planA = await s.svc.preview(a);
    const planB = await s.svc.preview(b);
    await s.svc.apply(a, planA.fingerprint, james);
    await s.svc.whenIdle();
    await expect(s.svc.apply(b, planB.fingerprint, james)).rejects.toBeInstanceOf(ConflictError);
  });

  it('polish #2: same for a provider password', async () => {
    const s = setup();
    const edit = (pw: string) => ({ kind: 'server' as const, op: 'save' as const, input: { name: 'news.giganews.com', host: 'news.giganews.com', port: 563, ssl: true, username: 'u1', password: pw, connections: 30, priority: 1, enabled: true } });
    const planA = await s.svc.preview(edit('pw-from-tab-a'));
    const planB = await s.svc.preview(edit('pw-from-tab-b'));
    await s.svc.apply(edit('pw-from-tab-a'), planA.fingerprint, james);
    await s.svc.whenIdle();
    await expect(s.svc.apply(edit('pw-from-tab-b'), planB.fingerprint, james)).rejects.toBeInstanceOf(ConflictError);
  });

  it('stale fingerprint is a conflict', async () => {
    const s = setup();
    const edit = updateEdit({ baseUrl: 'https://mine' });
    const plan = await s.svc.preview(edit);
    s.state.indexers[0]!.fields[0]!.value = 'https://changed-in-another-tab';
    await expect(s.svc.apply(edit, plan.fingerprint, james)).rejects.toBeInstanceOf(ConflictError);
    expect(s.log).toEqual([]);
  });

  it('a second apply while one runs is refused', async () => {
    const s = setup();
    const edit = updateEdit({ baseUrl: 'https://x' });
    const plan = await s.svc.preview(edit);
    const release = s.lock.tryAcquire({ kind: 'apply', planKind: 'tags', label: 'Applying tags' })!;
    await expect(s.svc.apply(edit, plan.fingerprint, james)).rejects.toThrow('Another change is still running.');
    release();
  });

  it('remove, enable and disable make one row each', async () => {
    const s = setup();
    const r1 = await run(s, { kind: 'indexer', op: 'disable', id: 2 });
    expect(r1.plan.changes.map((c) => c.action)).toEqual(['indexer-enable']);
    await run(s, { kind: 'indexer', op: 'remove', id: 2 });
    expect(s.log.filter((l) => !l.endsWith('backup'))).toEqual(['prowlarr:enable:2:false', 'prowlarr:remove:2']);
  });

  it('an edit for an indexer that does not exist is refused', async () => {
    const s = setup();
    await expect(s.svc.preview({ kind: 'indexer', op: 'remove', id: 99 })).rejects.toThrow();
  });
});

describe('settings service: Usenet providers', () => {
  it('polish #3: removing the main ignores a turned-off server at the same priority', async () => {
    const s = setup();
    s.state.servers.push({ name: 'off.example', host: 'off.example', port: 563, ssl: true, username: 'u3', password: { set: true }, connections: 5, priority: 1, enabled: false });
    const { plan } = await run(s, { kind: 'server', op: 'remove', name: 'news.giganews.com' });
    expect(plan.changes.map((c) => c.summary)[0]).toBe('Make news.newshosting.com the main Usenet provider (priority 1).');
  });

  it('polish #4: adding a provider whose address SABnzbd already has is refused, not an edit', async () => {
    const s = setup();
    const add = { kind: 'server' as const, op: 'save' as const, input: { host: 'news.giganews.com', port: 563, ssl: true, username: 'second', connections: 10, priority: 3, enabled: true } };
    await expect(s.svc.preview(add)).rejects.toThrow('SABnzbd already has the provider news.giganews.com. Edit that one instead.');
  });

  it('removing the main promotes the backup', async () => {
    const s = setup();
    const { plan, run: r } = await run(s, { kind: 'server', op: 'remove', name: 'news.giganews.com' });
    expect(plan.kind).toBe('providers');
    expect(plan.changes.map((c) => c.action)).toEqual(['server-save', 'server-remove']);
    expect(s.log).toEqual(['sab:backup', 'sab:save:news.newshosting.com:1', 'sab:delete:news.giganews.com']);
    expect(r.status).toBe('done');
  });

  it('removing a backup provider is one row', async () => {
    const s = setup();
    const { plan } = await run(s, { kind: 'server', op: 'remove', name: 'news.newshosting.com' });
    expect(plan.changes.map((c) => c.action)).toEqual(['server-remove']);
  });

  it('make-main swaps priorities', async () => {
    const s = setup();
    await run(s, { kind: 'server', op: 'make-main', name: 'news.newshosting.com' });
    expect(s.log).toEqual(['sab:backup', 'sab:save:news.newshosting.com:1', 'sab:save:news.giganews.com:2']);
  });

  it('saving a provider without a password keeps SAB’s stored one', async () => {
    const s = setup();
    const edit: SettingsEdit = { kind: 'server', op: 'save', input: { name: 'news.giganews.com', host: 'news.giganews.com', port: 563, ssl: true, username: 'u1', connections: 40, priority: 1, enabled: true } };
    const { plan } = await run(s, edit);
    expect(plan.changes[0]!.summary).toContain('connections');
    expect(s.saves).toHaveLength(1);
    expect('password' in s.saves[0]!).toBe(false);
  });

  it('a typed provider password is sent but never stored in the run or change_log', async () => {
    const s = setup();
    const { plan } = await run(s, { kind: 'server', op: 'save', input: { host: 'news.eweka.nl', port: 563, ssl: true, username: 'e', password: TYPED, connections: 20, priority: 3, enabled: true } });
    expect(plan.changes[0]!.summary).toContain('Add the Usenet provider news.eweka.nl');
    expect(s.saves[0]!.password).toBe(TYPED);
    expect(JSON.stringify([plan, s.db.prepare('SELECT * FROM change_log').all(), s.db.prepare('SELECT * FROM apply_runs').all()])).not.toContain(TYPED);
  });

  it('a provider change needs sabnzbd writes', async () => {
    const s = setup({ writes: { sabnzbd: false } });
    const plan = await s.svc.preview({ kind: 'server', op: 'make-main', name: 'news.newshosting.com' });
    expect(plan.changes.every((c) => c.blockedBy === WRITES_OFF)).toBe(true);
  });

  it('a run that fails half-way names the backup to restore from', async () => {
    const s = setup({ failSave: (i) => i.name === 'news.giganews.com' });
    const { run: r } = await run(s, { kind: 'server', op: 'make-main', name: 'news.newshosting.com' });
    expect(r.status).toBe('failed');
    expect(r.backups).toEqual([{ app: 'sabnzbd', name: 'sabnzbd_config.zip' }]);
    expect(r.done).toHaveLength(1);
    expect(r.failed!.message).toContain('SABnzbd');
  });
});

describe('settings service: tests', () => {
  const server: ServerInput = { name: 'news.giganews.com', host: 'news.giganews.com', port: 563, ssl: true, username: 'u1', connections: 30, priority: 1, enabled: true };

  it('test skips backup and lock', async () => {
    const s = setup();
    const release = s.lock.tryAcquire({ kind: 'apply', planKind: 'tags', label: 'Applying tags' })!;
    expect(await s.svc.test('server', server)).toEqual({ ok: true });
    expect(await s.svc.test('indexer', { id: 2, definition: 'Newznab', name: 'NZBFinder', enabled: true, values: {} })).toEqual({ ok: true });
    expect(s.log).toEqual(['sab:test:news.giganews.com', 'prowlarr:test:NZBFinder']);
    release();
  });

  it('test is refused at stage off', async () => {
    const s = setup({ stage: 'off' });
    const r = await s.svc.test('server', server);
    expect(r.ok).toBe(false);
    expect(s.log).toEqual([]);
  });

  it('test needs the app’s own write switch', async () => {
    const s = setup({ writes: { prowlarr: false } });
    expect((await s.svc.test('indexer', { definition: 'Newznab', name: 'X', enabled: true, values: {} })).ok).toBe(false);
    expect(s.log).toEqual([]);
  });

  it('a test of an untouched key sends no read-back placeholder', async () => {
    const s = setup();
    const seen: IndexerInput[] = [];
    const svc = createSettingsService({
      db: s.db, lock: s.lock, sab: null, sonarr: { backup: async () => ({ name: 'x' }) }, radarr: { backup: async () => ({ name: 'x' }) },
      prowlarr: { indexers: async () => [], health: async () => [], definitions: async () => [], test: async (i: IndexerInput) => { seen.push(i); return { ok: true as const }; },
        add: async () => ({ id: 1 }), update: async () => {}, remove: async () => {}, setEnabled: async () => {}, backup: async () => ({ name: 'x' }) },
      writesOn: () => ALL_WRITES_ON, stage: 'all',
    });
    await svc.test('indexer', { id: 2, definition: 'Newznab', name: 'N', enabled: true, values: { apiKey: { set: true } } });
    expect('apiKey' in seen[0]!.values).toBe(false);
  });
});
