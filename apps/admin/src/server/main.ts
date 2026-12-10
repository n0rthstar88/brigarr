import { parseBuildInfo, type BuildInfo, type TrafficSnapshot } from '@brigarr/contracts';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ArrWriter, HelperClient, JellyfinClient, GitHubReleases, JellyfinAccounts, JellyfinGuest, JellyfinWriter, UpdaterClient, ProwlarrClient, RadarrClient, SabClient, SonarrClient, SeerrWriter, TmdbClient, guestRole, toRadarrItem, toSonarrItem } from '@brigarr/clients';
import { classify, rootPath, stableId } from '@brigarr/contracts';
import { createApplyService, createLock } from './apply-service';
import { createBatchService, createMoveStateReader } from './batch-service';
import { createStateService } from './state-service';
import { createClassificationService } from './classification-service';
import { createFactsService } from './facts-service';
import { createAuth } from './auth';
import { loadConfig, resolveFiles, type Config } from './config';
import { bootReadiness, bundledDefaults, effectiveEnv, ignoredEnv, importFromEnv, startLogLine } from './config-store';
import { openStore, type Store } from './store';
import { createAccounts } from './accounts';
import { buildBootstrapServer } from './bootstrap-server';
import { issueSetupCode } from './setup-link';
import { createWizard } from './wizard-service';
import { randomBytes } from 'node:crypto';
import Fastify from 'fastify';
import { openDb } from './db';
import { createDownloadsDb } from './downloads-db';
import { createHeldService } from './held-service';
import { createHookService } from './hook-service';
import { createSettingsService } from './settings-service';
import { createImportService } from './import-service';
import { probeFile } from './probe';
import { createLibraryService, nextRefreshDelayMs } from './library-service';
import { createReleaseService } from './release-service';
import { createShowService } from './show-service';
import { createMovieService } from './movie-service';
import { createProgressService } from './progress-service';
import { createReleaseWorker } from './release-worker';
import { buildServer } from './routes';
import { scanRoots } from './disk-scan';
import { loadLayout } from './folders-plan';
import { createProblemFixes } from './problem-fixes';
import { createProblemsService } from './problems-service';
import { problemRoots, takeSnapshot } from './snapshot';
import { createLook } from './look';
import { createConnections } from './connections';
import { createRequestService } from './request-service';
import { createRequestTracker } from './request-tracker';
import { buildInternalApi, guestSettingsAnswer } from './internal-api';
import { createDownloadsService } from './downloads-service';
import { ALL_WRITES_ON, writesList, writesOnFor } from './writes';
import { writesForKind, type WriteKind } from './stages';
import { gateConnections } from './net-gate';
import { createBotTransport, createWebhookTransport } from './discord-bot';
import { setupAlerts } from './alerts/setup';
import { createHeartbeats } from './heartbeats';
import { buildStatus, registerStatusRoute } from './status';
import { readingsFrom } from './alerts/drives';
import { createInviteService } from './invite-service';
import { createUpdatesService } from './updates-service';
import { startup, type Boot } from './boot';

/** The image's build facts (Dockerfile writes /app/build-info.json); a missing or broken file is no facts. */
function buildFacts(version: string, repo: string | null): BuildInfo {
  let raw: unknown = null;
  try { raw = JSON.parse(readFileSync(process.env.BUILD_INFO_FILE ?? '/app/build-info.json', 'utf8')); } catch { raw = null; }
  return parseBuildInfo(raw, { version, repo });
}

/** Locked store: answer health and a plain sentence, change nothing. */
async function serveLocked(reason: string, port: number): Promise<void> {
  const app = Fastify({ logger: false });
  app.get('/api/health', async (_req, reply) => reply.code(503).send({ ok: false, locked: reason }));
  app.setNotFoundHandler((_req, reply) => reply.code(503).type('text/plain').send(`Brigarr is locked: ${reason}`));
  await app.listen({ host: '0.0.0.0', port });
  console.error(`settings: locked — ${reason}`);
}

/** The setup wizard (bundled = the host script installed the apps too). */
function wizardFor(db: ReturnType<typeof openDb>, store: Store, env: NodeJS.ProcessEnv) {
  return createWizard({ db, store, accounts: createAccounts({ db, store }), mode: env.BRIGARR_INSTALL === 'bundled' ? 'bundled' : 'existing' });
}

/** Bootstrap mode: only the setup steps answer, behind the one-time link printed here. */
async function serveSetup(boot: Extract<Boot, { bootstrap: true }>): Promise<void> {
  const { db, store, env } = boot;
  let sessionKey = env.SESSION_KEY ? Buffer.from(env.SESSION_KEY, 'base64') : null;
  if (!sessionKey || sessionKey.length < 32) {
    sessionKey = randomBytes(32);
    store.set('SESSION_KEY', sessionKey.toString('base64'), { sub: 'brigarr', name: 'Brigarr (setup)' });
  }
  const https = env.HTTPS_CERT_FILE && env.HTTPS_KEY_FILE ? { cert: readFileSync(env.HTTPS_CERT_FILE), key: readFileSync(env.HTTPS_KEY_FILE) } : undefined;
  const app = await buildBootstrapServer({
    db, store, accounts: createAccounts({ db, store }), sessionKey, wizard: wizardFor(db, store, env),
    webDir: env.WEB_DIR ?? join(process.cwd(), 'dist/web'), ...(https ? { https } : {}),
  });
  const port = Number(env.PORT ?? 8790);
  await app.listen({ host: '0.0.0.0', port });
  const code = issueSetupCode(db, Date.now());
  // The one place the code is logged: it is the one-time credential, by design (valid 24 h, one use).
  console.log(`setup link (valid 24 h, one use): ${(env.ADMIN_URL ?? `https://<this-server>:${port}`).replace(/\/+$/, '')}/setup?code=${code}`);
}

async function main() {
  const boot = startup();
  if ('locked' in boot) { await serveLocked(boot.locked, boot.port); return; }
  if ('bootstrap' in boot) { await serveSetup(boot); return; }
  const { config, db, store } = boot;
  const accounts = createAccounts({ db, store });
  const real = {
    sonarr: new SonarrClient({ baseUrl: config.sonarr.url, apiKey: config.sonarr.apiKey }),
    radarr: new RadarrClient({ baseUrl: config.radarr.url, apiKey: config.radarr.apiKey }),
    jellyfin: new JellyfinClient({ baseUrl: config.jellyfin.url, apiKey: config.jellyfin.apiKey }),
  };
  const fake = config.devFakeData ? (await import('./dev-fake')).fakeDeps() : null;
  const { sonarr, radarr, jellyfin } = fake ?? real;
  const tmdb = fake || !config.tmdb ? null : new TmdbClient({ token: config.tmdb.token });
  const facts = createFactsService({ db, tmdb, sonarr });
  const classification = createClassificationService({ db, facts });
  const library = createLibraryService({ sonarr, radarr, db, classifications: classification });

  const writers = fake?.writers ?? {
    sonarr: new ArrWriter('sonarr', { baseUrl: config.sonarr.url, apiKey: config.sonarr.apiKey, allowedHosts: config.writeHosts }),
    radarr: new ArrWriter('radarr', { baseUrl: config.radarr.url, apiKey: config.radarr.apiKey, allowedHosts: config.writeHosts }),
    // Only the managed Jellyfin is ever written; JELLYFIN_URL stays read-only.
    jellyfin: config.managedJellyfin
      ? new JellyfinWriter({ baseUrl: config.managedJellyfin.url, apiKey: config.managedJellyfin.apiKey, allowedHosts: config.writeHosts })
      : null,
    // Phase 8b: Seerr's default folders (the writer also reads them).
    seerr: !fake && config.seerr ? new SeerrWriter({ baseUrl: config.seerr.url, apiKey: config.seerr.apiKey, allowedHosts: config.writeHosts }) : null,
  };
  // Per app, by the same host rule writeFetch uses, so a partial WRITE_HOSTS blocks only what it can't write.
  const writesOn = fake
    ? ALL_WRITES_ON
    : writesOnFor(config.writeHosts, { sonarr: config.sonarr.url, radarr: config.radarr.url, jellyfin: config.managedJellyfin?.url ?? null, sabnzbd: config.sabnzbd?.url ?? null, helper: config.helper?.url ?? null, seerr: config.seerr?.url ?? null, prowlarr: config.prowlarr?.url ?? null });
  // Phase 8b: each service sees the switch through its stage (WRITES_STAGE); one place decides, at start.
  const stage = fake ? 'all' : config.writesStage;
  const writesFor = (kind: WriteKind) => writesForKind(writesOn, stage, kind);
  const state = createStateService({ ...writers, library, classification, db, writesOn: writesFor('setup') });
  const lock = createLock();
  const apply = createApplyService({ db, state, writers, lock });
  const batches = createBatchService({
    db, lock, sonarr: writers.sonarr, radarr: writers.radarr, jellyfin: writers.jellyfin, library, classification,
    // The same writers.jellyfin the batch service gets, so planner and service agree on whether there is one.
    state: createMoveStateReader({ library, classification, sonarr: writers.sonarr, radarr: writers.radarr, jellyfin: writers.jellyfin, writesOn: writesFor('moves') }),
  });
  // A run or batch that was going when Brigarr stopped can't be trusted; saved watch data older than 30 days goes.
  apply.recoverOnStartup();
  batches.recoverOnStartup();
  batches.purgeWatchSaves();

  // The hook never takes the one-change lock and writes-off doesn't block it: holding only protects the library.
  const hook = createHookService({
    db: createDownloadsDb(db),
    probe: (path) => probeFile(path),
    arr: fake
      ? {
          sonarr: { queue: async () => [], title: async () => ({ runtimeMin: null, originalLanguage: null }) },
          radarr: { queue: async () => [], title: async () => ({ runtimeMin: null, originalLanguage: null }) },
        }
      : { sonarr: writers.sonarr as ArrWriter, radarr: writers.radarr as ArrWriter },
    roots: config.sabRoots,
  });

  const sab = config.sabnzbd ? new SabClient({ url: config.sabnzbd.url, apiKey: config.sabnzbd.apiKey, allowedHosts: config.writeHosts }) : null;
  // Phase 8c: Settings → Indexers (Prowlarr) and Usenet providers (SABnzbd). Changes are kind setup; tests need the app's switch.
  const prowlarr = config.prowlarr ? new ProwlarrClient({ baseUrl: config.prowlarr.url, apiKey: config.prowlarr.apiKey, allowedHosts: config.writeHosts }) : null;
  const settings = createSettingsService({
    db, lock,
    prowlarr: fake ? fake.settings.prowlarr : prowlarr,
    sab: fake ? fake.settings.sab : sab,
    sonarr: writers.sonarr, radarr: writers.radarr,
    writesOn: () => writesOn, stage,
  });
  // Held copies: James's decisions and the auto-delete switch. Not in dev-fake mode (no apps to import into).
  const held = fake
    ? undefined
    : createHeldService({
        db, arr: { sonarr: writers.sonarr as ArrWriter, radarr: writers.radarr as ArrWriter }, sab, roots: config.sabRoots, lock, writesOn: () => writesFor('downloads'),
      });

  // The Import screen: not in dev-fake mode either. Its log is the server's, set once the server exists.
  let serverLog: { info(o: object, m: string): void; warn(o: object, m: string): void; error(o: object, m: string): void } | null = null;
  const imports = fake
    ? undefined
    : createImportService({
        db, arr: { sonarr: writers.sonarr as ArrWriter, radarr: writers.radarr as ArrWriter }, sab, hook, library, facts, classification, roots: config.sabRoots, lock,
        writesOn: () => writesFor('downloads'),
        log: {
          info: (o, m) => serverLog?.info(o, m),
          warn: (o, m) => serverLog?.warn(o, m),
          error: (o, m) => serverLog?.error(o, m),
        },
      });

  // Pick another release: not in dev-fake mode (no apps to search).
  const releases = fake
    ? undefined
    : createReleaseService({ arr: { sonarr: writers.sonarr as ArrWriter, radarr: writers.radarr as ArrWriter }, lock, writesOn: () => writesFor('downloads'), db });

  // The show page (Sonarr's series page inside Brigarr): not in dev-fake mode.
  const shows = fake ? undefined : createShowService({
    sonarr: writers.sonarr as ArrWriter, db, lock, writesOn: () => writesFor('downloads'),
    // A deleted show leaves the Library at once (best effort; the next refresh does it anyway).
    onDeleted: () => { void library.refresh().catch(() => undefined); },
  });
  const movies = fake ? undefined : createMovieService({ radarr: writers.radarr as ArrWriter, db, writesOn: () => writesFor('downloads') });

  // Phase 5: the problems check (reads everything, writes only through fixes). Not in dev-fake mode.
  const helper = config.helper ? new HelperClient({ url: config.helper.url, token: config.helper.token, allowedHosts: config.writeHosts }) : null;
  const managedJf = writers.jellyfin as JellyfinWriter | null;
  const snapshot = () => takeSnapshot({
    items: async () => {
      const sources = await library.refresh();
      return { items: library.allItems().items, failed: sources.filter((x) => !x.ok).map((x) => x.message ?? `${x.app}: not reachable`) };
    },
    classifications: () => classification.all(),
    quality: async () => {
      const v = await apply.qualityPreview({ assignProfile: false });
      return { sonarr: { differences: v.apps.sonarr.differences }, radarr: { differences: v.apps.radarr.differences } };
    },
    jellyfin: managedJf,
    scan: scanRoots,
    roots: () => problemRoots(loadLayout(db), existsSync),
    // Phase 8c: indexer health from Prowlarr's own status (GETs only).
    prowlarr,
  });
  const problems = fake ? undefined : createProblemsService({ db, lock, snapshot });
  const problemFixes = !problems
    ? undefined
    : createProblemFixes({
        db, problems, lock, helper, apply, snapshot,
        arr: { sonarr: writers.sonarr as ArrWriter, radarr: writers.radarr as ArrWriter },
        jellyfin: managedJf,
        writesOn: () => writesFor('fixes'),
        backupDb: async () => {
          const dir = join(config.configDir, 'backups');
          mkdirSync(dir, { recursive: true });
          const name = `problems-${new Date().toISOString().replace(/[:.]/g, '-')}.db`;
          await db.backup(join(dir, name));
          return name;
        },
      });

  // Phase 6b: guest requests. The admin adds titles; guests' roles are re-read from the real Jellyfin (read only).
  const people = new JellyfinGuest({ baseUrl: config.jellyfin.url, apiKey: config.jellyfin.apiKey });
  const arrW = { sonarr: writers.sonarr as ArrWriter, radarr: writers.radarr as ArrWriter };
  const updaterClient = config.updater ? new UpdaterClient(config.updater) : null;
  // Phase 7a: the update center (the updater on the media host; off until UPDATER_URL is set).
  const updates = fake ? undefined : createUpdatesService({
    db, lock, github: new GitHubReleases(config.githubToken ? { token: config.githubToken } : {}), brigarr: { version: process.env.APP_VERSION ?? 'dev', repo: config.brigarrRepo },
    updater: updaterClient,
  });
  if (updates && config.updater) {
    setTimeout(() => void updates.checkNow().catch(() => undefined), 60_000).unref();
    setInterval(() => void updates.checkNow().catch(() => undefined), 6 * 3_600_000).unref();
  }
  // Phase 6d: invites. The only writes to the real Jellyfin: make/remove users (INVITE_ACCOUNTS off | test | on).
  const invites = fake ? undefined : createInviteService({
    db, mode: config.invites.mode, kidsLibraries: config.kidsLibraries, siteUrl: config.invites.siteUrl ?? 'https://localhost:8792',
    accounts: new JellyfinAccounts({
      url: config.jellyfin.url, apiKey: config.jellyfin.apiKey,
      // remove() only for users Brigarr made (spec §5.3).
      isOurs: (id) => db.prepare("SELECT 1 FROM invite_accounts WHERE jellyfin_id = ? AND jellyfin_id != ''").get(id) !== undefined,
    }),
    ownerName: async () => (config.ownerJellyfinId ? (await people.user(config.ownerJellyfinId)).name : 'the owner'),
  });
  const requests = fake ? undefined : createRequestService({
    db, lock, writesOn: () => writesFor('requests'), arr: arrW, library,
    people: {
      roleOf: async (id) => {
        try {
          return guestRole(await people.user(id), await people.libraries(), { ownerJellyfinId: config.ownerJellyfinId, kidsLibraries: config.kidsLibraries });
        } catch {
          return 'disabled';
        }
      },
    },
    tmdb: {
      rating: async (kind, id) => (tmdb ? (kind === 'movie' ? await tmdb.getMovieFacts(id) : await tmdb.getShowFacts(id)).usCertification : null),
      tvdbFor: async (id) => (tmdb ? tmdb.tvdbFor(id) : null),
    },
    classifyNew: async (app, r) => {
      const { id: _id, ...raw } = r.raw;
      const asItem = { ...raw, id: 0, title: r.title, path: typeof raw.path === 'string' ? raw.path : '' };
      const item = app === 'radarr' ? toRadarrItem(asItem as never) : toSonarrItem(asItem as never);
      const { facts: f } = await facts.gather([item]);
      return classify(item, f.get(item.key) ?? { tmdb: null, audioLanguages: null }, null).section;
    },
    defaultRoot: (section) => rootPath(loadLayout(db).defaultDrive, section),
    pinChosen: (app, r, section, who) => {
      const { id: _id, ...raw } = r.raw;
      const item = app === 'radarr' ? toRadarrItem({ ...raw, id: 0, title: r.title, path: '' } as never) : toSonarrItem({ ...raw, id: 0, title: r.title, path: '' } as never);
      try { classification.pinStable(stableId(item), section, who); } catch { /* the request still went ahead */ }
    },
  });
  const heldDb = createDownloadsDb(db);
  const downloads = fake ? undefined : createDownloadsService({
    sab, arr: arrW,
    heldWaiting: () => heldDb.listHeld('waiting').length,
    stuck: async () => (imports ? (await imports.stuck()).length : 0),
  });

  // Phase 7c: heartbeats of the background jobs, for Checkmk's status page.
  const beats = createHeartbeats();
  const startedAt = Date.now();
  let guestTraffic: { lastPush: number | null; snapshot: TrafficSnapshot | null } = { lastPush: null, snapshot: null };
  beats.register('library refresh', config.refreshMinutes * 60_000);

  // Phase 7b: Discord alerts — the BrigARR bot (buttons) or the 6b webhook.
  const alerts = !fake && config.discord ? setupAlerts({
    db, writesFor: (kind) => (kind ? writesFor(kind) : writesOn),
    transport: config.discord.mode === 'bot'
      ? createBotTransport({ token: config.discord.token, channelId: config.discord.channelId, ownerId: config.discord.ownerId, testPrefix: config.discord.testPrefix })
      : createWebhookTransport({ url: config.discord.webhookUrl, testPrefix: config.discord.testPrefix }),
    mode: config.discord.mode,
    ownerId: config.discord.mode === 'bot' ? config.discord.ownerId : null,
    adminUrl: config.discord.adminUrl,
    tz: config.tz,
    held, requests, problems, updates, invites,
    reviewCount: () => classification.report().needsReview,
    readDisks: async () => {
      const [sd, rd, sr, rr] = await Promise.all([arrW.sonarr.diskSpace(), arrW.radarr.diskSpace(), arrW.sonarr.rootFolders(), arrW.radarr.rootFolders()]);
      const out = readingsFrom([...sd, ...rd], [...sr, ...rr].map((r) => r.path));
      if (updaterClient) {
        try { out.push({ key: 'root:103', label: 'Apps host disk', free: (await updaterClient.disk()).freeBytes, total: null, kind: 'root' }); } catch { /* the app check reports the updater */ }
      }
      return out;
    },
    probes: [
      { name: 'Sonarr', ping: () => arrW.sonarr.ping() },
      { name: 'Radarr', ping: () => arrW.radarr.ping() },
      { name: 'Jellyfin', ping: () => real.jellyfin.ping() },
      ...(sab ? [{ name: 'SABnzbd', ping: async () => { await sab.queue(); } }] : []),
      ...(updaterClient ? [{ name: 'The updater', ping: async () => { await updaterClient.health(); } }] : []),
    ],
  }) : null;

  const look = createLook(db);
  // Phase 8c: Settings → Connections (read-only pings; never a key in the answer).
  const seerrW = config.seerr ? new SeerrWriter({ baseUrl: config.seerr.url, apiKey: config.seerr.apiKey, allowedHosts: config.writeHosts }) : null;
  const jfPing = config.managedJellyfin ? new JellyfinClient({ baseUrl: config.managedJellyfin.url, apiKey: config.managedJellyfin.apiKey }) : real.jellyfin;
  const connections = fake ? undefined : createConnections({
    config, writesOn,
    probes: {
      sonarr: () => arrW.sonarr.ping(), radarr: () => arrW.radarr.ping(),
      jellyfin: () => jfPing.ping(),
      ...(sab ? { sabnzbd: () => sab.version() } : {}),
      ...(seerrW ? { seerr: () => seerrW.version() } : {}),
      ...(prowlarr ? { prowlarr: () => prowlarr.version() } : {}),
      ...(helper ? { helper: async () => { await helper.health(); return null; } } : {}),
      ...(tmdb ? { tmdb: async () => { await tmdb.ping(); return null; } } : {}),
      ...(alerts ? { discord: async () => { const s = alerts.status(); if (s.mode === 'bot' && !s.connected) throw new Error('not connected'); return null; } } : {}),
    },
  });
  let sortNewTitles = () => {};
  const app = await buildServer({
    sortNew: () => sortNewTitles(),
    look,
    ...(store ? { wizard: wizardFor(db, store, process.env), accounts, store } : {}),
    ...(connections ? { connections } : {}),
    config,
    settings,
    ...(alerts ? { discord: alerts } : {}),
    db,
    hook,
    held,
    imports,
    releases,
    ...(shows ? { shows } : {}),
    ...(movies ? { movies } : {}),
    problems,
    problemFixes,
    requests,
    invites,
    updates,
    downloads,
    apply,
    batches,
    lock,
    version: process.env.APP_VERSION ?? 'dev',
    about: buildFacts(process.env.APP_VERSION ?? 'dev', config.brigarrRepo),
    library,
    classification,
    jellyfin,
    auth: fake?.auth ?? createAuth(config, undefined, Date.now, accounts),
    posters: { sonarr, radarr },
    webDir: process.env.WEB_DIR ?? join(process.cwd(), 'dist/web'),
    fastifyOptions: {
      logger: { redact: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-api-key"]'] },
      ...(config.https
        ? { https: { cert: readFileSync(config.https.certFile), key: readFileSync(config.https.keyFile) } }
        : {}),
    },
  });

  serverLog = app.log;

  // The first run can make ~1,400 TMDB calls; never let it hold up listening or the next refresh.
  let classifying = false;
  const classifyInBackground = () => {
    if (classifying) return;
    classifying = true;
    const { items, skipped } = library.allItems();
    classification
      .run(items, skipped)
      .catch((e: unknown) => {
        // Name only: a message could carry upstream text.
        app.log.error({ err: e instanceof Error ? e.name : 'error' }, 'classification failed');
      })
      .finally(() => {
        classifying = false;
      });
  };

  sortNewTitles = classifyInBackground;

  const loop = async () => {
    let sources: Awaited<ReturnType<typeof library.refresh>> = [];
    try {
      sources = await library.refresh();
    } catch (e: unknown) {
      app.log.error({ err: String(e) }, 'refresh failed');
    }
    classifyInBackground();
    const failed = sources.filter((s) => !s.ok).map((s) => s.message);
    if (failed.length) app.log.warn({ failed }, 'refresh incomplete, retrying soon');
    beats.beat('library refresh');
    setTimeout(() => void loop(), nextRefreshDelayMs(sources, config.refreshMinutes)).unref();
  };
  await loop();
  // Phase 8a: which writes are on, once at start (production keeps them all off until 8b).
  app.log.info({ stage, writesOn, invites: config.invites.mode }, 'writes');
  if (config.status) {
    registerStatusRoute(app, {
      token: config.status.token, allowedFrom: config.status.allowedFrom,
      build: () => buildStatus({
        version: process.env.APP_VERSION ?? 'dev', heartbeats: beats, db, startedAt,
        writes: () => ({ stage, on: writesList(writesOn), invites: config.invites.mode }),
        ...(config.internalApi ? { guest: () => guestTraffic } : {}),
        ...(alerts ? { discord: () => alerts.status() } : {}),
        ...(updaterClient ? { updater: () => updaterClient.health() } : {}),
      }),
    });
  }
  // The guest piece shares a network with the admin for the internal API only: never the main site.
  if (config.internalApi) gateConnections(app.server, config.internalApi.guestNet, 'refuse');
  await app.listen({ host: '0.0.0.0', port: config.port });

  // Requests move along every minute; the guest piece reaches the admin only through the internal API.
  if (requests) {
    const tracker = createRequestTracker({
      requests, arr: arrW, writesOn: () => writesFor('requests'),
      heldDownloadIds: () => new Set(heldDb.listHeld('waiting').map((j) => j.downloadId).filter((x): x is string => x !== null)),
    });
    beats.register('request tracker', 60_000);
    setInterval(() => void tracker.trackOnce().catch((e: unknown) => app.log.error({ err: e instanceof Error ? e.name : 'error' }, 'request tracking failed')).finally(() => beats.beat('request tracker')), 60_000).unref();
    if (config.internalApi) {
      const progress = shows && movies ? createProgressService({ db, shows, movies }) : null;
      const internal = await buildInternalApi({ token: config.internalApi.token, ...(progress ? { progress: (k: 'movie' | 'show', t: number) => progress.progress(k, t) } : {}), ...(store ? { guestSettings: () => guestSettingsAnswer(store.snapshot()) } : {}), requests, ...(invites ? { invites } : {}), log: (line) => app.log.info(line), look: () => ({ ...look.get(), signin: { title: store?.get('GUEST_SIGNIN_TITLE') ?? '', subtitle: store?.get('GUEST_SIGNIN_SUBTITLE') ?? '', notice: store?.get('GUEST_SIGNIN_NOTICE') ?? '' } }), traffic: (snap) => { guestTraffic = { lastPush: Date.now(), snapshot: snap }; } });
      gateConnections(internal.server, config.internalApi.guestNet, 'only');
      await internal.listen({ host: '0.0.0.0', port: config.internalApi.port });
      app.log.info({ port: config.internalApi.port }, 'internal API for the guest piece listening');
    }
  }

  if (alerts) {
    beats.register('discord alerts', 30_000);
    beats.register('drive space check', 30 * 60_000);
    beats.register('app check', 60_000);
    alerts.start((what, e) => app.log.error({ err: e instanceof Error ? e.name : 'error' }, `${what} failed`), (what) => beats.beat(what));
    app.log.info(`discord alerts on (${config.discord!.mode})`);
  }

  if (problems) {
    // The nightly check's heartbeat is its last run (it beats itself once a day).
    beats.register('problems check', 24 * 3_600_000, { warnMs: 26 * 3_600_000, critMs: 50 * 3_600_000 });
    const lastRun = () => { const r = problems.latestRun(); if (r) beats.beat('problems check', Date.parse(r.startedAt)); };
    lastRun();
    setInterval(lastRun, 5 * 60_000).unref();
  }

  // Problems check: nightly at 04:00 local, plus one run soon after start when the last one is over a day old.
  if (problems) {
    const onError = (e: unknown) => app.log.error({ err: e instanceof Error ? e.name : 'error' }, 'problems check failed');
    const next = problems.scheduleNightly(config.tz, onError);
    app.log.info({ next: next.toISOString(), tz: config.tz }, 'problems check scheduled');
    setTimeout(() => void problems.runIfStale(24 * 3_600_000).catch(onError), 2 * 60_000).unref();
    // Final review 8c: indexer health every 15 min from Prowlarr's own status (never a test call: indexers cap API hits).
    if (prowlarr) {
      const p = prowlarr;
      const tick = () => void problems.refreshIndexers(async () => { const [list, health] = await Promise.all([p.indexers(), p.health()]); return { list, health }; }).catch(onError);
      setTimeout(tick, 60_000).unref();
      setInterval(tick, 15 * 60_000).unref();
    }
  }

  // Held downloads: adopt orphans, re-check what the hook couldn't, import what is ready. At start, then every 2 min;
  // it takes the one-change lock for imports and does nothing to the apps while their writes are off.
  if (!fake) {
    const release = createReleaseWorker({
      db,
      hook,
      arr: { sonarr: writers.sonarr as ArrWriter, radarr: writers.radarr as ArrWriter },
      sab,
      roots: config.sabRoots,
      lock,
      writesOn: () => writesFor('downloads'),
      // Read each run, so James's switch takes effect on the next pass.
      autoDelete: () => held?.autoDelete() ?? false,
      log: app.log,
    });
    beats.register('held worker', 2 * 60_000);
    const tick = () => void release.runOnce().catch(() => {}).finally(() => beats.beat('held worker'));
    tick();
    setInterval(tick, 2 * 60_000).unref();
  }
}

main().catch((e: unknown) => {
  // Config errors name settings only; never print the environment.
  console.error(e instanceof Error ? e.message : 'startup failed');
  process.exit(1);
});
