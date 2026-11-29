import Fastify from 'fastify';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createAccounts } from '../src/server/accounts';
import { createAuth } from '../src/server/auth';
import { loadConfig } from '../src/server/config';
import { bootReadiness, effectiveEnv, ignoredEnv, importFromEnv } from '../src/server/config-store';
import { openDb } from '../src/server/db';
import { guestSettingsAnswer } from '../src/server/internal-api';
import { openStore, type Store } from '../src/server/store';
import { goodEnv } from './helpers';

/** 0.15.1 production, shaped like deploy/production/compose.yml (fake values). */
function production(): NodeJS.ProcessEnv {
  return {
    ...goodEnv(), WRITES_STAGE: 'all', ADMIN_GROUP: 'brigarr-admins', TZ: 'America/New_York', PORT: '8790', CONFIG_DIR: '/config',
    WRITE_HOSTS: '192.0.2.55:8989,192.0.2.55:7878', SABNZBD_URL: 'http://192.0.2.55:8080', SABNZBD_API_KEY: 'sab-secret-5',
    PROWLARR_URL: 'http://192.0.2.55:9696', PROWLARR_API_KEY: 'prowlarr-secret-6', SEERR_URL: 'http://192.0.2.55:5055', SEERR_API_KEY: 'seerr-secret',
    TMDB_TOKEN: 'tmdb-secret-7', GUEST_API_TOKEN: 'g'.repeat(64), GUEST_ADMIN_CIDR: '172.30.93.0/24', INTERNAL_PORT: '8793',
    HELPER_URL: 'http://brigarr-helper:8791', HELPER_TOKEN: 'h'.repeat(64), INVITE_ACCOUNTS: 'off', GUEST_SITE_URL: 'https://192.0.2.17:8792',
    OWNER_JELLYFIN_ID: 'a'.repeat(32), KIDS_LIBRARIES: 'Kids Movies,Kids Shows', SAB_COMPLETE_ROOTS: '/data3/SABNZBD/complete', SAB_HELD_ROOTS: '/data3/SABNZBD/held',
  };
}
function store(): { s: Store; db: ReturnType<typeof openDb> } {
  const dir = mkdtempSync(join(tmpdir(), 'brigarr-up-'));
  const key = join(dir, 'k'); writeFileSync(key, randomBytes(32)); chmodSync(key, 0o600);
  const db = openDb(':memory:');
  return { s: openStore(db, key) as Store, db };
}

describe('James’s upgrade from 0.15.1', () => {
  it('production-shaped env imports, OIDC kept, no setup mode, no owner needed, same config', () => {
    const { s, db } = store();
    const env = production();
    importFromEnv(s, env);
    const merged = effectiveEnv(env, s);
    expect(bootReadiness(merged, createAccounts({ db, store: s }).count() > 0)).toEqual({ mode: 'full', missing: [] });
    expect(loadConfig(merged)).toEqual(loadConfig(env));
    expect(s.get('WIZARD_DONE')).toBe('1');
  });

  it('review C1: after the import, WRITES_STAGE=off ./brigarr-up still stops writes (the ceiling follows the stage)', () => {
    const { s } = store();
    importFromEnv(s, { ...production(), STAGE_CEILING: 'all' });
    expect(s.get('WRITES_STAGE')).toBe('all');
    const later = { ...production(), WRITES_STAGE: 'off', STAGE_CEILING: 'off' };
    expect(loadConfig(effectiveEnv(later, s)).writesStage).toBe('off');
  });

  it('review I6: rotated shared tokens follow their files, never a stored copy', () => {
    const { s } = store();
    importFromEnv(s, { ...production(), HOOK_TOKEN: 'k'.repeat(64) });
    for (const n of ['GUEST_API_TOKEN', 'HELPER_TOKEN', 'HOOK_TOKEN']) expect(s.get(n)).toBeUndefined();
    const rotated = { ...production(), GUEST_API_TOKEN: 'n'.repeat(64), HELPER_TOKEN: 'm'.repeat(64) };
    const env = effectiveEnv(rotated, s);
    expect(env.GUEST_API_TOKEN).toBe('n'.repeat(64));
    expect(env.HELPER_TOKEN).toBe('m'.repeat(64));
    expect(env.HOOK_TOKEN).toBeUndefined(); // stage below all: no hook token, as in 0.15
  });

  it('ADMIN_GROUP sign-in still goes straight to Authentik (no local accounts)', async () => {
    const { s, db } = store();
    const env = production();
    importFromEnv(s, env);
    const config = loadConfig(effectiveEnv(env, s));
    const oidc = { buildAuthorizationUrl: () => new URL('https://auth.example.test/authorize'), authorizationCodeGrant: async () => ({ claims: {}, accessToken: 'x' }), fetchUserInfo: async () => ({}) };
    const auth = createAuth(config, oidc, Date.now, createAccounts({ db, store: s }));
    const app = Fastify();
    await auth.register(app);
    app.get('/x', { preHandler: auth.requireAdmin }, async () => 'x');
    expect((await app.inject({ method: 'GET', url: '/x' })).headers.location).toBe('/auth/login?next=%2Fx');
  });

  it('the guest keeps its own environment after the upgrade (its settings were never in the admin)', () => {
    const { s } = store();
    importFromEnv(s, production());
    expect(guestSettingsAnswer(s.snapshot())).toBeNull(); // → 404 → the guest uses its own env, as in 0.15
  });

  it('a fresh install before the guest step: not ready; after it: the admin’s values', () => {
    expect(guestSettingsAnswer({})).toEqual({ ready: false, env: {} });
    expect(guestSettingsAnswer({ GUEST_STEP_DONE: '1', JELLYFIN_URL: 'http://j:8096', JELLYFIN_API_KEY: 'k', PUBLIC_JELLYFIN_URL: 'https://w.example', TMDB_TOKEN: 't' })).toMatchObject({ ready: true });
  });

  it('after the import an env change is ignored, and the log names it', () => {
    const { s } = store();
    importFromEnv(s, production());
    expect(ignoredEnv({ ...production(), SONARR_URL: 'http://changed:8989' }, s)).toContain('SONARR_URL');
    expect(effectiveEnv({ ...production(), SONARR_URL: 'http://changed:8989' }, s).SONARR_URL).toBe(production().SONARR_URL);
  });
});
