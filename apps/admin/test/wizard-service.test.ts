import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createAccounts } from '../src/server/accounts';
import { openDb } from '../src/server/db';
import { loadLayout } from '../src/server/folders-plan';
import { openStore, type Store } from '../src/server/store';
import { guestDefaults, createWizard, type WizardClients } from '../src/server/wizard-service';

function world(mode: 'bundled' | 'existing', o: { jfDone?: boolean; servers?: number; indexers?: number; failApp?: string; radarrSees?: string[]; connected?: string[]; failWire?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'brigarr-wiz-'));
  const key = join(dir, 'k'); writeFileSync(key, randomBytes(32)); chmodSync(key, 0o600);
  const keys = join(dir, 'secrets'); mkdirSync(keys);
  for (const app of ['sonarr', 'radarr', 'prowlarr', 'sabnzbd']) writeFileSync(join(keys, `${app}_api_key`), `${app}-bundled-key\n`);
  const db = openDb(':memory:');
  const store = openStore(db, key) as Store;
  const accounts = createAccounts({ db, store });
  const writes: string[] = [];
  const reads: string[] = [];
  const clients: WizardClients = {
    version: async (app, url, apiKey) => {
      reads.push(`${app} ${url}`);
      if (o.failApp === app) throw Object.assign(new Error(`${app}: HTTP 401 key ${apiKey}`), { name: 'ClientError' });
      return '1.2.3';
    },
    jellyfin: () => ({
      startupDone: async () => o.jfDone ?? false,
      runStartup: async (u) => { writes.push(`jellyfin:startup:${u.username}`); },
      signIn: async (u) => { writes.push(`jellyfin:signin:${u}`); return 'tok'; },
      createApiKey: async () => { writes.push('jellyfin:key'); return 'jf-made-key'; },
      pathExists: async (_k, p) => p.startsWith('/data'),
    }),
    sab: () => ({
      categories: async () => { if (o.failWire) throw new Error('sab: HTTP 500'); return []; }, saveCategory: async (c) => { writes.push(`sab:category:${c.name}`); },
      setSwitches: async () => { writes.push('sab:switches'); }, servers: async () => Array.from({ length: o.servers ?? 0 }, () => ({}) as never),
    }),
    arr: (app) => ({
      downloadClients: async () => [], addSabClient: async (c) => { writes.push(`${app}:download-client:${c.category}`); return { id: 1 }; },
      setCompletedDownloadHandling: async () => { writes.push(`${app}:completed-handling`); },
      jellyfinConnects: async () => (o.connected?.includes(app) ? [{ id: 1, host: 'jellyfin' }] : []),
      addJellyfinConnect: async (c) => { writes.push(`${app}:jellyfin-connect:${c.host}:${c.port}:${c.apiKey}`); return { id: 1 }; },
      folderExists: async (p) => (app === 'radarr' && o.radarrSees ? o.radarrSees.includes(p) : true),
    }),
    prowlarr: () => ({
      applications: async () => [], addApplication: async (a) => { writes.push(`prowlarr:app:${a.app}`); return { id: 1 }; },
      indexers: async () => Array.from({ length: o.indexers ?? 0 }, () => ({}) as never),
    }),
  };
  const posts: { url: string; body: string }[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => { posts.push({ url, body: String(init?.body) }); return new Response(null, { status: url.endsWith('/bad') ? 404 : 204 }); }) as typeof fetch;
  const wizard = createWizard({ db, store, accounts, mode, bundledKeyDir: keys, clients, localExists: () => true, fetchImpl });
  return { db, store, accounts, wizard, writes, reads, posts };
}

const APPS = {
  sonarr: { url: 'http://192.0.2.10:8989', apiKey: 'sonarr-typed' },
  radarr: { url: 'http://192.0.2.10:7878', apiKey: 'radarr-typed' },
  sabnzbd: { url: 'http://192.0.2.10:8080', apiKey: 'sab-typed' },
  prowlarr: { url: 'http://192.0.2.10:9696', apiKey: 'prowlarr-typed' },
  jellyfin: { url: 'http://192.0.2.10:8096', username: 'owner', password: 'correct horse battery' },
};

describe('wizard service', () => {
  it('status lists the ten steps; owner/apps/drives are required', () => {
    const w = world('existing');
    const s = w.wizard.status();
    expect(s.steps.map((x) => x.id)).toEqual(['owner', 'apps', 'provider', 'indexers', 'drives', 'quality', 'people', 'guest', 'extras', 'review']);
    expect(s.steps.filter((x) => x.required).map((x) => x.id)).toEqual(['owner', 'apps', 'drives']);
    expect(s.finished).toBe(false);
  });

  it('existing mode: saving the apps writes nothing to any app, only the store', async () => {
    const w = world('existing', { jfDone: true });
    await w.wizard.save(APPS);
    expect(w.writes).toEqual(['jellyfin:signin:owner', 'jellyfin:key']); // making Brigarr's own Jellyfin key is the one write
    expect(w.store.get('SONARR_URL')).toBe('http://192.0.2.10:8989');
    expect(w.store.get('SONARR_API_KEY')).toBe('sonarr-typed');
    expect(w.store.get('JELLYFIN_API_KEY')).toBe('jf-made-key');
    expect(w.store.get('MANAGED_JELLYFIN_URL')).toBe('http://192.0.2.10:8096');
    expect(w.store.get('JELLYFIN_PASSWORD')).toBeUndefined();
    expect(w.wizard.status().steps.find((x) => x.id === 'apps')!.state).toBe('done');
  });

  it('bundled mode: keys come from the install, Jellyfin first run happens, and the apps are wired at once', async () => {
    const w = world('bundled');
    const t = await w.wizard.test('sonarr', { url: 'http://sonarr:8989' });
    expect(t).toEqual({ ok: true, version: '1.2.3' });
    await w.wizard.save({ sonarr: { url: 'http://sonarr:8989' }, radarr: { url: 'http://radarr:7878' }, sabnzbd: { url: 'http://sabnzbd:8080' }, prowlarr: { url: 'http://prowlarr:9696' }, jellyfin: { url: 'http://jellyfin:8096', username: 'owner', password: 'correct horse battery' } });
    expect(w.store.get('SONARR_API_KEY')).toBe('sonarr-bundled-key');
    expect(w.writes).toEqual([
      'jellyfin:startup:owner', 'jellyfin:signin:owner', 'jellyfin:key',
      'sab:category:movies', 'sab:category:shows', 'sab:category:manual', 'sab:switches',
      'sonarr:download-client:shows', 'sonarr:completed-handling', 'sonarr:jellyfin-connect:jellyfin:8096:jf-made-key',
      'radarr:download-client:movies', 'radarr:completed-handling', 'radarr:jellyfin-connect:jellyfin:8096:jf-made-key',
      'prowlarr:app:sonarr', 'prowlarr:app:radarr',
    ]);
  });

  it('bundled wiring skips a Jellyfin connection that already exists', async () => {
    const w = world('bundled', { connected: ['sonarr'] });
    await w.wizard.save({ sonarr: { url: 'http://sonarr:8989' }, radarr: { url: 'http://radarr:7878' }, sabnzbd: { url: 'http://sabnzbd:8080' }, jellyfin: { url: 'http://jellyfin:8096', username: 'owner', password: 'correct horse battery' } });
    expect(w.writes.filter((x) => x.includes('jellyfin-connect'))).toEqual(['radarr:jellyfin-connect:jellyfin:8096:jf-made-key']);
  });

  it('a Jellyfin already set up by hand asks for its admin login', async () => {
    const w = world('bundled', { jfDone: true });
    expect(await w.wizard.test('jellyfin', { url: 'http://jellyfin:8096' })).toEqual({ ok: false, message: 'This Jellyfin is already set up.', hint: 'Sign in with its admin account instead.' });
  });

  it('testApp never echoes the key in its message', async () => {
    const w = world('existing', { failApp: 'sonarr' });
    const r = await w.wizard.test('sonarr', { url: 'http://192.0.2.10:8989', apiKey: 'sonarr-typed' });
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain('sonarr-typed');
    expect(r).toMatchObject({ message: 'Sonarr refused the key (check it in Sonarr → Settings → General).' });
  });

  it('provider and indexers steps check what the apps already have', async () => {
    const none = world('existing');
    await none.wizard.save(APPS);
    expect(await none.wizard.check('provider')).toEqual({ ok: false, message: 'SABnzbd has no Usenet provider yet.' });
    const some = world('existing', { servers: 2, indexers: 3 });
    await some.wizard.save(APPS);
    expect(await some.wizard.check('provider')).toEqual({ ok: true, message: 'SABnzbd has 2 Usenet providers.' });
    expect(await some.wizard.check('indexers')).toEqual({ ok: true, message: 'Prowlarr has 3 indexers.' });
    expect(some.wizard.status().steps.find((x) => x.id === 'indexers')!.state).toBe('done');
  });

  it('drives step saves the layout; review is blocked until drives is done', async () => {
    const w = world('existing');
    w.accounts.create({ username: 'owner', password: 'correct horse battery', role: 'owner' });
    await w.wizard.save(APPS);
    expect(w.wizard.status().steps.find((x) => x.id === 'review')!.blockedBy).toBe('Finish Drives & folders first.');
    await w.wizard.saveStep('drives', { drives: ['data', 'data2'], defaultDrive: 'data2' });
    expect(loadLayout(w.db)).toEqual({ drives: ['data', 'data2'], defaultDrive: 'data2' });
    expect(w.wizard.status().steps.find((x) => x.id === 'review')!.blockedBy).toBeNull();
  });

  it('people, guest and extras save to the store; TMDB is needed for the guest site', async () => {
    const w = world('existing');
    await w.wizard.saveStep('people', { ownerJellyfinId: 'a'.repeat(32) });
    expect(w.store.get('OWNER_JELLYFIN_ID')).toBe('a'.repeat(32));
    expect(await w.wizard.saveStep('guest', { guestSiteUrl: 'https://media.example', publicJellyfinUrl: 'https://watch.example', invites: 'on' }))
      .toEqual({ ok: true, warning: 'The guest site stays closed until a TMDB token is saved.' });
    expect(w.store.get('GUEST_SITE_URL')).toBe('https://media.example');
    expect(await w.wizard.saveStep('guest', { guestSiteUrl: 'https://media.example', publicJellyfinUrl: 'https://watch.example', invites: 'off', tmdbToken: 't'.repeat(40) })).toEqual({ ok: true });
    expect(w.store.isSecret('TMDB_TOKEN')).toBe(true);
  });

  it('checkDrives asks Sonarr, Radarr, Jellyfin and Brigarr itself, and names a fix', async () => {
    const w = world('existing', { jfDone: true, radarrSees: ['/data/Media-Server'] });
    await w.wizard.save(APPS);
    const r = await w.wizard.checkDrives(['data', 'data2']);
    expect(r.map((x) => `${x.app}:${x.drive}:${x.ok}`)).toEqual([
      'sonarr:data:true', 'sonarr:data2:true', 'radarr:data:true', 'radarr:data2:false', 'jellyfin:data:true', 'jellyfin:data2:true', 'admin:data:true', 'admin:data2:true',
    ]);
  });

  it('quality step marks done; the Discord webhook test must answer 204', async () => {
    const w = world('existing');
    expect(await w.wizard.saveStep('quality', {})).toEqual({ ok: true });
    expect(w.wizard.status().steps.find((x) => x.id === 'quality')!.state).toBe('done');
    expect(await w.wizard.testDiscord('https://discord.com/api/webhooks/1/abc')).toEqual({ ok: true });
    expect(w.posts[0]!.body).toContain('Brigarr test message');
    expect(await w.wizard.testDiscord('https://discord.com/api/webhooks/2/bad')).toEqual({ ok: false, message: 'Discord refused the webhook (HTTP 404).' });
    expect(await w.wizard.testDiscord('https://evil.test/x')).toEqual({ ok: false, message: 'That isn’t a Discord webhook address.' });
  });

  it('stage step: up to the host’s ceiling only; above it names the host command', () => {
    const w = world('existing');
    expect(w.wizard.setStage('setup', 'moves')).toEqual({ ok: true });
    expect(w.store.get('WRITES_STAGE')).toBe('setup');
    expect(w.wizard.setStage('all', 'moves')).toEqual({ ok: false, message: 'Stage “all” also changes the server (read-write media folders). Run brigarr-install --stage all on the server.' });
    expect(w.store.get('WRITES_STAGE')).toBe('setup');
  });

  it('skip marks skipped; finish ends the wizard', () => {
    const w = world('existing');
    w.wizard.skip('extras');
    expect(w.wizard.status().steps.find((x) => x.id === 'extras')!.state).toBe('skipped');
    w.wizard.finish();
    expect(w.wizard.status().finished).toBe(true);
  });
});

describe('guest step defaults (audit F4)', () => {
  it('bundled: this server\'s address with the guest and Jellyfin ports, invites on; existing installs get none', () => {
    expect(guestDefaults('bundled', 'https://192.0.2.7:8790')).toEqual({ guestSiteUrl: 'https://192.0.2.7:8792', publicJellyfinUrl: 'http://192.0.2.7:8096', invites: 'on' });
    expect(guestDefaults('bundled', 'https://brigarr.lan:8790/')).toEqual({ guestSiteUrl: 'https://brigarr.lan:8792', publicJellyfinUrl: 'http://brigarr.lan:8096', invites: 'on' });
    expect(guestDefaults('existing', 'https://192.0.2.7:8790')).toBeNull();
    expect(guestDefaults('bundled', 'https://localhost:8790')).toBeNull(); // no real address known: leave the fields empty
  });
});

describe('editing the apps later keeps Brigarr\'s Jellyfin key (audit F13)', () => {
  const jfSaved = (w: ReturnType<typeof world>) => {
    w.store.set('JELLYFIN_URL', 'http://jellyfin:8096', { sub: 't', name: 't' });
    w.store.set('JELLYFIN_API_KEY', 'jf-kept-key', { sub: 't', name: 't' });
  };

  it('no password needed while the stored key answers; nothing new is made in Jellyfin', async () => {
    const w = world('bundled', { jfDone: true });
    jfSaved(w);
    expect(await w.wizard.test('jellyfin', { url: 'http://jellyfin:8096' })).toEqual({ ok: true, version: '1.2.3' });
    await w.wizard.save({ jellyfin: { url: 'http://jellyfin:8096' } });
    expect(w.store.get('JELLYFIN_API_KEY')).toBe('jf-kept-key');
    expect(w.writes.filter((x) => x.startsWith('jellyfin:'))).toEqual([]);
  });

  it('a typed password still keeps a working key (no pile of keys in Jellyfin)', async () => {
    const w = world('bundled', { jfDone: true });
    jfSaved(w);
    await w.wizard.save({ jellyfin: { url: 'http://jellyfin:8096', username: 'owner', password: 'correct horse battery' } });
    expect(w.store.get('JELLYFIN_API_KEY')).toBe('jf-kept-key');
    expect(w.writes).not.toContain('jellyfin:key');
  });

  it('a stored key that no longer answers (or another Jellyfin) needs the admin login again', async () => {
    const w = world('bundled', { jfDone: true, failApp: 'jellyfin' });
    jfSaved(w);
    expect(await w.wizard.test('jellyfin', { url: 'http://jellyfin:8096' })).toEqual({ ok: false, message: 'This Jellyfin is already set up.', hint: 'Sign in with its admin account instead.' });
    const other = world('bundled', { jfDone: true });
    jfSaved(other);
    expect((await other.wizard.test('jellyfin', { url: 'http://192.0.2.9:8096' })).ok).toBe(false);
  });
});

describe('apps step and the bundled wiring (review minor)', () => {
  it('a wiring failure leaves step 2 to do (not ✓) and says what failed', async () => {
    const broken = world('bundled', { failWire: true });
    await expect(broken.wizard.save({ sonarr: { url: 'http://sonarr:8989' }, radarr: { url: 'http://radarr:7878' }, sabnzbd: { url: 'http://sabnzbd:8080' }, jellyfin: { url: 'http://jellyfin:8096', username: 'owner', password: 'correct horse battery' } }))
      .rejects.toThrow('Connecting the apps to each other failed (SABnzbd categories). Save again to retry.');
    expect(broken.wizard.status().steps.find((s) => s.id === 'apps')!.state).toBe('todo');
  });
});
