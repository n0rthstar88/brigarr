import { existsSync, readFileSync } from 'node:fs';
import { parseWebhookUrl } from './discord';
import { checkPaths, type PathResult, type PathViewer } from './path-check';
import { join } from 'node:path';
import { Layout } from '@brigarr/contracts';
import { ArrWriter, JellyfinClient, JellyfinSetup, ProwlarrClient, SabClient, SeerrWriter } from '@brigarr/clients';
import { z } from 'zod';
import type { Accounts } from './accounts';
import type { AppInput, AppName, AppTest, WizardAppsPort } from './bootstrap-server';
import type { Database } from './db';
import { saveLayout } from './folders-plan';
import type { Store } from './store';

/**
 * Setup wizard: the ten steps, their state, the app tests, and what each step saves. Settings go to the store; the only
 * app changes made here are a bundled install's wiring (nothing to protect yet) and Brigarr's own Jellyfin key. Library
 * changes (folders, quality, tags) run through the existing previews in the Review step.
 */

export const STEP_IDS = ['owner', 'apps', 'provider', 'indexers', 'drives', 'quality', 'people', 'guest', 'extras', 'review'] as const;
export type StepId = (typeof STEP_IDS)[number];
export type StepState = 'todo' | 'done' | 'skipped';
const REQUIRED: ReadonlySet<StepId> = new Set(['owner', 'apps', 'drives']);

const LABEL: Record<AppName, string> = { sonarr: 'Sonarr', radarr: 'Radarr', prowlarr: 'Prowlarr', sabnzbd: 'SABnzbd', jellyfin: 'Jellyfin', seerr: 'Seerr' };
const KEY_WHERE: Record<AppName, string> = {
  sonarr: 'Sonarr → Settings → General', radarr: 'Radarr → Settings → General', prowlarr: 'Prowlarr → Settings → General',
  sabnzbd: 'SABnzbd → Config → General', jellyfin: 'Jellyfin → Dashboard → API Keys', seerr: 'Seerr → Settings → General',
};
const PREFIX: Record<AppName, string> = { sonarr: 'SONARR', radarr: 'RADARR', prowlarr: 'PROWLARR', sabnzbd: 'SABNZBD', jellyfin: 'JELLYFIN', seerr: 'SEERR' };
const WIZARD = { sub: 'brigarr', name: 'Setup wizard' };

/** The few app calls the wizard makes (real ones below; tests pass fakes). */
export interface WizardClients {
  /** Version of a keyed app (also proves the key works). */
  version(app: Exclude<AppName, 'jellyfin'> | 'jellyfin', url: string, apiKey: string): Promise<string | null>;
  jellyfin(url: string): Pick<JellyfinSetup, 'startupDone' | 'runStartup' | 'signIn' | 'createApiKey' | 'pathExists'>;
  sab(url: string, apiKey: string): Pick<SabClient, 'categories' | 'saveCategory' | 'setSwitches' | 'servers'>;
  arr(app: 'sonarr' | 'radarr', url: string, apiKey: string): Pick<ArrWriter, 'downloadClients' | 'addSabClient' | 'setCompletedDownloadHandling' | 'folderExists' | 'jellyfinConnects' | 'addJellyfinConnect'>;
  prowlarr(url: string, apiKey: string): Pick<ProwlarrClient, 'applications' | 'addApplication' | 'indexers'>;
}

/** Writes go only to the apps the person just gave (their hosts). */
export function realClients(): WizardClients {
  const hosts = (url: string) => new Set([new URL(url).host.toLowerCase()]);
  return {
    async version(app, url, apiKey) {
      if (app === 'sonarr' || app === 'radarr') return new ArrWriter(app, { baseUrl: url, apiKey, allowedHosts: new Set() }).ping();
      if (app === 'prowlarr') return new ProwlarrClient({ baseUrl: url, apiKey, allowedHosts: new Set() }).version();
      if (app === 'sabnzbd') return new SabClient({ url, apiKey, allowedHosts: new Set() }).version();
      if (app === 'seerr') return new SeerrWriter({ baseUrl: url, apiKey, allowedHosts: new Set() }).version();
      return new JellyfinClient({ baseUrl: url, apiKey }).ping();
    },
    jellyfin: (url) => new JellyfinSetup({ baseUrl: url, allowedHosts: hosts(url) }),
    sab: (url, apiKey) => new SabClient({ url, apiKey, allowedHosts: hosts(url) }),
    arr: (app, url, apiKey) => new ArrWriter(app, { baseUrl: url, apiKey, allowedHosts: hosts(url) }),
    prowlarr: (url, apiKey) => new ProwlarrClient({ baseUrl: url, apiKey, allowedHosts: hosts(url) }),
  };
}

/** A plain reason for a failed test, never the key or the app's own text. */
function reasonFor(app: AppName, url: string, e: unknown): AppTest {
  const msg = e instanceof Error ? e.message : '';
  if (/\b40[13]\b/.test(msg)) return { ok: false, message: `${LABEL[app]} refused the key (check it in ${KEY_WHERE[app]}).` };
  if (/unreachable/.test(msg)) return { ok: false, message: `Can’t reach ${LABEL[app]} at ${url}. Is it running, and is the address right?` };
  return { ok: false, message: `${LABEL[app]} answered, but not the way Brigarr expected. Check the address.` };
}

const StepValues = {
  drives: Layout,
  quality: z.object({}).strict(),
  people: z.object({ ownerJellyfinId: z.string().regex(/^[0-9a-f-]{32,36}$/i) }),
  guest: z.object({
    guestSiteUrl: z.string().url().max(300), publicJellyfinUrl: z.string().url().max(300), invites: z.enum(['off', 'on']),
    tmdbToken: z.string().min(20).max(400).optional(),
    smtp: z.object({ user: z.string().email(), password: z.string().min(1).max(200), from: z.string().max(200).optional() }).optional(),
  }).strict(),
  extras: z.object({
    discordWebhookUrl: z.string().max(300).optional(), discordBotToken: z.string().max(200).optional(),
    discordOwnerId: z.string().regex(/^\d{17,20}$/).optional(), discordChannelId: z.string().regex(/^\d{17,20}$/).optional(),
    statusToken: z.string().min(16).max(200).optional(), statusAllowedFrom: z.string().max(200).optional(),
  }).strict(),
};

/** Audit F4: a bundled install knows where its guest site and Jellyfin answer (this server, the published ports). */
export function guestDefaults(mode: 'bundled' | 'existing', adminUrl: string): { guestSiteUrl: string; publicJellyfinUrl: string; invites: 'on' } | null {
  if (mode !== 'bundled') return null;
  let host: string;
  try { host = new URL(adminUrl).hostname; } catch { return null; }
  if (!host || host === 'localhost' || host === '127.0.0.1') return null;
  const h = host.includes(':') ? `[${host}]` : host;
  // Invites on: Jellyfin accounts for the family are made there (the owner has no other place to make them).
  return { guestSiteUrl: `https://${h}:8792`, publicJellyfinUrl: `http://${h}:8096`, invites: 'on' };
}

export function createWizard(deps: {
  db: Database; store: Store; accounts: Pick<Accounts, 'count'>; mode: 'bundled' | 'existing';
  bundledKeyDir?: string; clients?: WizardClients;
  /** Does Brigarr itself see a path (its own container)? */
  localExists?: (path: string) => boolean;
  fetchImpl?: typeof fetch;
}): Omit<WizardAppsPort, 'status'> & {
  mode(): 'bundled' | 'existing';
  status(): { mode: 'bundled' | 'existing'; saved: AppName[]; steps: { id: StepId; state: StepState; required: boolean; blockedBy: string | null }[]; finished: boolean };
  check(id: 'provider' | 'indexers'): Promise<{ ok: boolean; message: string }>;
  saveStep(id: 'drives' | 'quality' | 'people' | 'guest' | 'extras', values: unknown): Promise<{ ok: true; warning?: string } | { ok: false; message: string }>;
  checkDrives(drives: string[]): Promise<PathResult[]>;
  setStage(stage: 'setup' | 'moves' | 'all', ceiling: 'off' | 'setup' | 'moves' | 'all'): { ok: true } | { ok: false; message: string };
  testDiscord(webhookUrl: string): Promise<{ ok: true } | { ok: false; message: string }>;
  skip(id: StepId): void;
  finish(): void;
} {
  const { db, store } = deps;
  const clients = deps.clients ?? realClients();
  const keyDir = deps.bundledKeyDir ?? '/run/brigarr/secrets';
  db.exec('CREATE TABLE IF NOT EXISTS wizard_steps (id TEXT PRIMARY KEY, state TEXT NOT NULL, saved_at TEXT, note TEXT)');

  const mark = (id: StepId, state: StepState) =>
    db.prepare('INSERT INTO wizard_steps (id, state, saved_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET state = excluded.state, saved_at = excluded.saved_at').run(id, state, new Date().toISOString());
  const stateOf = (id: StepId): StepState => (db.prepare('SELECT state FROM wizard_steps WHERE id = ?').get(id) as { state: StepState } | undefined)?.state ?? 'todo';
  const set = (name: string, value: string | undefined) => { if (value !== undefined) store.set(name, value, WIZARD); };

  const bundledKey = (app: AppName): string | undefined => {
    try { return readFileSync(join(keyDir, `${app}_api_key`), 'utf8').trim() || undefined; } catch { return undefined; }
  };
  const keyOf = (app: AppName, input: AppInput) => input.apiKey ?? (deps.mode === 'bundled' ? bundledKey(app) : undefined);
  const saved = (): AppName[] => (Object.keys(PREFIX) as AppName[]).filter((a) => !!store.get(`${PREFIX[a]}_URL`));

  /** Audit F13: Brigarr's own Jellyfin key for this same Jellyfin, when it still answers (editing the apps later). */
  async function workingJellyfinKey(url: string): Promise<{ key: string; version: string | null } | null> {
    const key = store.get('JELLYFIN_API_KEY');
    const saved = store.get('JELLYFIN_URL');
    if (!key || !saved || saved.replace(/\/+$/, '') !== url.replace(/\/+$/, '')) return null;
    try { return { key, version: await clients.version('jellyfin', url, key) }; } catch { return null; }
  }

  async function test(app: AppName, input: AppInput): Promise<AppTest> {
    try {
      if (app === 'jellyfin' && !input.apiKey && !input.password) {
        const kept = await workingJellyfinKey(input.url);
        if (kept) return { ok: true, version: kept.version };
      }
      if (app === 'jellyfin' && !input.apiKey) {
        const jf = clients.jellyfin(input.url);
        const done = await jf.startupDone();
        if (!done) return { ok: true, version: null };
        if (!input.username || !input.password) return { ok: false, message: 'This Jellyfin is already set up.', hint: 'Sign in with its admin account instead.' };
        await jf.signIn(input.username, input.password);
        return { ok: true, version: null };
      }
      const key = keyOf(app, input);
      if (!key) return { ok: false, message: `Paste ${LABEL[app]}’s API key.`, hint: `Find it in ${KEY_WHERE[app]}.` };
      return { ok: true, version: await clients.version(app, input.url, key) };
    } catch (e) {
      return reasonFor(app, input.url, e);
    }
  }

  async function saveJellyfin(input: AppInput): Promise<void> {
    let key = input.apiKey ?? (await workingJellyfinKey(input.url))?.key;
    if (!key) {
      const jf = clients.jellyfin(input.url);
      if (!input.username || !input.password) throw new Error('Jellyfin needs its admin name and password.');
      if (!(await jf.startupDone())) await jf.runStartup({ username: input.username, password: input.password });
      key = await jf.createApiKey(await jf.signIn(input.username, input.password));
    }
    // Brigarr's only Jellyfin is also the one it manages (8b ran it this way on purpose).
    set('JELLYFIN_URL', input.url); set('JELLYFIN_API_KEY', key);
    set('MANAGED_JELLYFIN_URL', input.url); set('MANAGED_JELLYFIN_API_KEY', key); set('ALLOW_REAL_JELLYFIN_WRITES', '1');
  }

  /** Bundled only: SABnzbd categories + switches, SABnzbd and Jellyfin in Sonarr/Radarr, both apps in Prowlarr. Skips what exists. */
  let wiring = 'starting';
  async function wire(): Promise<void> {
    const g = (n: string) => store.get(n)!;
    wiring = 'SABnzbd categories';
    const sab = clients.sab(g('SABNZBD_URL'), g('SABNZBD_API_KEY'));
    const have = new Set((await sab.categories()).map((c) => c.name));
    for (const name of ['movies', 'shows', 'manual'] as const) if (!have.has(name)) await sab.saveCategory({ name, dir: name });
    await sab.setSwitches({ ignore_samples: 1, fail_hopeless_jobs: 1, script_can_fail: 1 });
    const sabUrl = new URL(g('SABNZBD_URL'));
    const jfUrl = new URL(g('JELLYFIN_URL'));
    for (const [app, category] of [['sonarr', 'shows'], ['radarr', 'movies']] as const) {
      wiring = `${LABEL[app]}: SABnzbd and Jellyfin`;
      const arr = clients.arr(app, g(`${PREFIX[app]}_URL`), g(`${PREFIX[app]}_API_KEY`));
      if (!(await arr.downloadClients()).some((c) => c.host === sabUrl.hostname)) {
        await arr.addSabClient({ host: sabUrl.hostname, port: Number(sabUrl.port || 8080), apiKey: g('SABNZBD_API_KEY'), category });
      }
      await arr.setCompletedDownloadHandling(true);
      // Jellyfin updates its library as soon as a file lands (the libraries don't watch folders by themselves).
      if (!(await arr.jellyfinConnects()).some((c) => c.host === jfUrl.hostname)) {
        await arr.addJellyfinConnect({ host: jfUrl.hostname, port: Number(jfUrl.port || 8096), apiKey: g('JELLYFIN_API_KEY') });
      }
    }
    if (store.get('PROWLARR_URL')) {
      wiring = 'Sonarr and Radarr in Prowlarr';
      const pr = clients.prowlarr(g('PROWLARR_URL'), g('PROWLARR_API_KEY'));
      const apps = new Set((await pr.applications()).map((a) => a.name.toLowerCase()));
      for (const app of ['sonarr', 'radarr'] as const) {
        if (!apps.has(app)) await pr.addApplication({ app, prowlarrUrl: g('PROWLARR_URL'), appUrl: g(`${PREFIX[app]}_URL`), apiKey: g(`${PREFIX[app]}_API_KEY`) });
      }
    }
  }

  async function save(apps: Partial<Record<AppName, AppInput>>): Promise<void> {
    for (const app of Object.keys(apps) as AppName[]) {
      const input = apps[app]!;
      if (app === 'jellyfin') { await saveJellyfin(input); continue; }
      const key = keyOf(app, input);
      if (!key) throw new Error(`${LABEL[app]} needs its API key.`);
      set(`${PREFIX[app]}_URL`, input.url.replace(/\/+$/, ''));
      set(`${PREFIX[app]}_API_KEY`, key);
    }
    const s = saved();
    if (['sonarr', 'radarr', 'sabnzbd', 'jellyfin'].every((a) => s.includes(a as AppName))) {
      // Review minor: step 2 is done only once the apps are connected to each other; a failure says which part.
      if (deps.mode === 'bundled') {
        try { await wire(); } catch { throw new Error(`Connecting the apps to each other failed (${wiring}). Save again to retry.`); }
      }
      mark('apps', 'done');
    }
  }

  async function check(id: 'provider' | 'indexers'): Promise<{ ok: boolean; message: string }> {
    if (id === 'provider') {
      const n = (await clients.sab(store.get('SABNZBD_URL')!, store.get('SABNZBD_API_KEY')!).servers()).length;
      if (n) mark('provider', 'done');
      return n ? { ok: true, message: `SABnzbd has ${n} Usenet provider${n === 1 ? '' : 's'}.` } : { ok: false, message: 'SABnzbd has no Usenet provider yet.' };
    }
    if (!store.get('PROWLARR_URL')) return { ok: false, message: 'Connect Prowlarr first (step 2).' };
    const n = (await clients.prowlarr(store.get('PROWLARR_URL')!, store.get('PROWLARR_API_KEY')!).indexers()).length;
    if (n) mark('indexers', 'done');
    return n ? { ok: true, message: `Prowlarr has ${n} indexer${n === 1 ? '' : 's'}.` } : { ok: false, message: 'Prowlarr has no indexers yet.' };
  }

  async function saveStep(id: 'drives' | 'quality' | 'people' | 'guest' | 'extras', values: unknown): Promise<{ ok: true; warning?: string } | { ok: false; message: string }> {
    const parsed = StepValues[id].safeParse(values);
    if (!parsed.success) return { ok: false, message: 'Some answers are missing or not in the right form.' };
    if (id === 'drives') {
      saveLayout(db, parsed.data as z.infer<typeof Layout>, { ...WIZARD, groups: [], expiresAt: 0 }, { replaceDefault: true });
    } else if (id === 'quality') {
      // Nothing to save: the rules are shown; Review applies them.
    } else if (id === 'people') {
      set('OWNER_JELLYFIN_ID', (parsed.data as { ownerJellyfinId: string }).ownerJellyfinId);
    } else if (id === 'guest') {
      const v = parsed.data as z.infer<typeof StepValues.guest>;
      set('GUEST_SITE_URL', v.guestSiteUrl.replace(/\/+$/, ''));
      set('PUBLIC_JELLYFIN_URL', v.publicJellyfinUrl.replace(/\/+$/, ''));
      set('INVITE_ACCOUNTS', v.invites);
      set('TMDB_TOKEN', v.tmdbToken);
      if (v.smtp) { set('SMTP_USER', v.smtp.user); set('SMTP_PASSWORD', v.smtp.password); set('SMTP_FROM', v.smtp.from ?? v.smtp.user); }
      mark('guest', 'done');
      // From now on the guest site takes its settings from here (an upgraded 0.15 install keeps the guest's own env until then).
      set('GUEST_STEP_DONE', '1');
      return store.get('TMDB_TOKEN') ? { ok: true } : { ok: true, warning: 'The guest site stays closed until a TMDB token is saved.' };
    } else {
      const v = parsed.data as z.infer<typeof StepValues.extras>;
      set('DISCORD_WEBHOOK_URL', v.discordWebhookUrl); set('DISCORD_BOT_TOKEN', v.discordBotToken);
      set('DISCORD_OWNER_ID', v.discordOwnerId); set('DISCORD_CHANNEL_ID', v.discordChannelId);
      set('STATUS_TOKEN', v.statusToken); set('STATUS_ALLOWED_FROM', v.statusAllowedFrom);
    }
    mark(id, 'done');
    return { ok: true };
  }

  async function checkDrives(drives: string[]): Promise<PathResult[]> {
    const g = (n: string) => store.get(n);
    const views: { app: PathViewer; sees: (p: string) => Promise<boolean> }[] = [];
    for (const app of ['sonarr', 'radarr'] as const) {
      if (g(`${PREFIX[app]}_URL`)) { const c = clients.arr(app, g(`${PREFIX[app]}_URL`)!, g(`${PREFIX[app]}_API_KEY`)!); views.push({ app, sees: (p) => c.folderExists(p) }); }
    }
    if (g('JELLYFIN_URL') && g('JELLYFIN_API_KEY')) { const jf = clients.jellyfin(g('JELLYFIN_URL')!); views.push({ app: 'jellyfin', sees: (p) => jf.pathExists(g('JELLYFIN_API_KEY')!, p) }); }
    const local = deps.localExists ?? existsSync;
    views.push({ app: 'admin', sees: async (p) => local(p) });
    return checkPaths(drives, views);
  }

  /** The browser may raise the stage up to the host's ceiling; `all` (and anything above it) needs the host script. */
  function setStage(stage: 'setup' | 'moves' | 'all', ceiling: 'off' | 'setup' | 'moves' | 'all'): { ok: true } | { ok: false; message: string } {
    const order = ['off', 'setup', 'moves', 'all'];
    if (order.indexOf(stage) > order.indexOf(ceiling)) {
      return { ok: false, message: stage === 'all'
        ? 'Stage “all” also changes the server (read-write media folders). Run brigarr-install --stage all on the server.'
        : `This server allows stages up to “${ceiling}”. Run brigarr-install --stage ${stage} on the server.` };
    }
    store.set('WRITES_STAGE', stage, WIZARD);
    return { ok: true };
  }

  async function testDiscord(webhookUrl: string): Promise<{ ok: true } | { ok: false; message: string }> {
    let url: string;
    try { url = parseWebhookUrl(webhookUrl); } catch { return { ok: false, message: 'That isn’t a Discord webhook address.' }; }
    try {
      const res = await (deps.fetchImpl ?? fetch)(url, { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: 'Brigarr test message — alerts will arrive here.' }), signal: AbortSignal.timeout(15_000) });
      return res.status === 204 || res.ok ? { ok: true } : { ok: false, message: `Discord refused the webhook (HTTP ${res.status}).` };
    } catch {
      return { ok: false, message: 'Couldn’t reach Discord.' };
    }
  }

  function status() {
    const ownerDone = deps.accounts.count() > 0 || !!store.get('OIDC_ISSUER');
    const state = (id: StepId): StepState => (id === 'owner' ? (ownerDone ? 'done' : 'todo') : stateOf(id));
    const firstMissing = (['owner', 'apps', 'drives'] as const).find((id) => state(id) !== 'done');
    const why = { owner: 'Make the owner account first.', apps: 'Connect your apps first.', drives: 'Finish Drives & folders first.' } as const;
    return {
      mode: deps.mode, saved: saved(),
      steps: STEP_IDS.map((id) => ({ id, state: state(id), required: REQUIRED.has(id), blockedBy: id === 'review' && firstMissing ? why[firstMissing] : null })),
      finished: store.get('WIZARD_DONE') === '1',
    };
  }

  return {
    mode: () => deps.mode, status, test, save, check, saveStep, checkDrives, testDiscord, setStage,
    skip: (id) => mark(id, 'skipped'),
    finish: () => { mark('review', 'done'); store.set('WIZARD_DONE', '1', WIZARD); },
  };
}
export type Wizard = ReturnType<typeof createWizard>;
