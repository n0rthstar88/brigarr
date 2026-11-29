import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

/**
 * Setup wizard: the guest site takes its settings from the admin (the store), over the private guest↔admin network.
 * Its own environment keeps only the bootstrap: the admin's address + token, its port, folders, TLS files, session key.
 */

const BOOTSTRAP = new Set(['PORT', 'CONFIG_DIR', 'IMAGE_CACHE_DIR', 'IMAGE_CACHE_BYTES', 'HTTPS_CERT_FILE', 'HTTPS_KEY_FILE', 'APP_VERSION', 'ADMIN_API_URL', 'GUEST_API_TOKEN', 'GUEST_API_TOKEN_FILE', 'GUEST_SESSION_KEY', 'GUEST_SESSION_KEY_FILE']);

export function guestBootstrap(env: NodeJS.ProcessEnv): { url: string; token: string } | null {
  let token = env.GUEST_API_TOKEN;
  if (!token && env.GUEST_API_TOKEN_FILE) { try { token = readFileSync(env.GUEST_API_TOKEN_FILE, 'utf8').trim(); } catch { token = undefined; } }
  return env.ADMIN_API_URL && token ? { url: env.ADMIN_API_URL, token } : null;
}

/** The admin's values on top of the guest's environment (bootstrap names always stay the guest's own). */
export function mergeGuestEnv(env: NodeJS.ProcessEnv, remote: Record<string, string>): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env };
  for (const [k, v] of Object.entries(remote)) if (!BOOTSTRAP.has(k)) out[k] = v;
  return out;
}

/** To notice a change without keeping the values around in a second place. */
export function settingsFingerprint(remote: Record<string, string>): string {
  return createHash('sha256').update(JSON.stringify(Object.entries(remote).sort())).digest('hex');
}

/**
 * What the guest starts with. 404 from the admin = an env-only admin (0.15 behaviour): our own environment. The admin
 * saying "not ready" → 'not-ready' (the "being set up" page). Review I4: the admin not answering (still starting, being
 * recreated) → a few tries with a growing wait, then our own environment when it is complete (0.15 behaviour), watching
 * for the admin to answer; 'not-ready' only when it isn't. `watch` says why to restart, or null when unchanged.
 */
export async function loadGuestSettings(env: NodeJS.ProcessEnv, admin: { guestSettings(): Promise<{ ready: boolean; env: Record<string, string> }> } | null,
  opts: { tries?: number; sleep?: (ms: number) => Promise<void>; usable?: (env: NodeJS.ProcessEnv) => boolean } = {}):
  Promise<{ env: NodeJS.ProcessEnv; watch: (() => Promise<string | null>) | null } | 'not-ready'> {
  if (!admin) return { env, watch: null };
  const tries = opts.tries ?? 5;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let i = 0; i < tries; i++) {
    if (i > 0) await sleep(2000 * 2 ** (i - 1));
    try {
      const r = await admin.guestSettings();
      if (!r.ready) return 'not-ready';
      const fp = settingsFingerprint(r.env);
      return {
        env: mergeGuestEnv(env, r.env),
        watch: async () => { const n = await admin.guestSettings(); return !n.ready ? 'not ready' : settingsFingerprint(n.env) === fp ? null : 'changed'; },
      };
    } catch (e) {
      if ((e as { status?: number }).status === 404) return { env, watch: null };
    }
  }
  if (!(opts.usable ?? (() => false))(env)) return 'not-ready';
  // Running on our own settings while the admin is away; once it answers, restart to take its settings.
  return { env, watch: async () => { try { const n = await admin.guestSettings(); return n.ready ? 'admin answers' : null; } catch { return null; } } };
}
