import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createAccounts } from './accounts';
import { loadConfig, resolveFiles, type Config } from './config';
import { bootReadiness, bundledDefaults, effectiveEnv, ignoredEnv, importFromEnv, startLogLine } from './config-store';
import { openDb } from './db';
import { openStore, type Store } from './store';

/** Store key file: the host script mounts it here; STORE_KEY_FILE names another place. */
const DEFAULT_KEY_FILE = '/run/brigarr-key/store.key';

/**
 * Setup wizard: settings from the store (env imported once), or, with no store key set up at all, the environment
 * only (0.15 behavior). A key file that is configured but missing or wrong locks Brigarr: it never re-creates the store.
 */
export type Boot =
  | { config: Config; db: ReturnType<typeof openDb>; store: Store | null }
  | { locked: string; port: number }
  | { bootstrap: true; db: ReturnType<typeof openDb>; store: Store; env: NodeJS.ProcessEnv };

export function startup(): Boot {
  const env = process.env;
  const db = openDb(join(env.CONFIG_DIR ?? '/config', 'admin.db'));
  const keyFile = env.STORE_KEY_FILE ?? DEFAULT_KEY_FILE;
  if (!env.STORE_KEY_FILE && !existsSync(DEFAULT_KEY_FILE)) {
    console.log('settings: no store key, so the environment only (the setup wizard is off)');
    return { config: loadConfig(env), db, store: null };
  }
  const store = openStore(db, keyFile);
  if (store.locked) return { locked: store.reason, port: Number(env.PORT ?? 8790) };
  const imp = importFromEnv(store, resolveFiles(env));
  bundledDefaults(store, env);
  console.log(startLogLine(imp, ignoredEnv(env, store)));
  const merged = effectiveEnv(env, store);
  const ready = bootReadiness(merged, createAccounts({ db, store }).count() > 0);
  if (ready.mode === 'bootstrap') {
    console.log(`setup: not finished (missing ${ready.missing.join(', ')}), starting the setup server`);
    return { bootstrap: true, db, store, env: merged };
  }
  return { config: loadConfig(merged), db, store };
}
