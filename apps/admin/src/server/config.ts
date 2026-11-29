import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { hostAllowed } from '@brigarr/clients';
import { WRITE_STAGES, type WriteStage } from './stages';
import type { SabRoots } from './probe';
import { parseWebhookUrl } from './discord';
import { type Cidr, parseCidr } from './net-gate';

export interface Config {
  sonarr: { url: string; apiKey: string };
  radarr: { url: string; apiKey: string };
  jellyfin: { url: string; apiKey: string };
  /** Optional: classification works without TMDB. */
  tmdb: { token: string } | null;
  /** null = built-in owner accounts only (setup wizard). */
  oidc: { issuer: string; clientId: string; clientSecret: string; redirectUrl: string } | null;
  /** Setup wizard: the host's limit on the stage (writesStage is already capped by it). */
  stageCeiling: WriteStage;
  /** The admin's own address. */
  adminUrl: string;
  adminGroup: string;
  sessionKey: Buffer;
  configDir: string;
  port: number;
  refreshMinutes: number;
  https: { certFile: string; keyFile: string } | null;
  devFakeData: boolean;
  /** Hostnames (lower-case) Brigarr may write to; empty means all writes are refused. */
  writeHosts: ReadonlySet<string>;
  /** Phase 8b: which kinds of writes are open (on top of WRITE_HOSTS). */
  writesStage: WriteStage;
  /** The Jellyfin Brigarr manages (never the real one). */
  managedJellyfin: { url: string; apiKey: string } | null;
  /** SABnzbd (off when unset). */
  sabnzbd: { url: string; apiKey: string } | null;
  /** Phase 8b: Seerr, for its default folders (read, and written at stage setup). */
  seerr: { url: string; apiKey: string } | null;
  /** Phase 8c: Prowlarr, for the Indexers tab (read; written at stage setup). */
  prowlarr: { url: string; apiKey: string } | null;
  /** Shared secret the SABnzbd post-processing hook presents; null = hook off. */
  hookToken: string | null;
  /** SABnzbd complete roots and the held root on the same drive as each. */
  sabRoots: SabRoots;
  /** The helper with the two media-tree actions (off when unset). */
  helper: { url: string; token: string } | null;
  /** IANA time zone for the nightly problems check. */
  tz: string;
  /** The guest piece's internal API (phase 6b); null when off. */
  internalApi: { token: string; port: number; guestNet: Cidr } | null;
  discord: DiscordConfig | null;
  /** Phase 7b: optional, for GitHub's higher limit on release notes. */
  githubToken: string | null;
  /** Phase 7c: Checkmk's status page (token + the addresses allowed to ask). */
  status: { token: string; allowedFrom: Set<string> } | null;
  updater: { url: string; token: string; ca: string } | null;
  brigarrRepo: string | null;
  invites: { mode: 'off' | 'test' | 'on'; siteUrl: string | null };
  /** For re-deriving guests' roles from Jellyfin (same rules as the guest piece). */
  ownerJellyfinId: string | null;
  kidsLibraries: string[];
  /** Every secret value, for redaction checks. */
  secretValues: string[];
}

/** Phase 7b: alerts as the bot (buttons) or, without a bot token, the 6b webhook. */
export type DiscordConfig =
  | { mode: 'bot'; token: string; ownerId: string; channelId: string; adminUrl: string; testPrefix: boolean }
  | { mode: 'webhook'; webhookUrl: string; adminUrl: string; testPrefix: boolean };
const SNOWFLAKE = /^\d{17,20}$/;

const SECRET_NAMES = ['SONARR_API_KEY', 'RADARR_API_KEY', 'JELLYFIN_API_KEY', 'OIDC_CLIENT_SECRET', 'SESSION_KEY', 'TMDB_TOKEN', 'MANAGED_JELLYFIN_API_KEY', 'SABNZBD_API_KEY', 'HOOK_TOKEN', 'HELPER_TOKEN', 'GUEST_API_TOKEN', 'DISCORD_WEBHOOK_URL', 'UPDATER_TOKEN', 'DISCORD_BOT_TOKEN', 'GITHUB_TOKEN', 'STATUS_TOKEN', 'SEERR_API_KEY', 'PROWLARR_API_KEY'] as const;

const url = z.string().url();
const Env = z.object({
  SONARR_URL: url,
  SONARR_API_KEY: z.string().min(1),
  RADARR_URL: url,
  RADARR_API_KEY: z.string().min(1),
  JELLYFIN_URL: url,
  JELLYFIN_API_KEY: z.string().min(1),
  // Empty (e.g. an empty secret file) means TMDB off.
  TMDB_TOKEN: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(1).optional()),
  WRITE_HOSTS: z.string().optional(),
  MANAGED_JELLYFIN_URL: z.preprocess((v) => (v === '' ? undefined : v), url.optional()),
  MANAGED_JELLYFIN_API_KEY: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(1).optional()),
  SABNZBD_URL: z.preprocess((v) => (v === '' ? undefined : v), url.optional()),
  SEERR_URL: z.preprocess((v) => (v === '' ? undefined : v), url.optional()),
  SEERR_API_KEY: z.string().min(1).optional(),
  PROWLARR_URL: z.preprocess((v) => (v === '' ? undefined : v), url.optional()),
  // An empty key file means "not set" (8b lesson: an empty Seerr key crash-looped the admin).
  PROWLARR_API_KEY: z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), z.string().min(1).optional()),
  SABNZBD_API_KEY: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(1).optional()),
  HOOK_TOKEN: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(32).optional()),
  SAB_COMPLETE_ROOTS: z.string().optional(),
  HELPER_URL: z.preprocess((v) => (v === '' ? undefined : v), url.optional()),
  HELPER_TOKEN: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(32).optional()),
  TZ: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(1).optional()),
  GUEST_API_TOKEN: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(32).optional()),
  /** Phase 7a: brigarr-updater on the media host (all three or none). */
  UPDATER_URL: z.preprocess((v) => (v === '' ? undefined : v), z.string().optional()),
  UPDATER_TOKEN: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(32).optional()),
  UPDATER_CA_FILE: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(1).optional()),
  BRIGARR_REPO: z.preprocess((v) => (v === '' ? undefined : v), z.string().regex(/^[\w.-]+\/[\w.-]+$/).optional()),
  /** Phase 6d: invites make Jellyfin users — off, test (brigarr-test- names only) or on. */
  INVITE_ACCOUNTS: z.preprocess((v) => (v === '' ? undefined : v), z.enum(['off', 'test', 'on']).default('off')),
  GUEST_SITE_URL: z.preprocess((v) => (v === '' ? undefined : v), url.optional()),
  /** Phase 6b §6.8: the #media-stack webhook for the admin's own alerts (optional). */
  DISCORD_WEBHOOK_URL: z.preprocess((v) => (v === '' ? undefined : v), z.string().optional()),
  DISCORD_BOT_TOKEN: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(1).optional()),
  DISCORD_OWNER_ID: z.string().optional(),
  DISCORD_CHANNEL_ID: z.string().optional(),
  DISCORD_TEST_PREFIX: z.enum(['0', '1']).optional(),
  GITHUB_TOKEN: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(1).optional()),
  STATUS_TOKEN: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(16).optional()),
  STATUS_ALLOWED_FROM: z.preprocess((v) => (v === '' ? undefined : v), z.string().optional()),
  /** The guest-admin Docker network: the main site refuses it, the internal API takes only it. */
  GUEST_ADMIN_CIDR: z.preprocess((v) => (v === '' ? undefined : v), z.string().optional()),
  INTERNAL_PORT: z.coerce.number().int().min(1).max(65535).default(8793),
  OWNER_JELLYFIN_ID: z.preprocess((v) => (v === '' ? undefined : v), z.string().regex(/^[0-9a-f-]{32,36}$/i).optional()),
  KIDS_LIBRARIES: z.string().default('Kids Movies,Kids Shows'),
  SAB_HELD_ROOTS: z.string().optional(),
  ALLOW_REAL_JELLYFIN_WRITES: z.enum(['0', '1']).optional(),
  WRITES_STAGE: z.enum(['off', 'setup', 'moves', 'all']).default('off'),
  // Setup wizard: OIDC is optional (built-in owner accounts); all four or none.
  OIDC_ISSUER: z.preprocess((v) => (v === '' ? undefined : v), url.optional()),
  OIDC_CLIENT_ID: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(1).optional()),
  OIDC_CLIENT_SECRET: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(1).optional()),
  OIDC_REDIRECT_URL: z.preprocess((v) => (v === '' ? undefined : v), url.optional()),
  /** The admin's own address (links in Discord); defaults to the OIDC redirect's origin. */
  ADMIN_URL: z.preprocess((v) => (v === '' ? undefined : v), url.optional()),
  /** Setup wizard: the highest stage the host allows (the host script sets it; absent = no extra limit). */
  STAGE_CEILING: z.preprocess((v) => (v === '' ? undefined : v), z.enum(['off', 'setup', 'moves', 'all']).optional()),
  ADMIN_GROUP: z.string().min(1).default('brigarr-admins'),
  SESSION_KEY: z.string().refine((v) => Buffer.from(v, 'base64').length >= 32, 'must be at least 32 bytes (base64)'),
  CONFIG_DIR: z.string().min(1).default('/config'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8790),
  REFRESH_MINUTES: z.coerce.number().int().min(1).max(1440).default(15),
  HTTPS_CERT_FILE: z.string().min(1).optional(),
  HTTPS_KEY_FILE: z.string().min(1).optional(),
  DEV_FAKE_DATA: z.enum(['0', '1']).optional(),
  NODE_ENV: z.string().optional(),
});

/** Copies `<NAME>_FILE` contents into `<NAME>` for every secret given as a file. */
export function resolveFiles(env: NodeJS.ProcessEnv): Record<string, string | undefined> {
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

/** Comma list of absolute paths: trimmed, trailing slashes dropped, empties ignored. Null when any entry isn't absolute. */
function parseRoots(raw: string | undefined): string[] | null {
  const out: string[] = [];
  for (const part of (raw ?? '').split(',').map((p) => p.trim()).filter(Boolean)) {
    if (!part.startsWith('/')) return null;
    out.push(part.replace(/\/+$/, '') || '/');
  }
  return out;
}

/** Every setting name Brigarr reads (the store keeps values under these names). */
export const SETTING_NAMES: readonly string[] = Object.keys(Env.shape);

/** Loads settings from the environment. Errors name the settings, never their values. */
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const parsed = Env.safeParse(resolveFiles(env));
  if (!parsed.success) {
    const names = [...new Set(parsed.error.issues.map((i) => String(i.path[0])))];
    throw new Error(`Config error: missing or invalid ${names.join(', ')}`);
  }
  const e = parsed.data;
  if (Boolean(e.HTTPS_CERT_FILE) !== Boolean(e.HTTPS_KEY_FILE)) {
    throw new Error('Config error: set both HTTPS_CERT_FILE and HTTPS_KEY_FILE, or neither');
  }
  const devFakeData = e.DEV_FAKE_DATA === '1';
  if (devFakeData && e.NODE_ENV !== 'development') {
    throw new Error('Config error: DEV_FAKE_DATA is only allowed when NODE_ENV=development');
  }
  if (Boolean(e.MANAGED_JELLYFIN_URL) !== Boolean(e.MANAGED_JELLYFIN_API_KEY)) {
    throw new Error('Config error: set both MANAGED_JELLYFIN_URL and MANAGED_JELLYFIN_API_KEY, or neither');
  }
  const writeHosts = new Set(
    (e.WRITE_HOSTS ?? '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean),
  );
  const managedJellyfin = e.MANAGED_JELLYFIN_URL && e.MANAGED_JELLYFIN_API_KEY
    ? { url: e.MANAGED_JELLYFIN_URL, apiKey: e.MANAGED_JELLYFIN_API_KEY }
    : null;
  if (managedJellyfin) {
    const managedHost = new URL(managedJellyfin.url).hostname.toLowerCase();
    if (managedHost === new URL(e.JELLYFIN_URL).hostname.toLowerCase() && hostAllowed(writeHosts, managedJellyfin.url) && e.ALLOW_REAL_JELLYFIN_WRITES !== '1') {
      throw new Error('Config error: MANAGED_JELLYFIN_URL is the read-only Jellyfin; set it on purpose in phase 8 with ALLOW_REAL_JELLYFIN_WRITES=1');
    }
  }
  if (Boolean(e.SEERR_URL) !== Boolean(e.SEERR_API_KEY)) {
    throw new Error('Config error: set both SEERR_URL and SEERR_API_KEY_FILE, or neither');
  }
  if (Boolean(e.PROWLARR_URL) !== Boolean(e.PROWLARR_API_KEY)) {
    throw new Error('Config error: set both PROWLARR_URL and PROWLARR_API_KEY_FILE, or neither');
  }
  if (Boolean(e.SABNZBD_URL) !== Boolean(e.SABNZBD_API_KEY)) {
    throw new Error('Config error: set both SABNZBD_URL and SABNZBD_API_KEY, or neither');
  }
  const complete = parseRoots(e.SAB_COMPLETE_ROOTS);
  if (!complete) throw new Error('Config error: SAB_COMPLETE_ROOTS must be absolute paths');
  const heldList = parseRoots(e.SAB_HELD_ROOTS);
  if (!heldList) throw new Error('Config error: SAB_HELD_ROOTS must be absolute paths');
  if (complete.length !== heldList.length) {
    throw new Error('Config error: SAB_COMPLETE_ROOTS and SAB_HELD_ROOTS must have the same number of entries');
  }
  const sabRoots: SabRoots = { complete, held: Object.fromEntries(complete.map((c, i) => [c, heldList[i]!])) };
  const sabnzbd = e.SABNZBD_URL && e.SABNZBD_API_KEY ? { url: e.SABNZBD_URL, apiKey: e.SABNZBD_API_KEY } : null;
  const hookToken = e.HOOK_TOKEN ?? null;
  if (Boolean(e.HELPER_URL) !== Boolean(e.HELPER_TOKEN)) {
    throw new Error('Config error: set both HELPER_URL and HELPER_TOKEN, or neither');
  }
  const helper = e.HELPER_URL && e.HELPER_TOKEN ? { url: e.HELPER_URL, token: e.HELPER_TOKEN } : null;
  let updater: { url: string; token: string; ca: string } | null = null;
  if (e.UPDATER_URL || e.UPDATER_TOKEN || e.UPDATER_CA_FILE) {
    if (!e.UPDATER_URL || !e.UPDATER_TOKEN || !e.UPDATER_CA_FILE) throw new Error('Config error: set UPDATER_URL, UPDATER_TOKEN_FILE and UPDATER_CA_FILE together, or none');
    if (!/^https:\/\/[^/]+$/.test(e.UPDATER_URL.replace(/\/+$/, ''))) throw new Error('Config error: UPDATER_URL must be https://host:port');
    let ca: string;
    try {
      ca = readFileSync(e.UPDATER_CA_FILE, 'utf8');
    } catch {
      throw new Error('Config error: cannot read UPDATER_CA_FILE');
    }
    updater = { url: e.UPDATER_URL.replace(/\/+$/, ''), token: e.UPDATER_TOKEN, ca };
  }
  if (e.INVITE_ACCOUNTS !== 'off' && !e.GUEST_SITE_URL) throw new Error('Config error: GUEST_SITE_URL (the address guests use) is needed when INVITE_ACCOUNTS is on or test');
  let status: { token: string; allowedFrom: Set<string> } | null = null;
  if (e.STATUS_TOKEN || e.STATUS_ALLOWED_FROM) {
    if (!e.STATUS_TOKEN || !e.STATUS_ALLOWED_FROM) throw new Error('Config error: set STATUS_TOKEN_FILE and STATUS_ALLOWED_FROM together, or neither');
    const list = e.STATUS_ALLOWED_FROM.split(',').map((x) => x.trim()).filter(Boolean);
    if (!list.length || !list.every((a) => /^\d{1,3}(\.\d{1,3}){3}$/.test(a))) throw new Error('Config error: STATUS_ALLOWED_FROM must list IPv4 addresses');
    status = { token: e.STATUS_TOKEN, allowedFrom: new Set(list) };
  }
  const oidcSet = [e.OIDC_ISSUER, e.OIDC_CLIENT_ID, e.OIDC_CLIENT_SECRET, e.OIDC_REDIRECT_URL].filter(Boolean).length;
  if (oidcSet !== 0 && oidcSet !== 4) throw new Error('Config error: set OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET and OIDC_REDIRECT_URL together, or none');
  const oidc = oidcSet === 4 ? { issuer: e.OIDC_ISSUER!, clientId: e.OIDC_CLIENT_ID!, clientSecret: e.OIDC_CLIENT_SECRET!, redirectUrl: e.OIDC_REDIRECT_URL! } : null;
  const adminUrl = (e.ADMIN_URL ?? (oidc ? new URL(oidc.redirectUrl).origin : `https://localhost:${e.PORT}`)).replace(/\/+$/, '');
  const stageCeiling = e.STAGE_CEILING ?? 'all';
  const writesStage = WRITE_STAGES[Math.min(WRITE_STAGES.indexOf(e.WRITES_STAGE), WRITE_STAGES.indexOf(stageCeiling))]!;
  let discord: DiscordConfig | null = null;
  const testPrefix = e.DISCORD_TEST_PREFIX === '1';
  if (e.DISCORD_BOT_TOKEN) {
    for (const k of ['DISCORD_OWNER_ID', 'DISCORD_CHANNEL_ID'] as const) {
      if (!SNOWFLAKE.test(e[k] ?? '')) throw new Error(`Config error: ${k} must be a Discord id (17–20 digits) when DISCORD_BOT_TOKEN_FILE is set`);
    }
    discord = { mode: 'bot', token: e.DISCORD_BOT_TOKEN, ownerId: e.DISCORD_OWNER_ID!, channelId: e.DISCORD_CHANNEL_ID!, adminUrl, testPrefix };
  } else if (e.DISCORD_WEBHOOK_URL) {
    try {
      discord = { mode: 'webhook', webhookUrl: parseWebhookUrl(e.DISCORD_WEBHOOK_URL), adminUrl, testPrefix };
    } catch {
      throw new Error('Config error: DISCORD_WEBHOOK_URL must be a https://discord.com/api/webhooks/… URL');
    }
  }
  let guestNet: Cidr | null = null;
  if (e.GUEST_API_TOKEN) {
    try {
      guestNet = parseCidr(e.GUEST_ADMIN_CIDR ?? '');
    } catch {
      throw new Error('Config error: GUEST_ADMIN_CIDR (the guest-admin network, e.g. 172.30.93.0/24) is needed with GUEST_API_TOKEN');
    }
  }
  return {
    sonarr: { url: e.SONARR_URL, apiKey: e.SONARR_API_KEY },
    radarr: { url: e.RADARR_URL, apiKey: e.RADARR_API_KEY },
    jellyfin: { url: e.JELLYFIN_URL, apiKey: e.JELLYFIN_API_KEY },
    tmdb: e.TMDB_TOKEN ? { token: e.TMDB_TOKEN } : null,
    oidc,
    stageCeiling,
    adminUrl,
    adminGroup: e.ADMIN_GROUP,
    sessionKey: Buffer.from(e.SESSION_KEY, 'base64'),
    configDir: e.CONFIG_DIR,
    port: e.PORT,
    refreshMinutes: e.REFRESH_MINUTES,
    https: e.HTTPS_CERT_FILE && e.HTTPS_KEY_FILE ? { certFile: e.HTTPS_CERT_FILE, keyFile: e.HTTPS_KEY_FILE } : null,
    devFakeData,
    writeHosts,
    writesStage,
    seerr: e.SEERR_URL && e.SEERR_API_KEY ? { url: e.SEERR_URL, apiKey: e.SEERR_API_KEY } : null,
    prowlarr: e.PROWLARR_URL && e.PROWLARR_API_KEY ? { url: e.PROWLARR_URL, apiKey: e.PROWLARR_API_KEY } : null,
    managedJellyfin,
    sabnzbd,
    hookToken,
    sabRoots,
    helper,
    tz: e.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    internalApi: e.GUEST_API_TOKEN && guestNet ? { token: e.GUEST_API_TOKEN, port: e.INTERNAL_PORT, guestNet } : null,
    discord,
    githubToken: e.GITHUB_TOKEN ?? null,
    status,
    updater,
    brigarrRepo: e.BRIGARR_REPO ?? null,
    invites: { mode: e.INVITE_ACCOUNTS, siteUrl: e.GUEST_SITE_URL ? e.GUEST_SITE_URL.replace(/\/+$/, '') : null },
    ownerJellyfinId: e.OWNER_JELLYFIN_ID ?? null,
    kidsLibraries: e.KIDS_LIBRARIES.split(',').map((x) => x.trim()).filter(Boolean),
    secretValues: [e.SONARR_API_KEY, e.RADARR_API_KEY, e.JELLYFIN_API_KEY, ...(e.OIDC_CLIENT_SECRET ? [e.OIDC_CLIENT_SECRET] : []), e.SESSION_KEY, ...(e.TMDB_TOKEN ? [e.TMDB_TOKEN] : []), ...(managedJellyfin ? [managedJellyfin.apiKey] : []), ...(sabnzbd ? [sabnzbd.apiKey] : []), ...(hookToken ? [hookToken] : []), ...(helper ? [helper.token] : []), ...(e.GUEST_API_TOKEN ? [e.GUEST_API_TOKEN] : []), ...(e.DISCORD_WEBHOOK_URL ? [e.DISCORD_WEBHOOK_URL] : []), ...(e.UPDATER_TOKEN ? [e.UPDATER_TOKEN] : []), ...(e.DISCORD_BOT_TOKEN ? [e.DISCORD_BOT_TOKEN] : []), ...(e.GITHUB_TOKEN ? [e.GITHUB_TOKEN] : []), ...(e.STATUS_TOKEN ? [e.STATUS_TOKEN] : []), ...(e.SEERR_API_KEY ? [e.SEERR_API_KEY] : []), ...(e.PROWLARR_API_KEY ? [e.PROWLARR_API_KEY] : [])],
  };
}
