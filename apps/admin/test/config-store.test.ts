import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/server/config';
import { bootReadiness, bundledDefaults, effectiveEnv, ignoredEnv, importFromEnv, startLogLine } from '../src/server/config-store';
import { openDb } from '../src/server/db';
import { openStore, type Store } from '../src/server/store';
import { goodEnv, james } from './helpers';

function store(): { s: Store; db: ReturnType<typeof openDb> } {
  const dir = mkdtempSync(join(tmpdir(), 'brigarr-cs-'));
  const key = join(dir, 'store.key');
  writeFileSync(key, randomBytes(32));
  chmodSync(key, 0o600);
  const db = openDb(':memory:');
  const s = openStore(db, key);
  if (s.locked) throw new Error(s.reason);
  return { s, db };
}

/** Every setting name production 0.15.1 uses, with fake values. */
function productionEnv(): NodeJS.ProcessEnv {
  return {
    ...goodEnv(),
    WRITE_HOSTS: 'sonarr-copy:8989,radarr-copy:7878',
    WRITES_STAGE: 'all',
    TZ: 'America/New_York',
    PORT: '8790',
    CONFIG_DIR: '/config',
    SABNZBD_URL: 'http://sab-copy:8080', SABNZBD_API_KEY: 'sab-secret-5',
    PROWLARR_URL: 'http://prowlarr-copy:9696', PROWLARR_API_KEY: 'prowlarr-secret-6',
    TMDB_TOKEN: 'tmdb-secret-7',
    INVITE_ACCOUNTS: 'off',
    KIDS_LIBRARIES: 'Kids Movies,Kids Shows',
  };
}

describe('config from bootstrap env + store', () => {
  it('store wins over env for a setting, bootstrap names always come from env', () => {
    const { s } = store();
    s.set('SONARR_URL', 'http://192.0.2.10:8989', james);
    s.set('PORT', '9999', james); // bootstrap name: must be ignored from the store
    const env = effectiveEnv({ SONARR_URL: 'http://old:8989', PORT: '8790' }, s);
    expect(env.SONARR_URL).toBe('http://192.0.2.10:8989');
    expect(env.PORT).toBe('8790');
  });

  it('import copies every set value once and logs "imported from environment"', () => {
    const { s, db } = store();
    const r = importFromEnv(s, { SONARR_URL: 'http://a:1', SONARR_API_KEY: 'k-123456', PORT: '8790', EMPTY: '' });
    expect(r.imported.sort()).toEqual(['SONARR_API_KEY', 'SONARR_URL']);
    expect(s.get('SONARR_API_KEY')).toBe('k-123456');
    const who = db.prepare("SELECT DISTINCT who_name FROM change_log WHERE action = 'store:set'").all() as { who_name: string }[];
    expect(who).toEqual([{ who_name: 'Brigarr (imported from environment)' }]);
  });

  it('an install that imported its settings counts as set up (the wizard stays closed)', () => {
    const { s } = store();
    importFromEnv(s, { SONARR_URL: 'http://a:1', SONARR_API_KEY: 'k-123456' });
    expect(s.get('WIZARD_DONE')).toBe('1');
    const fresh = store();
    importFromEnv(fresh.s, {});
    expect(fresh.s.get('WIZARD_DONE')).toBeUndefined();
    // A fresh install's own generated tokens are imported too, but that isn't "already set up".
    const installed = store();
    importFromEnv(installed.s, { SESSION_KEY: 'x'.repeat(44), GUEST_API_TOKEN: 'g'.repeat(64), HELPER_TOKEN: 'h'.repeat(64) });
    expect(installed.s.get('WIZARD_DONE')).toBeUndefined();
  });

  it('a bundled install starts at stage all (nothing of anyone’s to protect); an existing one, and a chosen stage, stay', () => {
    const b = store();
    bundledDefaults(b.s, { BRIGARR_INSTALL: 'bundled' });
    expect(b.s.get('WRITES_STAGE')).toBe('all');
    b.s.set('WRITES_STAGE', 'setup', james);
    bundledDefaults(b.s, { BRIGARR_INSTALL: 'bundled' });
    expect(b.s.get('WRITES_STAGE')).toBe('setup');
    const e = store();
    bundledDefaults(e.s, { BRIGARR_INSTALL: 'existing' });
    expect(e.s.get('WRITES_STAGE')).toBeUndefined();
  });

  it('import does nothing when the store already has values', () => {
    const { s } = store();
    s.set('TZ', 'Europe/Oslo', james);
    expect(importFromEnv(s, { SONARR_URL: 'http://a:1' })).toEqual({ imported: [] });
    expect(s.get('SONARR_URL')).toBeUndefined();
  });

  it('0.15.1 env imports and gives the same config (stage capped only by an explicit ceiling)', () => {
    const { s } = store();
    const env = productionEnv();
    importFromEnv(s, env);
    const bootstrapOnly = { PORT: env.PORT, CONFIG_DIR: env.CONFIG_DIR, TZ: env.TZ };
    const before = loadConfig(env);
    const after = loadConfig(effectiveEnv(bootstrapOnly, s));
    expect({ ...after, sessionKey: after.sessionKey.toString('base64') }).toEqual({ ...before, sessionKey: before.sessionKey.toString('base64') });
  });

  it('effective stage = min(store, ceiling)', () => {
    const cases: [string, string | undefined, string][] = [
      ['all', 'moves', 'moves'], ['setup', 'all', 'setup'], ['all', 'all', 'all'], ['moves', 'off', 'off'], ['all', undefined, 'all'],
    ];
    for (const [stage, ceiling, want] of cases) {
      const c = loadConfig({ ...goodEnv(), WRITES_STAGE: stage, ...(ceiling ? { STAGE_CEILING: ceiling } : {}) });
      expect(c.writesStage, `${stage}/${ceiling}`).toBe(want);
      expect(c.stageCeiling).toBe((ceiling ?? 'all'));
    }
  });

  it('without WRITE_HOSTS in env or store, the store derives it from the apps it holds', () => {
    const { s } = store();
    s.set('SONARR_URL', 'http://192.0.2.10:8989', james);
    s.set('RADARR_URL', 'http://192.0.2.10:7878', james);
    expect(effectiveEnv({}, s).WRITE_HOSTS).toBe('192.0.2.10:8989,192.0.2.10:7878');
    s.set('WRITE_HOSTS', 'only:1', james);
    expect(effectiveEnv({}, s).WRITE_HOSTS).toBe('only:1');
  });

  it('no OIDC and no owner → bootstrap mode; apps + owner → full', () => {
    const noOidc = { ...goodEnv(), OIDC_ISSUER: undefined, OIDC_CLIENT_ID: undefined, OIDC_CLIENT_SECRET: undefined, OIDC_REDIRECT_URL: undefined };
    expect(bootReadiness(noOidc, false)).toEqual({ mode: 'bootstrap', missing: ['an owner account or OIDC sign-in'] });
    expect(bootReadiness(noOidc, true)).toEqual({ mode: 'full', missing: [] });
    expect(bootReadiness(goodEnv(), false).mode).toBe('full');
    expect(bootReadiness({ SESSION_KEY: 'x' }, true)).toEqual({ mode: 'bootstrap', missing: ['SONARR_URL', 'SONARR_API_KEY', 'RADARR_URL', 'RADARR_API_KEY', 'JELLYFIN_URL', 'JELLYFIN_API_KEY'] });
  });

  it('OIDC is all four or none', () => {
    expect(() => loadConfig({ ...goodEnv(), OIDC_CLIENT_SECRET: undefined })).toThrow(/OIDC/);
    const c = loadConfig({ ...goodEnv(), OIDC_ISSUER: undefined, OIDC_CLIENT_ID: undefined, OIDC_CLIENT_SECRET: undefined, OIDC_REDIRECT_URL: undefined, ADMIN_URL: 'https://192.0.2.5:8790' });
    expect(c.oidc).toBeNull();
  });

  it('the start log line names imported and ignored env settings, never values', () => {
    const { s } = store();
    s.set('SONARR_API_KEY', 'store-value-1', james);
    const ignored = ignoredEnv({ SONARR_API_KEY: 'env-value-2', PORT: '8790' }, s);
    expect(ignored).toEqual(['SONARR_API_KEY']);
    const line = startLogLine({ imported: ['TZ'] }, ignored);
    expect(line).toBe('settings: imported TZ from the environment; ignoring SONARR_API_KEY from the environment (the stored value wins)');
    expect(line).not.toContain('env-value-2');
    expect(line).not.toContain('store-value-1');
  });
});
