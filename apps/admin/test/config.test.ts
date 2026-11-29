import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/server/config';
import { goodEnv } from './helpers';

describe('loadConfig', () => {
  it('applies defaults', () => {
    const c = loadConfig(goodEnv());
    expect(c).toMatchObject({ adminGroup: 'brigarr-admins', configDir: '/config', port: 8790, refreshMinutes: 15, https: null, devFakeData: false });
    expect(c.secretValues).toEqual(expect.arrayContaining(['sonarr-secret-1', 'radarr-secret-2', 'jellyfin-secret-3', 'oidc-secret-4']));
  });

  it('names a missing setting without printing any values', () => {
    const env = goodEnv();
    delete env.SONARR_API_KEY;
    let message = '';
    try { loadConfig(env); } catch (e) { message = (e as Error).message; }
    expect(message).toContain('SONARR_API_KEY');
    for (const v of Object.values(goodEnv())) expect(message).not.toContain(v as string);
  });

  it('reads a secret from a _FILE path', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hm-'));
    writeFileSync(join(dir, 'k'), 'from-file-key\n');
    const env = goodEnv();
    delete env.SONARR_API_KEY;
    env.SONARR_API_KEY_FILE = join(dir, 'k');
    expect(loadConfig(env).sonarr.apiKey).toBe('from-file-key');
  });

  it('rejects a short session key', () => {
    expect(() => loadConfig({ ...goodEnv(), SESSION_KEY: Buffer.alloc(16).toString('base64') })).toThrow(/SESSION_KEY/);
  });

  it('needs both HTTPS files or neither', () => {
    expect(() => loadConfig({ ...goodEnv(), HTTPS_CERT_FILE: '/x.crt' })).toThrow(/HTTPS_CERT_FILE.*HTTPS_KEY_FILE|HTTPS_KEY_FILE/);
    expect(loadConfig({ ...goodEnv(), HTTPS_CERT_FILE: '/x.crt', HTTPS_KEY_FILE: '/x.key' }).https).toEqual({ certFile: '/x.crt', keyFile: '/x.key' });
  });

  it('allows fake data only when NODE_ENV=development', () => {
    expect(() => loadConfig({ ...goodEnv(), DEV_FAKE_DATA: '1', NODE_ENV: 'production' })).toThrow(/DEV_FAKE_DATA/);
    expect(() => loadConfig({ ...goodEnv(), DEV_FAKE_DATA: '1' })).toThrow(/DEV_FAKE_DATA/);
    expect(() => loadConfig({ ...goodEnv(), DEV_FAKE_DATA: '1', NODE_ENV: 'staging' })).toThrow(/DEV_FAKE_DATA/);
    expect(loadConfig({ ...goodEnv(), DEV_FAKE_DATA: '1', NODE_ENV: 'development' }).devFakeData).toBe(true);
  });

  it('runs with TMDB off when no token is set', () => {
    expect(loadConfig(goodEnv()).tmdb).toBeNull();
  });

  it('reads the TMDB token from a file and treats it as a secret', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hm-'));
    writeFileSync(join(dir, 't'), 'tmdb-token-5\n');
    const c = loadConfig({ ...goodEnv(), TMDB_TOKEN_FILE: join(dir, 't') });
    expect(c.tmdb).toEqual({ token: 'tmdb-token-5' });
    expect(c.secretValues).toContain('tmdb-token-5');
  });

  it('treats an empty TMDB token file as TMDB off', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hm-'));
    writeFileSync(join(dir, 't'), '\n');
    expect(loadConfig({ ...goodEnv(), TMDB_TOKEN_FILE: join(dir, 't') }).tmdb).toBeNull();
  });

  describe('writes and managed Jellyfin', () => {
    it('parses WRITE_HOSTS, trimmed, lower-cased, empties dropped', () => {
      expect(loadConfig({ ...goodEnv(), WRITE_HOSTS: ' Sonarr-Copy, ,radarr-copy' }).writeHosts).toEqual(new Set(['sonarr-copy', 'radarr-copy']));
      expect(loadConfig(goodEnv()).writeHosts).toEqual(new Set());
      expect(loadConfig(goodEnv()).managedJellyfin).toBeNull();
    });

    it('needs the managed Jellyfin URL and key together', () => {
      expect(() => loadConfig({ ...goodEnv(), MANAGED_JELLYFIN_URL: 'http://jf-copy:8096' })).toThrow(/MANAGED_JELLYFIN_URL.*MANAGED_JELLYFIN_API_KEY/);
      expect(() => loadConfig({ ...goodEnv(), MANAGED_JELLYFIN_API_KEY: 'k' })).toThrow(/MANAGED_JELLYFIN_URL.*MANAGED_JELLYFIN_API_KEY/);
    });

    it('reads the managed key and counts it as a secret', () => {
      const c = loadConfig({ ...goodEnv(), MANAGED_JELLYFIN_URL: 'http://jf-copy:8096', MANAGED_JELLYFIN_API_KEY: 'managed-key-9' });
      expect(c.managedJellyfin).toEqual({ url: 'http://jf-copy:8096', apiKey: 'managed-key-9' });
      expect(c.secretValues).toContain('managed-key-9');
    });

    it('refuses a writable managed Jellyfin that is the real one', () => {
      const env = { ...goodEnv(), MANAGED_JELLYFIN_URL: 'http://192.0.2.55:8097', MANAGED_JELLYFIN_API_KEY: 'k', WRITE_HOSTS: '192.0.2.55' };
      expect(() => loadConfig(env)).toThrow('Config error: MANAGED_JELLYFIN_URL is the read-only Jellyfin; set it on purpose in phase 8 with ALLOW_REAL_JELLYFIN_WRITES=1');
      expect(() => loadConfig({ ...env, WRITE_HOSTS: 'other' })).not.toThrow();
    });

    it('the same check works with host:port entries, and ALLOW_REAL_JELLYFIN_WRITES=1 lets it through (phase 8b)', () => {
      const env = { ...goodEnv(), JELLYFIN_URL: 'http://192.0.2.55:8096', MANAGED_JELLYFIN_URL: 'http://192.0.2.55:8096', MANAGED_JELLYFIN_API_KEY: 'k', WRITE_HOSTS: '192.0.2.55:8096' };
      expect(() => loadConfig(env)).toThrow('Config error: MANAGED_JELLYFIN_URL is the read-only Jellyfin');
      expect(() => loadConfig({ ...env, WRITE_HOSTS: '192.0.2.55:8989' })).not.toThrow();
      expect(loadConfig({ ...env, ALLOW_REAL_JELLYFIN_WRITES: '1' }).managedJellyfin?.url).toBe('http://192.0.2.55:8096');
    });
  });
  describe('Seerr (phase 8b)', () => {
    it('is off by default', () => {
      expect(loadConfig(goodEnv()).seerr).toBeNull();
    });
    it('needs SEERR_URL and the key together; the key is a secret', () => {
      expect(() => loadConfig({ ...goodEnv(), SEERR_URL: 'http://192.0.2.55:5055' })).toThrow('Config error: set both SEERR_URL and SEERR_API_KEY_FILE, or neither');
      expect(() => loadConfig({ ...goodEnv(), SEERR_API_KEY: 'seerr-key-1' })).toThrow('Config error: set both SEERR_URL and SEERR_API_KEY_FILE, or neither');
      const c = loadConfig({ ...goodEnv(), SEERR_URL: 'http://192.0.2.55:5055', SEERR_API_KEY: 'seerr-key-1' });
      expect(c.seerr).toEqual({ url: 'http://192.0.2.55:5055', apiKey: 'seerr-key-1' });
      expect(c.secretValues).toContain('seerr-key-1');
    });
    it('Prowlarr: URL and key together, key is a secret, an empty key file means not set', () => {
      expect(loadConfig(goodEnv()).prowlarr).toBeNull();
      expect(() => loadConfig({ ...goodEnv(), PROWLARR_URL: 'http://192.0.2.55:9696' })).toThrow('Config error: set both PROWLARR_URL and PROWLARR_API_KEY_FILE, or neither');
      expect(() => loadConfig({ ...goodEnv(), PROWLARR_URL: 'http://192.0.2.55:9696', PROWLARR_API_KEY: '  ' })).toThrow('set both PROWLARR_URL');
      expect(loadConfig({ ...goodEnv(), PROWLARR_URL: '', PROWLARR_API_KEY: '' }).prowlarr).toBeNull();
      const c = loadConfig({ ...goodEnv(), PROWLARR_URL: 'http://192.0.2.55:9696', PROWLARR_API_KEY: 'prowlarr-key-1' });
      expect(c.prowlarr).toEqual({ url: 'http://192.0.2.55:9696', apiKey: 'prowlarr-key-1' });
      expect(c.secretValues).toContain('prowlarr-key-1');
    });
  });
  describe('SABnzbd and hook', () => {
    const tok = 't'.repeat(32);
    const sab = { SABNZBD_URL: 'http://sab:8080', SABNZBD_API_KEY: 'sab-key-77' };

    it('is off by default with empty roots', () => {
      const c = loadConfig(goodEnv());
      expect(c.sabnzbd).toBeNull();
      expect(c.hookToken).toBeNull();
      expect(c.sabRoots).toEqual({ complete: [], held: {} });
    });

    it('SAB_* parse; roots are trimmed and lose trailing slashes; key and token are secrets', () => {
      const c = loadConfig({ ...goodEnv(), ...sab, HOOK_TOKEN: tok, SAB_COMPLETE_ROOTS: ' /data/complete/ , /data3/complete//', SAB_HELD_ROOTS: '/data/held/,/data3/held' });
      expect(c.sabnzbd).toEqual({ url: 'http://sab:8080', apiKey: 'sab-key-77' });
      expect(c.hookToken).toBe(tok);
      expect(c.sabRoots).toEqual({ complete: ['/data/complete', '/data3/complete'], held: { '/data/complete': '/data/held', '/data3/complete': '/data3/held' } });
      expect(c.secretValues).toEqual(expect.arrayContaining(['sab-key-77', tok]));
    });

    it('reads the key and token from _FILE', () => {
      const dir = mkdtempSync(join(tmpdir(), 'brigarr-'));
      writeFileSync(join(dir, 'k'), 'file-sab-key\n');
      writeFileSync(join(dir, 't'), `${tok}\n`);
      const c = loadConfig({ ...goodEnv(), SABNZBD_URL: 'http://sab:8080', SABNZBD_API_KEY_FILE: join(dir, 'k'), HOOK_TOKEN_FILE: join(dir, 't') });
      expect(c.sabnzbd?.apiKey).toBe('file-sab-key');
      expect(c.hookToken).toBe(tok);
    });

    it('HOOK_TOKEN shorter than 32 is an error naming HOOK_TOKEN only', () => {
      let message = '';
      try { loadConfig({ ...goodEnv(), HOOK_TOKEN: 'short-token' }); } catch (e) { message = (e as Error).message; }
      expect(message).toContain('HOOK_TOKEN');
      expect(message).not.toContain('short-token');
      expect(message).not.toMatch(/SONARR|SABNZBD|SAB_/);
    });

    it('needs SABnzbd URL and key together', () => {
      expect(() => loadConfig({ ...goodEnv(), SABNZBD_URL: 'http://sab:8080' })).toThrow(/SABNZBD_URL.*SABNZBD_API_KEY/);
      expect(() => loadConfig({ ...goodEnv(), SABNZBD_API_KEY: 'k' })).toThrow(/SABNZBD_URL.*SABNZBD_API_KEY/);
    });

    it('complete and held roots must match in length, and be absolute', () => {
      expect(() => loadConfig({ ...goodEnv(), SAB_COMPLETE_ROOTS: '/a,/b', SAB_HELD_ROOTS: '/c' })).toThrow(/SAB_COMPLETE_ROOTS.*SAB_HELD_ROOTS/);
      expect(() => loadConfig({ ...goodEnv(), SAB_COMPLETE_ROOTS: '/a' })).toThrow(/SAB_COMPLETE_ROOTS.*SAB_HELD_ROOTS/);
      expect(() => loadConfig({ ...goodEnv(), SAB_COMPLETE_ROOTS: 'rel/a', SAB_HELD_ROOTS: '/c' })).toThrow(/SAB_COMPLETE_ROOTS/);
      expect(() => loadConfig({ ...goodEnv(), SAB_COMPLETE_ROOTS: '/a', SAB_HELD_ROOTS: 'c' })).toThrow(/SAB_HELD_ROOTS/);
    });
  });

  describe('helper and time zone (phase 5)', () => {
    const tok = 'h'.repeat(32);
    it('is off by default', () => {
      expect(loadConfig(goodEnv()).helper).toBeNull();
    });
    it('reads the helper URL and token file; the token is a secret', () => {
      const dir = mkdtempSync(join(tmpdir(), 'brigarr-'));
      writeFileSync(join(dir, 'h'), `${tok}\n`);
      const c = loadConfig({ ...goodEnv(), HELPER_URL: 'http://brigarr-helper:8791', HELPER_TOKEN_FILE: join(dir, 'h') });
      expect(c.helper).toEqual({ url: 'http://brigarr-helper:8791', token: tok });
      expect(c.secretValues).toContain(tok);
    });
    it('HELPER_URL without token file fails with a settings-only message', () => {
      let message = '';
      try { loadConfig({ ...goodEnv(), HELPER_URL: 'http://brigarr-helper:8791' }); } catch (e) { message = (e as Error).message; }
      expect(message).toBe('Config error: set both HELPER_URL and HELPER_TOKEN, or neither');
      expect(() => loadConfig({ ...goodEnv(), HELPER_TOKEN: tok })).toThrow(/HELPER_URL.*HELPER_TOKEN/);
    });
    it('HELPER_TOKEN shorter than 32 is an error', () => {
      expect(() => loadConfig({ ...goodEnv(), HELPER_URL: 'http://h:1', HELPER_TOKEN: 'short' })).toThrow(/HELPER_TOKEN/);
    });
    it('takes TZ, defaulting to the host zone', () => {
      expect(loadConfig({ ...goodEnv(), TZ: 'Europe/London' }).tz).toBe('Europe/London');
      expect(loadConfig(goodEnv()).tz).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    });
  });

  describe('updater (phase 7a)', () => {
    it('all unset → off; URL needs token and CA', () => {
      expect(loadConfig(goodEnv()).updater).toBeNull();
      expect(() => loadConfig({ ...goodEnv(), UPDATER_URL: 'https://192.0.2.55:8794' })).toThrow('UPDATER');
    });
    it('URL + token + CA → on; token kept out of logs; BRIGARR_REPO optional', () => {
      const dir = mkdtempSync(join(tmpdir(), 'ca-'));
      writeFileSync(join(dir, 'cert.pem'), '-----BEGIN CERTIFICATE-----\nX\n-----END CERTIFICATE-----\n');
      const tok = 'u'.repeat(40);
      const c = loadConfig({ ...goodEnv(), UPDATER_URL: 'https://192.0.2.55:8794', UPDATER_TOKEN: tok, UPDATER_CA_FILE: join(dir, 'cert.pem'), BRIGARR_REPO: 'owner/brigarr' });
      expect(c.updater).toMatchObject({ url: 'https://192.0.2.55:8794', token: tok });
      expect(c.updater!.ca).toContain('BEGIN CERTIFICATE');
      expect(c.brigarrRepo).toBe('owner/brigarr');
      expect(c.secretValues).toContain(tok);
      expect(() => loadConfig({ ...goodEnv(), UPDATER_URL: 'http://192.0.2.55:8794', UPDATER_TOKEN: tok, UPDATER_CA_FILE: join(dir, 'cert.pem') })).toThrow('UPDATER_URL');
    });
  });

  describe('invites (phase 6d)', () => {
    it('INVITE_ACCOUNTS defaults off; test/on accepted; other values refused', () => {
      expect(loadConfig(goodEnv()).invites).toEqual({ mode: 'off', siteUrl: null });
      const t = loadConfig({ ...goodEnv(), INVITE_ACCOUNTS: 'test', GUEST_SITE_URL: 'https://192.0.2.216:8792' });
      expect(t.invites).toEqual({ mode: 'test', siteUrl: 'https://192.0.2.216:8792' });
      expect(loadConfig({ ...goodEnv(), INVITE_ACCOUNTS: 'on', GUEST_SITE_URL: 'https://r.example' }).invites.mode).toBe('on');
      expect(() => loadConfig({ ...goodEnv(), INVITE_ACCOUNTS: 'yes' })).toThrow('INVITE_ACCOUNTS');
    });
    it('GUEST_SITE_URL required when INVITE_ACCOUNTS is not off', () => {
      expect(() => loadConfig({ ...goodEnv(), INVITE_ACCOUNTS: 'test' })).toThrow('GUEST_SITE_URL');
    });
  });

  describe('discord alerts (phase 6b §6.8)', () => {
    it('off by default; a webhook URL turns them on and is kept out of logs; anything else is refused', () => {
      expect(loadConfig(goodEnv()).discord).toBeNull();
      const hook = 'https://discord.com/api/webhooks/123/' + 'a'.repeat(40);
      const c = loadConfig({ ...goodEnv(), DISCORD_WEBHOOK_URL: hook });
      expect(c.discord).toMatchObject({ mode: 'webhook', webhookUrl: hook });
      expect(c.discord?.adminUrl).toMatch(/^https?:\/\/[^/]+$/);
      expect(c.secretValues).toContain(hook);
      expect(() => loadConfig({ ...goodEnv(), DISCORD_WEBHOOK_URL: 'https://example.com/x' })).toThrow('DISCORD_WEBHOOK_URL');
    });
  });

  describe('discord bot (phase 7b)', () => {
    const tokenFile = (): string => {
      const d = mkdtempSync(join(tmpdir(), 'bot-'));
      writeFileSync(join(d, 't'), 'abc.def.ghi\n');
      return join(d, 't');
    };
    const bot = () => ({ DISCORD_BOT_TOKEN_FILE: tokenFile(), DISCORD_OWNER_ID: '123456789012345678', DISCORD_CHANNEL_ID: '876543210987654321' });
    it('bot config needs token file, owner and channel ids', () => {
      const c = loadConfig({ ...goodEnv(), ...bot() });
      expect(c.discord).toMatchObject({ mode: 'bot', token: 'abc.def.ghi', ownerId: '123456789012345678', channelId: '876543210987654321', testPrefix: false });
      expect(c.secretValues).toContain('abc.def.ghi');
      expect(() => loadConfig({ ...goodEnv(), ...bot(), DISCORD_OWNER_ID: '12x' })).toThrow('Config error: DISCORD_OWNER_ID');
      expect(() => loadConfig({ ...goodEnv(), ...bot(), DISCORD_CHANNEL_ID: '' })).toThrow('DISCORD_CHANNEL_ID');
      expect(() => loadConfig({ ...goodEnv(), ...bot(), DISCORD_BOT_TOKEN_FILE: '/nope/token' })).toThrow('DISCORD_BOT_TOKEN_FILE');
    });
    it('bot wins over the webhook; the webhook alone still works; test prefix', () => {
      const hook = 'https://discord.com/api/webhooks/123/' + 'a'.repeat(40);
      expect(loadConfig({ ...goodEnv(), ...bot(), DISCORD_WEBHOOK_URL: hook }).discord?.mode).toBe('bot');
      expect(loadConfig({ ...goodEnv(), DISCORD_WEBHOOK_URL: hook }).discord).toMatchObject({ mode: 'webhook', webhookUrl: hook });
      expect(loadConfig({ ...goodEnv(), ...bot(), DISCORD_TEST_PREFIX: '1' }).discord?.testPrefix).toBe(true);
    });
  });

  it('GitHub token is optional and kept out of logs (phase 7b)', () => {
    expect(loadConfig(goodEnv()).githubToken).toBeNull();
    const c = loadConfig({ ...goodEnv(), GITHUB_TOKEN: 'ghp_' + 'x'.repeat(36) });
    expect(c.githubToken).toBe('ghp_' + 'x'.repeat(36));
    expect(c.secretValues).toContain(c.githubToken);
  });

  it('status needs both token and allowed-from (phase 7c)', () => {
    expect(loadConfig(goodEnv()).status).toBeNull();
    const c = loadConfig({ ...goodEnv(), STATUS_TOKEN: 's'.repeat(32), STATUS_ALLOWED_FROM: '192.0.2.214, 192.0.2.215' });
    expect(c.status?.allowedFrom).toEqual(new Set(['192.0.2.214', '192.0.2.215']));
    expect(c.secretValues).toContain('s'.repeat(32));
    expect(() => loadConfig({ ...goodEnv(), STATUS_TOKEN: 's'.repeat(32) })).toThrow('Config error: set STATUS_TOKEN_FILE and STATUS_ALLOWED_FROM together');
    expect(() => loadConfig({ ...goodEnv(), STATUS_TOKEN: 's'.repeat(32), STATUS_ALLOWED_FROM: 'x' })).toThrow('STATUS_ALLOWED_FROM');
  });

  describe('guest internal API (phase 6b)', () => {
    const tok = 'g'.repeat(32);
    it('is off by default; with a token it listens on 8793 and knows the owner and kids libraries', () => {
      expect(loadConfig(goodEnv()).internalApi).toBeNull();
      const c = loadConfig({ ...goodEnv(), GUEST_API_TOKEN: tok, GUEST_ADMIN_CIDR: '172.30.93.0/24', OWNER_JELLYFIN_ID: '0123456789abcdef0123456789abcdef' });
      expect(c.internalApi).toEqual({ token: tok, port: 8793, guestNet: { base: 0xac1e5d00, mask: 0xffffff00 } });
      expect(c.ownerJellyfinId).toBe('0123456789abcdef0123456789abcdef');
      expect(c.kidsLibraries).toEqual(['Kids Movies', 'Kids Shows']);
      expect(c.secretValues).toContain(tok);
    });
    it('a short token is refused', () => {
      expect(() => loadConfig({ ...goodEnv(), GUEST_API_TOKEN: 'short' })).toThrow('GUEST_API_TOKEN');
    });
    it('needs the guest-admin subnet (fails closed) and refuses a bad one', () => {
      expect(() => loadConfig({ ...goodEnv(), GUEST_API_TOKEN: tok })).toThrow('GUEST_ADMIN_CIDR');
      expect(() => loadConfig({ ...goodEnv(), GUEST_API_TOKEN: tok, GUEST_ADMIN_CIDR: '172.30.93.0' })).toThrow('GUEST_ADMIN_CIDR');
    });
  });
});
