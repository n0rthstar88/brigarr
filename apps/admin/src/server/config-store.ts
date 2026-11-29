import { SETTING_NAMES } from './config';
import type { Store } from './store';

/**
 * Setup wizard: the environment now only bootstraps Brigarr (ports, folders, the key file, the host's stage limit);
 * every other setting comes from the store. James's 0.15.x environment is copied into the store once.
 */

/** Names that always come from the environment (the host decides them), never from the store. */
export const BOOTSTRAP_NAMES: ReadonlySet<string> = new Set([
  'CONFIG_DIR', 'PORT', 'INTERNAL_PORT', 'HTTPS_CERT_FILE', 'HTTPS_KEY_FILE', 'STORE_KEY_FILE', 'STAGE_CEILING',
  'SAB_COMPLETE_ROOTS', 'SAB_HELD_ROOTS', 'HELPER_URL', 'NODE_ENV', 'DEV_FAKE_DATA', 'TZ', 'APP_VERSION', 'WEB_DIR',
  /** bundled | existing, written by the host script. */
  'BRIGARR_INSTALL',
  /** Review I6: shared with the guest, the helper and the SAB hook, which read them from their files; a stored copy would
   *  break a rotation. HOOK_TOKEN also exists only at stage all (the host's overlay decides it). */
  'GUEST_API_TOKEN', 'HELPER_TOKEN', 'HOOK_TOKEN',
]);

/** App addresses Brigarr may write to, in a fixed order, for a WRITE_HOSTS nobody set. */
const WRITE_URLS = ['SONARR_URL', 'RADARR_URL', 'MANAGED_JELLYFIN_URL', 'SABNZBD_URL', 'SEERR_URL', 'PROWLARR_URL', 'HELPER_URL'];

const IMPORTER = { sub: 'brigarr', name: 'Brigarr (imported from environment)' };

/** The environment `loadConfig` reads: the bootstrap environment with every stored setting on top. */
export function effectiveEnv(bootstrap: NodeJS.ProcessEnv, store: Store): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...bootstrap };
  for (const [name, value] of Object.entries(store.snapshot())) {
    if (!BOOTSTRAP_NAMES.has(name)) env[name] = value;
  }
  if (!env.WRITE_HOSTS) {
    const hosts = WRITE_URLS.flatMap((n) => {
      const v = env[n];
      if (!v) return [];
      try { return [new URL(v).host.toLowerCase()]; } catch { return []; }
    });
    if (hosts.length) env.WRITE_HOSTS = hosts.join(',');
  }
  return env;
}

/** Copies the environment's settings into an empty store (secrets already read from their _FILE). */
export function importFromEnv(store: Store, resolved: Record<string, string | undefined>): { imported: string[] } {
  if (store.names().length > 0) return { imported: [] };
  const imported: string[] = [];
  for (const name of SETTING_NAMES) {
    const v = resolved[name];
    if (BOOTSTRAP_NAMES.has(name) || v === undefined || v === '') continue;
    store.set(name, v, IMPORTER);
    imported.push(name);
  }
  // An install that already had its apps set up (0.15) is set up: the wizard stays closed for it. A fresh install's own
  // generated tokens (from the host script) are imported too, but don't count.
  if (imported.includes('SONARR_URL')) store.set('WIZARD_DONE', '1', IMPORTER);
  return { imported };
}

/** Environment settings the store overrides (named in the start-up log so a stale .env doesn't surprise anyone). */
export function ignoredEnv(env: NodeJS.ProcessEnv, store: Store): string[] {
  const stored = new Set(store.names());
  return SETTING_NAMES.filter((n) => !BOOTSTRAP_NAMES.has(n) && stored.has(n) && env[n] !== undefined && env[n] !== '');
}

export function startLogLine(imp: { imported: string[] }, ignored: string[]): string {
  const parts: string[] = [];
  if (imp.imported.length) parts.push(`imported ${imp.imported.join(', ')} from the environment`);
  if (ignored.length) parts.push(`ignoring ${ignored.join(', ')} from the environment (the stored value wins)`);
  return `settings: ${parts.length ? parts.join('; ') : 'all from the store'}`;
}

const APP_NAMES = ['SONARR_URL', 'SONARR_API_KEY', 'RADARR_URL', 'RADARR_API_KEY', 'JELLYFIN_URL', 'JELLYFIN_API_KEY'];

/** Full app when the three apps are set and someone can sign in; otherwise the wizard's bootstrap server. */
export function bootReadiness(env: NodeJS.ProcessEnv, hasOwner: boolean): { mode: 'bootstrap' | 'full'; missing: string[] } {
  const missing = APP_NAMES.filter((n) => !env[n]);
  const oidc = ['OIDC_ISSUER', 'OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET', 'OIDC_REDIRECT_URL'].every((n) => !!env[n]);
  if (!hasOwner && !oidc) missing.push('an owner account or OIDC sign-in');
  return { mode: missing.length ? 'bootstrap' : 'full', missing };
}

/** A bundled install (Brigarr installed the apps too) starts at stage all: nothing of anyone's to protect yet. */
export function bundledDefaults(store: Store, env: NodeJS.ProcessEnv): void {
  if (env.BRIGARR_INSTALL === 'bundled' && store.get('WRITES_STAGE') === undefined) {
    store.set('WRITES_STAGE', 'all', { sub: 'brigarr', name: 'Brigarr (fresh bundled install)' });
  }
}
