import { createTraffic, trustedBy } from './traffic';
import { JellyfinGuest, TmdbBrowse } from '@brigarr/clients';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createGuestAuth } from './auth';
import { createCatalog } from './catalog';
import { loadGuestConfig } from './config';
import { openGuestDb } from './db';
import { createImageCache } from './images';
import { buildGuestServer } from './routes';
import { createAdminApi } from './admin-api';
import { guestBootstrap, loadGuestSettings } from './remote-settings';
import { buildNotReadyServer } from './not-ready';
import { createThemeStore } from './theme';
import { DEFAULT_THEME } from '@brigarr/ui/src/themes';
import { maskJoinUrl } from './join';
import { createGuestRequests } from './requests';
import { createMailer } from './mailer';
import { createNotifier } from './notify';
import { parseBuildInfo, type BuildInfo } from '@brigarr/contracts';

/** The image's build facts (Dockerfile writes /app/build-info.json); a missing or broken file is no facts. */
function buildFacts(version: string, repo: string | null): BuildInfo {
  let raw: unknown = null;
  try { raw = JSON.parse(readFileSync(process.env.BUILD_INFO_FILE ?? '/app/build-info.json', 'utf8')); } catch { raw = null; }
  return parseBuildInfo(raw, { version, repo });
}

async function main() {
  const boot = guestBootstrap(process.env);
  // Review I4: while the admin is still starting, the guest's own complete environment keeps it running (0.15 behavior).
  const usable = (env: NodeJS.ProcessEnv) => { try { loadGuestConfig(env); return true; } catch { return false; } };
  const settingsEnv = () => loadGuestSettings(process.env, boot ? createAdminApi(boot) : null, { usable });
  const loaded = await settingsEnv();
  if (loaded === 'not-ready') {
    const app = await buildNotReadyServer({ version: process.env.APP_VERSION ?? 'dev' });
    await app.listen({ host: '0.0.0.0', port: Number(process.env.PORT ?? 8792) });
    console.log('guest: not set up yet (Brigarr setup step 8); asking again every minute');
    setInterval(() => { void settingsEnv().then((r) => { if (r !== 'not-ready') process.exit(0); }); }, 60_000);
    return;
  }
  const cfg = loadGuestConfig(loaded.env);
  if (loaded.watch) {
    const watch = loaded.watch;
    setInterval(() => { void watch().then((why) => { if (why) { console.log(`guest: settings ${why}, restarting`); process.exit(0); } }, () => { /* admin busy: try next minute */ }); }, 60_000).unref();
  }
  mkdirSync(cfg.imageCacheDir, { recursive: true });
  const db = openGuestDb(join(cfg.configDir, 'guest.db'));
  const jellyfin = new JellyfinGuest({ baseUrl: cfg.jellyfin.url, apiKey: cfg.jellyfin.apiKey, version: cfg.version });
  const tmdb = new TmdbBrowse({ token: cfg.tmdbToken });
  const auth = createGuestAuth({ db, jellyfin, cfg });
  const catalog = createCatalog({ db, tmdb, jellyfin, cfg: { ...cfg, imageKey: cfg.sessionKey } });
  const adminApi = cfg.adminApi ? createAdminApi(cfg.adminApi) : undefined;
  const requests = adminApi ? createGuestRequests({ db, admin: adminApi, catalog }) : undefined;
  const mailer = cfg.smtp ? createMailer({ ...cfg.smtp, log: (line) => console.log(JSON.stringify({ msg: line })) }) : null;
  const notifier = requests ? createNotifier({ db, requests, mailer, siteUrl: cfg.siteUrl }) : undefined;
  const images = createImageCache({ dir: cfg.imageCacheDir, maxBytes: cfg.imageCacheBytes, tmdb });
  const traffic = createTraffic();
  // Sign-in page look: the admin's settings plus Jellyfin's own login line (public branding endpoint), cached 10 minutes.
  let brand: { at: number; text: string } = { at: 0, text: '' };
  const disclaimer = async (): Promise<string> => {
    if (Date.now() - brand.at < 600_000) return brand.text;
    try {
      const r = await fetch(`${cfg.jellyfin.url.replace(/\/+$/, '')}/Branding/Configuration`, { signal: AbortSignal.timeout(3_000) });
      const d = r.ok ? ((await r.json()) as { LoginDisclaimer?: unknown }) : {};
      brand = { at: Date.now(), text: typeof d.LoginDisclaimer === 'string' ? d.LoginDisclaimer.slice(0, 300) : '' };
    } catch {
      brand = { at: Date.now(), text: brand.text };
    }
    return brand.text;
  };
  const signinLook = async () => {
    const s = adminApi ? (await adminApi.look().catch(() => null))?.signin : undefined;
    return { title: (s?.title ?? '').slice(0, 60), subtitle: (s?.subtitle ?? '').slice(0, 40), notice: (s?.notice ?? '').slice(0, 300), disclaimer: await disclaimer() };
  };
  const app = await buildGuestServer({
    signinLook,
    traffic: { counter: traffic, trusted: trustedBy(cfg.trustProxy), tunnel: trustedBy(cfg.cfTunnelFrom) },
    version: cfg.version, about: buildFacts(cfg.version, cfg.repo), auth, catalog, images, imageKey: cfg.sessionKey, requests, notifier, join: adminApi, ...(adminApi ? { progress: (k: 'movie' | 'show', t: number) => adminApi.progress(k, t) } : {}),
    theme: createThemeStore({ db, defaultTheme: async () => (adminApi ? (await adminApi.look()).defaultTheme : DEFAULT_THEME) }),
    ...(adminApi ? { guide: { source: adminApi, jellyfinUrl: cfg.publicJellyfinUrl, siteUrl: cfg.siteUrl } } : {}),
    webDir: process.env.WEB_DIR ?? join(process.cwd(), 'dist/web'),
    fastifyOptions: {
      // Never log bodies (passwords, PINs) or cookies.
      // Invite links carry their code in the path: masked in the request log (6d).
      logger: {
        redact: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'],
        serializers: { req: (r: { method: string; url: string; hostname?: string; ip?: string }) => ({ method: r.method, url: maskJoinUrl(r.url), host: r.hostname, remoteAddress: r.ip }) },
      },
      // Behind NPM (public phase) set TRUST_PROXY to NPM's address so the sign-in limits see each guest's own IP.
      trustProxy: cfg.trustProxy.length ? cfg.trustProxy : false,
      ...(cfg.https ? { https: { cert: readFileSync(cfg.https.certFile), key: readFileSync(cfg.https.keyFile) } } : {}),
    },
  });
  await app.listen({ host: '0.0.0.0', port: cfg.port });
  // Phase 7c: the visit counters go to the admin's status page every minute (Checkmk reads them there).
  if (adminApi) setInterval(() => void adminApi.traffic(traffic.snapshot()).catch(() => undefined), 60_000).unref();
  // Requests: send what's waiting and follow the admin's changes every 30 s.
  if (requests) {
    const tick = () => void requests.sendPending().then(() => requests.pollChanges()).then(() => notifier?.notifyChanges()).catch(() => undefined);
    tick();
    setInterval(tick, 30_000).unref();
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : 'startup failed');
  process.exit(1);
});
