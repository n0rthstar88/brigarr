import { readFileSync } from 'node:fs';
import { z } from 'zod';

export interface GuestConfig {
  jellyfin: { url: string; apiKey: string };
  /** The address guests use for Jellyfin ("Watch in Jellyfin" links). */
  publicJellyfinUrl: string;
  tmdbToken: string;
  sessionKey: Buffer;
  ownerJellyfinId: string | null;
  kidsLibraries: string[];
  configDir: string;
  imageCacheDir: string;
  imageCacheBytes: number;
  port: number;
  /** Addresses of the reverse proxy (NPM) whose X-Forwarded-For is believed; empty = direct connections only. */
  trustProxy: string[];
  /** Phase 7c: cloudflared's address(es), the hop before NPM; only then are Cloudflare's visitor IP and country believed. */
  cfTunnelFrom: string[];
  /** The admin piece's internal API (6b requests); null = requests off. */
  adminApi: { url: string; token: string } | null;
  /** Gmail SMTP for ready/declined emails; null = email off. `allow` limits recipients in test. */
  smtp: { host: string; port: number; user: string; password: string; from: string; allow: string[] | null } | null;
  /** The guest site's own address, for links in emails. */
  siteUrl: string;
  https: { certFile: string; keyFile: string } | null;
  version: string;
  repo: string | null;
  secretValues: string[];
}

const SECRET_NAMES = ['JELLYFIN_API_KEY', 'TMDB_TOKEN', 'GUEST_SESSION_KEY', 'GUEST_API_TOKEN', 'SMTP_PASSWORD'] as const;
const url = z.string().url();
const Env = z.object({
  JELLYFIN_URL: url,
  JELLYFIN_API_KEY: z.string().min(1),
  PUBLIC_JELLYFIN_URL: url,
  TMDB_TOKEN: z.string().min(1),
  GUEST_SESSION_KEY: z.string().refine((v) => Buffer.from(v, 'base64').length >= 32, 'must be at least 32 bytes (base64)'),
  OWNER_JELLYFIN_ID: z.preprocess((v) => (v === '' ? undefined : v), z.string().regex(/^[0-9a-f-]{32,36}$/i).optional()),
  KIDS_LIBRARIES: z.string().default('Kids Movies,Kids Shows'),
  CONFIG_DIR: z.string().min(1).default('/config'),
  IMAGE_CACHE_DIR: z.string().min(1).optional(),
  IMAGE_CACHE_BYTES: z.coerce.number().int().min(10_000_000).default(2_000_000_000),
  PORT: z.coerce.number().int().min(1).max(65535).default(8792),
  HTTPS_CERT_FILE: z.string().min(1).optional(),
  HTTPS_KEY_FILE: z.string().min(1).optional(),
  APP_VERSION: z.string().default('dev'),
  /** GitHub owner/name for the footer's source links (as the admin's BRIGARR_REPO). */
  BRIGARR_REPO: z.preprocess((v) => (v === '' ? undefined : v), z.string().regex(/^[\w.-]+\/[\w.-]+$/).optional()),
  TRUST_PROXY: z.string().default(''),
  CF_TUNNEL_FROM: z.string().default(''),
  SMTP_HOST: z.string().min(1).default('smtp.gmail.com'),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(465),
  SMTP_USER: z.preprocess((v) => (v === '' ? undefined : v), z.string().email().optional()),
  SMTP_PASSWORD: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(8).optional()),
  MAIL_FROM: z.preprocess((v) => (v === '' ? undefined : v), z.string().email().optional()),
  TEST_EMAIL_ALLOW: z.string().default(''),
  EMAIL_ALLOW_ALL: z.enum(['0', '1']).optional(),
  GUEST_SITE_URL: z.string().url().default('https://localhost:8792'),
  ADMIN_API_URL: z.preprocess((v) => (v === '' ? undefined : v), url.optional()),
  GUEST_API_TOKEN: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(32).optional()),
});

function resolveFiles(env: NodeJS.ProcessEnv): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = { ...env };
  for (const name of SECRET_NAMES) {
    const file = env[`${name}_FILE`];
    if (!out[name] && file) {
      try {
        out[name] = readFileSync(file, 'utf8').trim();
      } catch {
        throw new Error(`Config error: cannot read ${name}_FILE`);
      }
    }
  }
  return out;
}

/** Guest settings. It has no Sonarr/Radarr settings and no write allow-list at all. Errors name settings, never values. */
export function loadGuestConfig(env: NodeJS.ProcessEnv): GuestConfig {
  const parsed = Env.safeParse(resolveFiles(env));
  if (!parsed.success) {
    const names = [...new Set(parsed.error.issues.map((i) => String(i.path[0])))];
    throw new Error(`Config error: missing or invalid ${names.join(', ')}`);
  }
  const e = parsed.data;
  const trustProxy = e.TRUST_PROXY.split(',').map((s) => s.trim()).filter(Boolean);
  // Only named addresses: trusting everyone would let any client pick its own IP and dodge the sign-in limits.
  if (trustProxy.some((p) => !/^\d{1,3}(\.\d{1,3}){3}(\/(\d|[12]\d|3[0-2]))?$/.test(p) || /\/(\d|1[0-5])$/.test(p) || p.startsWith('0.'))) {
    throw new Error('Config error: TRUST_PROXY must list the proxy addresses (IPv4, /16 or narrower)');
  }
  const cfTunnelFrom = e.CF_TUNNEL_FROM.split(',').map((s) => s.trim()).filter(Boolean);
  if (cfTunnelFrom.some((p) => !/^\d{1,3}(\.\d{1,3}){3}(\/(\d|[12]\d|3[0-2]))?$/.test(p) || /\/(\d|1[0-5])$/.test(p) || p.startsWith('0.'))) {
    throw new Error('Config error: CF_TUNNEL_FROM must list cloudflared\'s addresses (IPv4, /16 or narrower)');
  }
  if (Boolean(e.SMTP_USER) !== Boolean(e.SMTP_PASSWORD)) throw new Error('Config error: set both SMTP_USER and SMTP_PASSWORD, or neither');
  // The test allow-list fails closed: email to anyone needs EMAIL_ALLOW_ALL=1 on purpose (production).
  if (e.SMTP_USER && !e.TEST_EMAIL_ALLOW.trim() && e.EMAIL_ALLOW_ALL !== '1') throw new Error('Config error: set TEST_EMAIL_ALLOW (or EMAIL_ALLOW_ALL=1 in production)');
  if (Boolean(e.ADMIN_API_URL) !== Boolean(e.GUEST_API_TOKEN)) throw new Error('Config error: set both ADMIN_API_URL and GUEST_API_TOKEN, or neither');
  if (Boolean(e.HTTPS_CERT_FILE) !== Boolean(e.HTTPS_KEY_FILE)) throw new Error('Config error: set both HTTPS_CERT_FILE and HTTPS_KEY_FILE, or neither');
  return {
    jellyfin: { url: e.JELLYFIN_URL, apiKey: e.JELLYFIN_API_KEY },
    publicJellyfinUrl: e.PUBLIC_JELLYFIN_URL.replace(/\/+$/, ''),
    tmdbToken: e.TMDB_TOKEN,
    sessionKey: Buffer.from(e.GUEST_SESSION_KEY, 'base64'),
    ownerJellyfinId: e.OWNER_JELLYFIN_ID ?? null,
    kidsLibraries: e.KIDS_LIBRARIES.split(',').map((s) => s.trim()).filter(Boolean),
    configDir: e.CONFIG_DIR,
    imageCacheDir: e.IMAGE_CACHE_DIR ?? `${e.CONFIG_DIR}/images`,
    imageCacheBytes: e.IMAGE_CACHE_BYTES,
    port: e.PORT,
    trustProxy,
    cfTunnelFrom,
    smtp: e.SMTP_USER && e.SMTP_PASSWORD ? {
      host: e.SMTP_HOST, port: e.SMTP_PORT, user: e.SMTP_USER, password: e.SMTP_PASSWORD.replace(/\s+/g, ''), from: e.MAIL_FROM ?? e.SMTP_USER,
      allow: e.TEST_EMAIL_ALLOW.trim() ? e.TEST_EMAIL_ALLOW.split(',').map((x) => x.trim()).filter(Boolean) : null,
    } : null,
    siteUrl: e.GUEST_SITE_URL,
    adminApi: e.ADMIN_API_URL && e.GUEST_API_TOKEN ? { url: e.ADMIN_API_URL, token: e.GUEST_API_TOKEN } : null,
    https: e.HTTPS_CERT_FILE && e.HTTPS_KEY_FILE ? { certFile: e.HTTPS_CERT_FILE, keyFile: e.HTTPS_KEY_FILE } : null,
    version: e.APP_VERSION,
    repo: e.BRIGARR_REPO ?? null,
    secretValues: [e.JELLYFIN_API_KEY, e.TMDB_TOKEN, e.GUEST_SESSION_KEY, ...(e.GUEST_API_TOKEN ? [e.GUEST_API_TOKEN] : []), ...(e.SMTP_PASSWORD ? [e.SMTP_PASSWORD, e.SMTP_PASSWORD.replace(/\s+/g, '')] : [])],
  };
}
