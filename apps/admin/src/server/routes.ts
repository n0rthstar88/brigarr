import { ClientError } from '@brigarr/clients';
import {
  AlertKind, type DiscordStatus,
  DeleteRequest, DismissRequest, FixId, FixRequest, PersonSettings,
  ALLOWED_720, AddLinkBody, GrabBody, MonitorBody, MovieMonitorBody, ShowSearchBody, RenameBody, DeleteFilesBody, DeleteShowBody, ShowEdit, ReleaseTarget, ImportKey, AddTitleBody, ApplyBody, AutoDeleteSetting, HeldDecision, HookRequest, ImportFilesBody, ImportTarget, KeyBody, MAX_NZB_BYTES, RemoveBody, MoveRequest, BRIGARR_FORMATS, BRIGARR_PROFILE_NAME, BRIGARR_PROFILE_SETTINGS, CUTOFF_GROUP, Layout, LibraryQuery, PlanKind, TargetSection,
  type JellyfinUserAudit, type WatchHistoryCount,
  type LockState,
  NewInviteBody, parseBuildInfo, type BuildInfo,
} from '@brigarr/contracts';
import { z } from 'zod';
import { createHash, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import fastifyMultipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest, type FastifyServerOptions } from 'fastify';
import type { Look } from './look';
import type { Connections } from './connections';
import { guestDefaults, STEP_IDS, type Wizard } from './wizard-service';
import type { Accounts } from './accounts';
import type { Store } from './store';
import { registerSignInRoutes } from './signin-routes';
import { isThemeId } from '@brigarr/ui/src/themes';
import { SettingsApplyBody, SettingsEditSchema, SettingsTestBody, type SettingsService } from './settings-service';
import { APPLY_KINDS, ConflictError, type ApplyKind, type ApplyService, type Lock } from './apply-service';
const isApplyKind = (k: string): k is ApplyKind => (APPLY_KINDS as readonly string[]).includes(k);
import type { BatchService } from './batch-service';
import type { AuthPlugin } from './auth-types';
import { BadRequestError, NotFoundError, type ClassificationService } from './classification-service';
import type { ShowService } from './show-service';
import type { AdminSession } from './auth-types';
import type { MovieService } from './movie-service';
import type { Config } from './config';
import type { Database } from './db';
import { loadLayout, saveLayout } from './folders-plan';
import type { HeldService } from './held-service';
import type { HookService } from './hook-service';
import type { ImportService } from './import-service';
import type { LibraryService } from './library-service';
import type { ReleaseService } from './release-service';
import type { ProblemsService } from './problems-service';
import type { InviteService } from './invite-service';
import type { UpdatesService } from './updates-service';
import type { RequestService } from './request-service';
import type { DownloadsService } from './downloads-service';
import type { ProblemFixes } from './problem-fixes';
import { PathError } from './probe';
import { registerSecurity } from './security';

export interface ServerDeps {
  config: Config;
  version: string;
  /** The image's build facts (footer, About); the version alone when absent. */
  about?: BuildInfo;
  library: LibraryService;
  /** Audit F10: start the background sorting of new titles (main's loop does the same after each refresh). */
  sortNew?: () => void;
  classification: ClassificationService;
  db: Database;
  apply: ApplyService;
  batches: BatchService;
  /** The shared one-change-at-a-time lock (read only here: GET /api/lock). */
  lock: Pick<Lock, 'holder'>;
  jellyfin: {
    auditUsers(): Promise<JellyfinUserAudit[]>;
    countWatchHistory(known: { movieTmdbIds: Set<number>; showTvdbIds: Set<number> }): Promise<WatchHistoryCount>;
  };
  auth: AuthPlugin;
  posters: Record<'sonarr' | 'radarr', { getPoster(id: number): Promise<{ contentType: string; body: Uint8Array }> }>;
  /** The SABnzbd hook; POST /api/hook/sab answers 503 without it or without a hook token. */
  hook?: Pick<HookService, 'handle'>;
  /** Held copies; its routes answer 503 without it. */
  held?: HeldService;
  /** Phase 8c: the admin's default color theme. */
  look?: Look;
  /** Setup wizard (full mode: steps 3–10 and editing later). */
  wizard?: Wizard;
  /** Setup wizard: Brigarr's own accounts + the store (Settings → Sign-in). */
  accounts?: Accounts;
  store?: Store;
  /** Exit so Docker restarts Brigarr with new settings (stage, sign-in). */
  restart?: () => void;
  /** Phase 8c: Settings → Connections (read-only). */
  connections?: Pick<Connections, 'list'>;
  /** The Import screen; its routes answer 503 without it. */
  imports?: ImportService;
  /** Pick another release; its routes answer 503 without it. */
  releases?: ReleaseService;
  /** The show page (Sonarr's series page inside Brigarr). */
  shows?: ShowService;
  /** The movie page (Radarr's movie page inside Brigarr). */
  movies?: MovieService;
  /** Phase 5; not in dev-fake mode. */
  problems?: Pick<ProblemsService, 'list' | 'latestRun' | 'running' | 'openCount' | 'run' | 'dismiss' | 'undismiss'>;
  problemFixes?: ProblemFixes;
  /** Phase 6b; not in dev-fake mode. */
  requests?: Pick<RequestService, 'list' | 'decide' | 'settingsFor' | 'saveSettings' | 'waitingCount'>;
  updates?: Pick<UpdatesService, 'view' | 'checkNow' | 'update' | 'updateAll' | 'rollback' | 'job'>;
  /** Phase 7b: Discord status and the per-alert switches. */
  discord?: { status(): DiscordStatus; setSwitch(kind: AlertKind, on: boolean, who: { sub: string; name: string }): DiscordStatus };
  invites?: Pick<InviteService, 'mode' | 'list' | 'create' | 'revoke' | 'removeTestAccounts' | 'houseRules' | 'setHouseRules'>;
  downloads?: Pick<DownloadsService, 'view'>;
  /** Phase 8c: Settings → Indexers and Usenet providers. */
  settings?: Pick<SettingsService, 'preview' | 'apply' | 'test' | 'indexers' | 'definitions' | 'servers'>;
  /** Built web app folder; served behind sign-in when it exists. */
  webDir?: string;
  fastifyOptions?: FastifyServerOptions;
}

const sha256 = (s: string): Buffer => createHash('sha256').update(s, 'utf8').digest();
/** Constant-time: both sides are hashed to 32 bytes first, so length never shows either. */
function tokenMatches(header: string | undefined, token: string): boolean {
  const m = /^Bearer ([^\s]+)$/.exec(header ?? '');
  const ok = timingSafeEqual(sha256(m?.[1] ?? ''), sha256(token));
  return m !== null && ok;
}

const POSTER_KEY = /^(sonarr|radarr):(\d{1,9})$/;
const PinBody = z.object({ key: z.string().min(1).max(40), section: TargetSection });
const QualityQuery = z.object({ assignProfile: z.enum(['0', '1']).default('0') });
const RunsQuery = z.object({ limit: z.coerce.number().int().min(1).max(100).default(20) });
const StartExtras = z.object({ fingerprint: z.string().min(1).max(100), snapshotNote: z.string().trim().min(1).max(200) });
const BatchesQuery = z.object({ limit: z.coerce.number().int().min(1).max(100).default(20) });
const ChangeLogQuery = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) });
const SearchQuery = z.object({ term: z.string().trim().min(1).max(200) });
const TitleIdQuery = z.object({ titleId: z.coerce.number().int().min(1).max(1e9) });
const GuessQuery = TitleIdQuery.extend({ key: ImportKey });
const RequestsQuery = z.object({ tab: z.enum(['waiting', 'approved', 'declined']).default('waiting') });
const AdminDecide = z.object({ approve: z.boolean(), reason: z.string().trim().max(200).optional(), section: TargetSection.optional() });
const ProblemsQuery = z.object({ state: z.enum(['open', 'dismissed', 'all']).default('open') });
const ProblemId = z.coerce.number().int().min(1).max(1e9);
const PreviewQuery = z.object({ fix: FixId, targetIndex: z.coerce.number().int().min(0).max(50).optional() });
/** Check now waits this long for the run before answering "still running". */
const RUN_WAIT_MS = 5 * 60_000;
const ReleaseQuery = z.object({
  app: z.enum(['sonarr', 'radarr']),
  titleId: z.coerce.number(),
  // An empty parameter is "not given" (z.coerce would make it 0).
  season: z.preprocess((v) => (v === '' ? undefined : v), z.coerce.number().optional()),
  episodeId: z.preprocess((v) => (v === '' ? undefined : v), z.coerce.number().optional()),
}).pipe(ReleaseTarget);
const NZB_NAME = /^[^\0/\\]{1,250}\.nzb$/i;
// SVG can carry scripts, so only plain raster images pass.
const POSTER_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export async function buildServer(deps: ServerDeps): Promise<FastifyInstance> {
  const app = Fastify(deps.fastifyOptions ?? {});
  registerSecurity(app);
  // Log the real error, send only a generic message: upstream/library text never reaches the browser.
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof NotFoundError) return reply.code(404).send({ error: 'not found' });
    if (err instanceof ConflictError) return reply.code(409).send({ error: err.message, ...(err.running ? { running: err.running } : {}) });
    if (err instanceof BadRequestError) return reply.code(400).send({ error: err.message });
    const status = err.statusCode && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500;
    if (status === 500) req.log.error({ err }, 'request failed');
    return reply.code(status).send({ error: status === 500 ? 'internal error' : 'bad request' });
  });
  await deps.auth.register(app);
  // NZB uploads only (POST /api/import/downloads): one file, 2 MB, one small field. Kept in memory, never on disk.
  await app.register(fastifyMultipart, {
    limits: { fileSize: MAX_NZB_BYTES, files: 1, fields: 1, fieldSize: 16 * 1024, parts: 2, headerPairs: 50 },
  });
  const admin = { preHandler: deps.auth.requireAdmin };

  app.get('/api/health', async () => ({ ok: true, version: deps.version }));
  const about: BuildInfo = deps.about ?? parseBuildInfo(null, { version: deps.version, repo: null });
  app.get('/api/about', admin, async () => about);

  // Called by the SABnzbd script, not a browser: hook token instead of a session (never requireAdmin).
  app.post('/api/hook/sab', { bodyLimit: 8192 }, async (req, reply) => {
    const started = Date.now();
    const token = deps.config.hookToken;
    if (!deps.hook || token === null) return reply.code(503).send({ error: 'hook not configured' });
    if (!tokenMatches(req.headers.authorization, token)) {
      req.log.warn({ decision: 'unauthorized' }, 'sab hook refused');
      return reply.code(401).send({ error: 'unauthorized' });
    }
    const body = HookRequest.safeParse(req.body);
    if (!body.success) {
      req.log.warn({ decision: 'invalid' }, 'sab hook refused');
      return reply.code(400).send({ error: 'invalid request' });
    }
    const nzoId = body.data.nzoId;
    try {
      const res = await deps.hook.handle(body.data);
      req.log.info({ nzoId, decision: res.decision, reason: res.reason ?? null, ms: Date.now() - started }, 'sab hook');
      return res;
    } catch (e) {
      // Paths and errno text stay in the log; the script only needs to know to hold the job itself.
      const err = e instanceof Error ? { name: e.name, code: (e as NodeJS.ErrnoException).code ?? null, message: e.message } : { name: 'error' };
      const bad = e instanceof PathError;
      req.log.error({ nzoId, decision: 'error', err, ms: Date.now() - started }, 'sab hook failed');
      return bad ? reply.code(400).send({ error: 'bad request' }) : reply.code(500).send({ error: 'internal error' });
    }
  });

  app.get('/api/held', admin, async (_req, reply) => {
    if (!deps.held) return reply.code(503).send({ error: 'held copies not configured' });
    return { jobs: deps.held.list() };
  });

  app.post('/api/held/:id/decide', admin, async (req, reply) => {
    if (!deps.held) return reply.code(503).send({ error: 'held copies not configured' });
    const raw = (req.params as { id: string }).id;
    const body = HeldDecision.safeParse(req.body);
    if (!/^[1-9]\d{0,14}$/.test(raw) || !body.success) return reply.code(400).send({ error: 'invalid request' });
    const who = deps.auth.currentAdmin(req);
    if (!who) return reply.code(401).send({ error: 'sign-in required' });
    return deps.held.decide(Number(raw), body.data, who);
  });

  // Phase 8c: Settings → Look. Read by any signed-in admin page load (it sets the page's theme).
  const LookBody = z.object({ defaultTheme: z.string().max(40) }).strict();
  app.get('/api/settings/look', admin, async (_req, reply) => (deps.look ? deps.look.get() : reply.code(503).send({ error: 'look not configured' })));
  app.put('/api/settings/look', admin, async (req, reply) => {
    if (!deps.look) return reply.code(503).send({ error: 'look not configured' });
    const b = LookBody.safeParse(req.body);
    if (!b.success || !isThemeId(b.data.defaultTheme)) return reply.code(400).send({ error: 'Pick a theme from the list.' });
    return deps.look.set(b.data.defaultTheme);
  });

  // Guest sign-in page texts (name, word under it, notice). Plain text; empty = not shown (the name falls back to Brigarr).
  const SIGNIN = { title: ['GUEST_SIGNIN_TITLE', 60], subtitle: ['GUEST_SIGNIN_SUBTITLE', 40], notice: ['GUEST_SIGNIN_NOTICE', 300] } as const;
  const SigninBody = z.object({ title: z.string().max(60), subtitle: z.string().max(40), notice: z.string().max(300) }).strict();
  const signinNow = () => ({ title: deps.store?.get(SIGNIN.title[0]) ?? '', subtitle: deps.store?.get(SIGNIN.subtitle[0]) ?? '', notice: deps.store?.get(SIGNIN.notice[0]) ?? '' });
  app.get('/api/settings/signin-look', admin, async (_req, reply) => (deps.store ? signinNow() : reply.code(503).send({ error: 'settings store not configured' })));
  app.put('/api/settings/signin-look', admin, async (req, reply) => {
    if (!deps.store) return reply.code(503).send({ error: 'settings store not configured' });
    const b = SigninBody.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'Name up to 60 characters, subtitle 40, notice 300.' });
    const w = deps.auth.currentAdmin(req);
    for (const k of ['title', 'subtitle', 'notice'] as const) {
      const v = b.data[k].trim();
      if (v !== (deps.store.get(SIGNIN[k][0]) ?? '')) deps.store.set(SIGNIN[k][0], v === '' ? null : v, { sub: w?.sub ?? 'admin', name: w?.name ?? 'Admin' });
    }
    return signinNow();
  });

  app.get('/api/settings/auto-delete', admin, async (_req, reply) => {
    if (!deps.held) return reply.code(503).send({ error: 'held copies not configured' });
    return { on: deps.held.autoDelete() };
  });

  app.post('/api/settings/auto-delete', admin, async (req, reply) => {
    if (!deps.held) return reply.code(503).send({ error: 'held copies not configured' });
    const body = AutoDeleteSetting.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid request' });
    const who = deps.auth.currentAdmin(req);
    if (!who) return reply.code(401).send({ error: 'sign-in required' });
    deps.held.setAutoDelete(body.data.on, who);
    return { on: deps.held.autoDelete() };
  });

  // Pick another release: the app's interactive search (slow: up to 2 min) and a grab through the app.
  app.get('/api/releases', admin, async (req, reply) => {
    if (!deps.releases) return reply.code(503).send({ error: 'releases not configured' });
    const q = ReleaseQuery.safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: 'invalid query' });
    return { releases: await deps.releases.list(q.data) };
  });

  app.post('/api/releases/grab', admin, async (req, reply) => {
    if (!deps.releases) return reply.code(503).send({ error: 'releases not configured' });
    const body = GrabBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid request' });
    const who = deps.auth.currentAdmin(req);
    if (!who) return reply.code(401).send({ error: 'sign-in required' });
    await deps.releases.grab(body.data.target, { guid: body.data.guid, indexerId: body.data.indexerId, anyway: body.data.anyway }, who);
    return { ok: true };
  });

  // The show page: Sonarr's series page inside Brigarr. Ids are Sonarr's.
  const SHOW_ID = /^[1-9]\d{0,9}$/;
  const showIds = (params: unknown, ...names: string[]): number[] | null => {
    const p = params as Record<string, string>;
    return names.every((n) => SHOW_ID.test(p[n] ?? '')) ? names.map((n) => Number(p[n])) : null;
  };
  const SHOW_GONE = "This show isn't in Sonarr any more.";

  app.get('/api/shows/:id', admin, async (req, reply) => {
    if (!deps.shows) return reply.code(503).send({ error: 'shows not configured' });
    const ids = showIds(req.params, 'id');
    if (!ids) return reply.code(400).send({ error: 'invalid request' });
    try {
      return await deps.shows.get(ids[0]!);
    } catch (e: unknown) {
      if (e instanceof NotFoundError) return reply.code(404).send({ error: SHOW_GONE });
      throw e;
    }
  });

  app.get('/api/shows/:id/episodes/:episodeId/history', admin, async (req, reply) => {
    if (!deps.shows) return reply.code(503).send({ error: 'shows not configured' });
    const ids = showIds(req.params, 'id', 'episodeId');
    if (!ids) return reply.code(400).send({ error: 'invalid request' });
    return { events: await deps.shows.history(ids[0]!, ids[1]!) };
  });

  app.get('/api/shows/:id/commands/:commandId', admin, async (req, reply) => {
    if (!deps.shows) return reply.code(503).send({ error: 'shows not configured' });
    const ids = showIds(req.params, 'id', 'commandId');
    if (!ids) return reply.code(400).send({ error: 'invalid request' });
    return deps.shows.command(ids[0]!, ids[1]!);
  });

  app.post('/api/shows/:id/monitor', admin, async (req, reply) => {
    if (!deps.shows) return reply.code(503).send({ error: 'shows not configured' });
    const ids = showIds(req.params, 'id');
    const body = MonitorBody.safeParse(req.body);
    if (!ids || !body.success) return reply.code(400).send({ error: 'invalid request' });
    const who = deps.auth.currentAdmin(req);
    if (!who) return reply.code(401).send({ error: 'sign-in required' });
    await deps.shows.monitor(ids[0]!, body.data, who);
    return { ok: true };
  });

  app.post('/api/shows/:id/search', admin, async (req, reply) => {
    if (!deps.shows) return reply.code(503).send({ error: 'shows not configured' });
    const ids = showIds(req.params, 'id');
    const body = ShowSearchBody.safeParse(req.body);
    if (!ids || !body.success) return reply.code(400).send({ error: 'invalid request' });
    const who = deps.auth.currentAdmin(req);
    if (!who) return reply.code(401).send({ error: 'sign-in required' });
    return { commandId: await deps.shows.search(ids[0]!, body.data, who) };
  });

  app.post('/api/shows/:id/refresh', admin, async (req, reply) => {
    if (!deps.shows) return reply.code(503).send({ error: 'shows not configured' });
    const ids = showIds(req.params, 'id');
    if (!ids) return reply.code(400).send({ error: 'invalid request' });
    const who = deps.auth.currentAdmin(req);
    if (!who) return reply.code(401).send({ error: 'sign-in required' });
    return { commandId: await deps.shows.refresh(ids[0]!, who) };
  });

  // Show page step 2: the rest of Sonarr's header. The service checks writes, the lock, the backup and the confirmations.
  app.get('/api/shows/:id/rename', admin, async (req, reply) => {
    if (!deps.shows) return reply.code(503).send({ error: 'shows not configured' });
    const ids = showIds(req.params, 'id');
    if (!ids) return reply.code(400).send({ error: 'invalid request' });
    return { items: await deps.shows.renamePreview(ids[0]!) };
  });

  app.get('/api/shows/:id/edit', admin, async (req, reply) => {
    if (!deps.shows) return reply.code(503).send({ error: 'shows not configured' });
    const ids = showIds(req.params, 'id');
    if (!ids) return reply.code(400).send({ error: 'invalid request' });
    return deps.shows.editView(ids[0]!);
  });

  app.get('/api/shows/:id/history', admin, async (req, reply) => {
    if (!deps.shows) return reply.code(503).send({ error: 'shows not configured' });
    const ids = showIds(req.params, 'id');
    if (!ids) return reply.code(400).send({ error: 'invalid request' });
    return { events: await deps.shows.seriesHistory(ids[0]!) };
  });

  /** One step 2 change: parse the body, find the admin, hand both to the service. */
  const showChange = <T>(method: 'POST' | 'PUT', path: string, schema: { safeParse(v: unknown): { success: true; data: T } | { success: false } }, run: (s: ShowService, id: number, body: T, who: AdminSession) => Promise<unknown>) => {
    app.route({
      method, url: `/api/shows/:id/${path}`, preHandler: deps.auth.requireAdmin,
      handler: async (req, reply) => {
        if (!deps.shows) return reply.code(503).send({ error: 'shows not configured' });
        const ids = showIds(req.params, 'id');
        const body = schema.safeParse(req.body);
        if (!ids || !body.success) return reply.code(400).send({ error: 'invalid request' });
        const who = deps.auth.currentAdmin(req);
        if (!who) return reply.code(401).send({ error: 'sign-in required' });
        return run(deps.shows, ids[0]!, body.data, who);
      },
    });
  };
  showChange('POST', 'rename', RenameBody, async (s, id, b, who) => ({ commandId: await s.rename(id, b, who) }));
  showChange('POST', 'delete-files', DeleteFilesBody, async (s, id, b, who) => { await s.deleteFiles(id, b, who); return { ok: true }; });
  showChange('PUT', 'edit', ShowEdit, async (s, id, b, who) => { await s.edit(id, b, who); return { ok: true }; });
  showChange('POST', 'delete', DeleteShowBody, async (s, id, b, who) => { await s.deleteShow(id, b, who); return { ok: true }; });

  // The movie page: Radarr's movie page inside Brigarr. Ids are Radarr's.
  const MOVIE_GONE = "This movie isn't in Radarr any more.";
  app.get('/api/movies/:id', admin, async (req, reply) => {
    if (!deps.movies) return reply.code(503).send({ error: 'movies not configured' });
    const ids = showIds(req.params, 'id');
    if (!ids) return reply.code(400).send({ error: 'invalid request' });
    try {
      return await deps.movies.get(ids[0]!);
    } catch (e: unknown) {
      if (e instanceof NotFoundError) return reply.code(404).send({ error: MOVIE_GONE });
      throw e;
    }
  });

  app.get('/api/movies/:id/history', admin, async (req, reply) => {
    if (!deps.movies) return reply.code(503).send({ error: 'movies not configured' });
    const ids = showIds(req.params, 'id');
    if (!ids) return reply.code(400).send({ error: 'invalid request' });
    return { events: await deps.movies.history(ids[0]!) };
  });

  app.get('/api/movies/:id/commands/:commandId', admin, async (req, reply) => {
    if (!deps.movies) return reply.code(503).send({ error: 'movies not configured' });
    const ids = showIds(req.params, 'id', 'commandId');
    if (!ids) return reply.code(400).send({ error: 'invalid request' });
    return deps.movies.command(ids[0]!, ids[1]!);
  });

  app.post('/api/movies/:id/monitor', admin, async (req, reply) => {
    if (!deps.movies) return reply.code(503).send({ error: 'movies not configured' });
    const ids = showIds(req.params, 'id');
    const body = MovieMonitorBody.safeParse(req.body);
    if (!ids || !body.success) return reply.code(400).send({ error: 'invalid request' });
    const who = deps.auth.currentAdmin(req);
    if (!who) return reply.code(401).send({ error: 'sign-in required' });
    await deps.movies.monitor(ids[0]!, body.data, who);
    return { ok: true };
  });

  for (const action of ['search', 'refresh'] as const) {
    app.post(`/api/movies/:id/${action}`, admin, async (req, reply) => {
      if (!deps.movies) return reply.code(503).send({ error: 'movies not configured' });
      const ids = showIds(req.params, 'id');
      if (!ids) return reply.code(400).send({ error: 'invalid request' });
      const who = deps.auth.currentAdmin(req);
      if (!who) return reply.code(401).send({ error: 'sign-in required' });
      return { commandId: await deps.movies[action](ids[0]!, who) };
    });
  }

  app.get('/api/import', admin, async (_req, reply) => {
    if (!deps.imports) return reply.code(503).send({ error: 'import not configured' });
    return { items: await deps.imports.stuck() };
  });

  app.get('/api/import/search', admin, async (req, reply) => {
    if (!deps.imports) return reply.code(503).send({ error: 'import not configured' });
    const q = SearchQuery.safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: 'invalid query' });
    return { hits: await deps.imports.search(q.data.term) };
  });

  app.get('/api/import/episodes', admin, async (req, reply) => {
    if (!deps.imports) return reply.code(503).send({ error: 'import not configured' });
    const q = TitleIdQuery.safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: 'invalid query' });
    const eps = await deps.imports.episodes(q.data.titleId);
    return { episodes: eps.map((e) => ({ id: e.id, season: e.season, episode: e.episode, absolute: e.absolute, title: e.title ?? null })) };
  });

  app.get('/api/import/guesses', admin, async (req, reply) => {
    if (!deps.imports) return reply.code(503).send({ error: 'import not configured' });
    const q = GuessQuery.safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: 'invalid query' });
    return { guesses: await deps.imports.guesses(q.data.key, q.data.titleId) };
  });

  app.post('/api/import/add', admin, async (req, reply) => {
    if (!deps.imports) return reply.code(503).send({ error: 'import not configured' });
    const body = AddTitleBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid request' });
    const who = deps.auth.currentAdmin(req);
    if (!who) return reply.code(401).send({ error: 'sign-in required' });
    return deps.imports.add(body.data.hit, body.data.section, who);
  });

  app.post('/api/import/files', admin, async (req, reply) => {
    if (!deps.imports) return reply.code(503).send({ error: 'import not configured' });
    const body = ImportFilesBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid request' });
    const who = deps.auth.currentAdmin(req);
    if (!who) return reply.code(401).send({ error: 'sign-in required' });
    return deps.imports.importFiles(body.data.key, body.data.target, who);
  });

  app.post('/api/import/all', admin, async (req, reply) => {
    if (!deps.imports) return reply.code(503).send({ error: 'import not configured' });
    const who = deps.auth.currentAdmin(req);
    if (!who) return reply.code(401).send({ error: 'sign-in required' });
    return deps.imports.importAll(who);
  });

  app.post('/api/import/send-to-held', admin, async (req, reply) => {
    if (!deps.imports) return reply.code(503).send({ error: 'import not configured' });
    const body = KeyBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid request' });
    const who = deps.auth.currentAdmin(req);
    if (!who) return reply.code(401).send({ error: 'sign-in required' });
    await deps.imports.sendToHeld(body.data.key, who);
    return { ok: true };
  });

  app.post('/api/import/remove', admin, async (req, reply) => {
    if (!deps.imports) return reply.code(503).send({ error: 'import not configured' });
    const body = RemoveBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid request' });
    const who = deps.auth.currentAdmin(req);
    if (!who) return reply.code(401).send({ error: 'sign-in required' });
    await deps.imports.remove(body.data.key, { search: body.data.search }, who);
    return { ok: true };
  });

  // Add a download: JSON { url, intended } for a link, or multipart with the file in `nzb` (and `intended` as JSON text).
  app.post('/api/import/downloads', admin, async (req, reply) => {
    if (!deps.imports) return reply.code(503).send({ error: 'import not configured' });
    const who = deps.auth.currentAdmin(req);
    if (!who) return reply.code(401).send({ error: 'sign-in required' });
    if (!req.isMultipart()) {
      const body = AddLinkBody.safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: 'invalid request' });
      return deps.imports.addDownload({ url: body.data.url }, body.data.intended, who);
    }
    let nzb: { nzb: Uint8Array; name: string } | null = null;
    let intended: z.infer<typeof ImportTarget> | null = null;
    let refused: string | null = null;
    try {
      for await (const part of req.parts()) {
        if (part.type === 'file') {
          if (part.fieldname !== 'nzb' || !NZB_NAME.test(part.filename)) {
            part.file.resume();
            refused = 'Only .nzb files can be added.';
            continue;
          }
          const buf = await part.toBuffer();
          nzb = { nzb: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), name: part.filename };
        } else if (part.fieldname === 'intended') {
          const raw = typeof part.value === 'string' ? part.value : '';
          let parsed: unknown = null;
          try {
            parsed = raw === '' ? null : JSON.parse(raw);
          } catch {
            refused ??= 'invalid request';
          }
          const t = ImportTarget.nullable().safeParse(parsed);
          if (t.success) intended = t.data;
          else refused ??= 'invalid request';
        } else {
          refused ??= 'invalid request';
        }
      }
    } catch (e) {
      // Over 2 MB, more than one file, too many fields: refused before SABnzbd is called.
      const tooBig = (e as { code?: string }).code === 'FST_REQ_FILE_TOO_LARGE';
      return reply.code(400).send({ error: tooBig ? 'That file is over 2 MB.' : 'invalid request' });
    }
    if (refused) return reply.code(400).send({ error: refused });
    if (!nzb) return reply.code(400).send({ error: 'invalid request' });
    return deps.imports.addDownload(nzb, intended, who);
  });

  // Phase 6b: guest requests, per-person request settings, downloads.
  app.get('/api/requests', admin, async (req, reply) => {
    if (!deps.requests) return reply.code(503).send({ error: 'requests not configured' });
    const q = RequestsQuery.safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: 'invalid query' });
    return { requests: deps.requests.list(q.data.tab), waiting: deps.requests.waitingCount() };
  });

  app.post('/api/requests/:id/decide', admin, async (req, reply) => {
    if (!deps.requests) return reply.code(503).send({ error: 'requests not configured' });
    const id = ProblemId.safeParse((req.params as { id: string }).id);
    const body = AdminDecide.safeParse(req.body);
    if (!id.success || !body.success) return reply.code(400).send({ error: 'invalid request' });
    const who = deps.auth.currentAdmin(req);
    if (!who) return reply.code(401).send({ error: 'sign-in required' });
    return deps.requests.decide(id.data, body.data, who);
  });

  // Phase 7b: Discord settings.
  const SwitchBody = z.object({ kind: AlertKind, on: z.boolean() });
  // ---- Settings: indexers (Prowlarr) and Usenet providers (SABnzbd), phase 8c ----
  /** An app that can't be read answers 502 with our own words (ClientError text never carries a key). */
  const settingsCall = async <T>(reply: FastifyReply, fn: (s: NonNullable<ServerDeps['settings']>) => Promise<T>): Promise<T | FastifyReply> => {
    if (!deps.settings) return reply.code(503).send({ error: 'Settings for indexers and providers are not set up.' });
    try {
      return await fn(deps.settings);
    } catch (e) {
      if (e instanceof ClientError) return reply.code(502).send({ error: e.message.replace(/^(\w)/, (c) => c.toUpperCase()) });
      throw e;
    }
  };
  app.get('/api/settings/indexers', admin, async (_req, reply) => settingsCall(reply, (s) => s.indexers()));
  app.get('/api/settings/indexer-definitions', admin, async (_req, reply) => settingsCall(reply, async (s) => ({ definitions: await s.definitions() })));
  app.get('/api/settings/servers', admin, async (_req, reply) => settingsCall(reply, async (s) => ({ servers: await s.servers() })));
  app.post('/api/settings/preview', admin, async (req, reply) => {
    const edit = SettingsEditSchema.safeParse(req.body);
    if (!edit.success) return reply.code(400).send({ error: 'invalid request' });
    return settingsCall(reply, (s) => s.preview(edit.data));
  });
  app.post('/api/settings/apply', admin, async (req, reply) => {
    const body = SettingsApplyBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid request' });
    const who = deps.auth.currentAdmin(req);
    if (!who) return reply.code(401).send({ error: 'sign-in required' });
    return settingsCall(reply, async (s) => {
      const run = await s.apply(body.data.edit, body.data.fingerprint, who);
      reply.code(202);
      return run;
    });
  });
  app.post('/api/settings/test', admin, async (req, reply) => {
    const body = SettingsTestBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid request' });
    const b = body.data;
    return settingsCall(reply, (s) => (b.target === 'indexer' ? s.test('indexer', b.input) : s.test('server', b.input)));
  });

  // Setup wizard routes (the bootstrap server has its own for steps 1–2).
  const wizardCall = async <T>(reply: FastifyReply, fn: (w: Wizard) => Promise<T> | T) => {
    if (!deps.wizard) return reply.code(503).send({ error: 'The setup wizard is off on this install.' });
    return fn(deps.wizard);
  };
  const WizApp = z.enum(['sonarr', 'radarr', 'prowlarr', 'sabnzbd', 'jellyfin', 'seerr']);
  const WizInput = z.object({ url: z.string().url().max(300), apiKey: z.string().max(200).optional(), username: z.string().max(100).optional(), password: z.string().max(200).optional() }).strict();
  app.get('/api/wizard/status', admin, async (_req, reply) => wizardCall(reply, (w) => ({ ...w.status(), stage: deps.config.writesStage, ceiling: deps.config.stageCeiling, guestDefaults: guestDefaults(w.mode(), deps.config.adminUrl) })));
  app.post('/api/wizard/stage', admin, async (req, reply) => {
    const b = z.object({ stage: z.enum(['setup', 'moves', 'all']) }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'bad request' });
    return wizardCall(reply, (w) => {
      const r = w.setStage(b.data.stage, deps.config.stageCeiling);
      if (!r.ok) return reply.code(409).send({ error: r.message });
      setTimeout(deps.restart ?? (() => process.exit(0)), 10).unref();
      return { ok: true, restarting: true };
    });
  });
  if (deps.accounts && deps.store) {
    registerSignInRoutes(app, { accounts: deps.accounts, store: deps.store, admin, current: (req) => deps.auth.currentAdmin(req as FastifyRequest), restart: deps.restart ?? (() => process.exit(0)) });
  }
  app.post('/api/wizard/apps/test', admin, async (req, reply) => {
    const b = z.object({ app: WizApp, input: WizInput }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'bad request' });
    return wizardCall(reply, (w) => w.test(b.data.app, b.data.input));
  });
  // Review I3: settings are read once at start. After setup is finished, a save restarts Brigarr (Docker brings it
  // back); during the first pass the saves wait for Finish, which restarts once.
  const restartSoon = () => { setTimeout(deps.restart ?? (() => process.exit(0)), 10).unref(); };
  const afterSave = (w: Wizard) => (w.status().finished ? (restartSoon(), { ok: true as const, restarting: true }) : { ok: true as const });
  app.post('/api/wizard/apps/save', admin, async (req, reply) => {
    const b = z.object({ apps: z.record(WizApp, WizInput) }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'bad request' });
    return wizardCall(reply, async (w) => {
      try { await w.save(b.data.apps); } catch (e) { return reply.code(400).send({ error: e instanceof Error ? e.message : 'Could not save the apps.' }); }
      return afterSave(w);
    });
  });
  app.post('/api/wizard/check/:id', admin, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (id !== 'provider' && id !== 'indexers') return reply.code(404).send({ error: 'not found' });
    return wizardCall(reply, (w) => w.check(id));
  });
  app.post('/api/wizard/step/:id', admin, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (id !== 'drives' && id !== 'quality' && id !== 'people' && id !== 'guest' && id !== 'extras') return reply.code(404).send({ error: 'not found' });
    return wizardCall(reply, async (w) => {
      const r = await w.saveStep(id, req.body);
      if (!r.ok) return reply.code(400).send({ error: r.message });
      return r.warning ? { ...afterSave(w), warning: r.warning } : afterSave(w);
    });
  });
  app.post('/api/wizard/drives/check', admin, async (req, reply) => {
    const b = z.object({ drives: z.array(z.string().regex(/^data([2-9]|[1-9][0-9])?$/)).min(1).max(20) }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'bad request' });
    return wizardCall(reply, async (w) => ({ results: await w.checkDrives(b.data.drives) }));
  });
  app.post('/api/wizard/discord/test', admin, async (req, reply) => {
    const b = z.object({ webhookUrl: z.string().max(300) }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'bad request' });
    return wizardCall(reply, (w) => w.testDiscord(b.data.webhookUrl));
  });
  app.post('/api/wizard/skip/:id', admin, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!(STEP_IDS as readonly string[]).includes(id)) return reply.code(404).send({ error: 'not found' });
    return wizardCall(reply, (w) => { w.skip(id as (typeof STEP_IDS)[number]); return { ok: true }; });
  });
  app.post('/api/wizard/finish', admin, async (_req, reply) => wizardCall(reply, (w) => {
    w.finish();
    // Audit F6: the first check ran before Review applied the folders and quality rules; check again now (it reads the
    // apps, not the settings), then restart so the guest, people and extras steps take effect (review I3).
    void (deps.problems?.run('manual') ?? Promise.resolve()).catch(() => undefined).finally(restartSoon);
    return { ok: true, restarting: true };
  }));

  // Polish: links from Discord/Problems as real paths (a #fragment is lost through sign-in); the app opens the tab.
  const SETTINGS_TABS = new Set(['requests', 'discord', 'indexers', 'providers', 'look', 'connections']);
  app.get('/settings/:tab', admin, async (req, reply) => {
    const tab = (req.params as { tab: string }).tab;
    return reply.redirect(SETTINGS_TABS.has(tab) ? `/#/settings/${tab}` : '/');
  });
  app.get('/api/settings/connections', admin, async (_req, reply) => (deps.connections ? deps.connections.list() : reply.code(503).send({ error: 'Connections are not available here.' })));
  app.get('/api/settings/discord', admin, async () => deps.discord?.status() ?? { mode: 'off', connected: false, lastError: null, switches: {} });
  app.post('/api/settings/discord/switch', admin, async (req, reply) => {
    const body = SwitchBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid request' });
    if (!deps.discord) return reply.code(503).send({ error: 'Discord alerts are not set up.' });
    const who = deps.auth.currentAdmin(req);
    if (!who) return reply.code(401).send({ error: 'sign-in required' });
    return deps.discord.setSwitch(body.data.kind, body.data.on, who);
  });

  // Phase 7a: the update center.
  const ServiceName = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,40}$/);
  const RollbackBody = z.object({ restoreConfig: z.boolean().default(false) });
  const whoOr401 = (req: FastifyRequest, reply: FastifyReply) => { const w = deps.auth.currentAdmin(req); if (!w) void reply.code(401).send({ error: 'sign-in required' }); return w; };
  const ready = (reply: FastifyReply) => {
    if (!deps.updates) { void reply.code(503).send({ error: 'updates not configured' }); return false; }
    if (!deps.updates.view().configured) { void reply.code(503).send({ error: 'The updater is not set up.' }); return false; }
    return true;
  };
  app.get('/api/updates', admin, async (_req, reply) => (deps.updates ? deps.updates.view() : reply.code(503).send({ error: 'updates not configured' })));
  app.post('/api/updates/check', admin, async (_req, reply) => (ready(reply) ? deps.updates!.checkNow() : reply));
  app.post('/api/updates/all', admin, async (req, reply) => {
    if (!ready(reply)) return reply;
    const who = whoOr401(req, reply);
    return who ? deps.updates!.updateAll(who) : reply;
  });
  app.post('/api/updates/:service/update', admin, async (req, reply) => {
    if (!ready(reply)) return reply;
    const s = ServiceName.safeParse((req.params as { service: string }).service);
    if (!s.success) return reply.code(400).send({ error: 'invalid service' });
    const who = whoOr401(req, reply);
    return who ? deps.updates!.update(s.data, who) : reply;
  });
  app.post('/api/updates/:service/rollback', admin, async (req, reply) => {
    if (!ready(reply)) return reply;
    const s = ServiceName.safeParse((req.params as { service: string }).service);
    const b = RollbackBody.safeParse(req.body ?? {});
    if (!s.success || !b.success) return reply.code(400).send({ error: 'invalid request' });
    const who = whoOr401(req, reply);
    return who ? deps.updates!.rollback(s.data, b.data.restoreConfig, who) : reply;
  });
  app.get('/api/updates/jobs/:id', admin, async (req, reply) => {
    if (!ready(reply)) return reply;
    const id = z.string().regex(/^[0-9a-z-]{1,64}$/).safeParse((req.params as { id: string }).id);
    return id.success ? deps.updates!.job(id.data) : reply.code(400).send({ error: 'invalid job' });
  });

  // Phase 6d: invites and house rules.
  const InviteId = z.coerce.number().int().min(1).max(1e9);
  const HouseRulesBody = z.object({ text: z.string().max(4000) }).strict();
  app.get('/api/invites', admin, async (_req, reply) => {
    if (!deps.invites) return reply.code(503).send({ error: 'invites not configured' });
    return { mode: deps.invites.mode, invites: deps.invites.list() };
  });
  app.post('/api/invites', admin, async (req, reply) => {
    if (!deps.invites) return reply.code(503).send({ error: 'invites not configured' });
    const b = NewInviteBody.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'invalid invite' });
    const who = deps.auth.currentAdmin(req);
    if (!who) return reply.code(401).send({ error: 'sign-in required' });
    return deps.invites.create(b.data, who);
  });
  app.post('/api/invites/remove-test-accounts', admin, async (req, reply) => {
    if (!deps.invites) return reply.code(503).send({ error: 'invites not configured' });
    const who = deps.auth.currentAdmin(req);
    if (!who) return reply.code(401).send({ error: 'sign-in required' });
    return deps.invites.removeTestAccounts(who);
  });
  app.post('/api/invites/:id/revoke', admin, async (req, reply) => {
    if (!deps.invites) return reply.code(503).send({ error: 'invites not configured' });
    const id = InviteId.safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: 'invalid invite' });
    const who = deps.auth.currentAdmin(req);
    if (!who) return reply.code(401).send({ error: 'sign-in required' });
    deps.invites.revoke(id.data, who);
    return { ok: true };
  });
  app.get('/api/house-rules', admin, async (_req, reply) => {
    if (!deps.invites) return reply.code(503).send({ error: 'invites not configured' });
    return { text: deps.invites.houseRules() };
  });
  app.put('/api/house-rules', admin, async (req, reply) => {
    if (!deps.invites) return reply.code(503).send({ error: 'invites not configured' });
    const b = HouseRulesBody.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'invalid house rules' });
    const who = deps.auth.currentAdmin(req);
    if (!who) return reply.code(401).send({ error: 'sign-in required' });
    return { text: deps.invites.setHouseRules(b.data.text, who) };
  });

  app.get('/api/people', admin, async (_req, reply) => {
    if (!deps.requests) return reply.code(503).send({ error: 'requests not configured' });
    const users = await deps.jellyfin.auditUsers();
    return {
      people: users.filter((u) => !u.isDisabled).map((u) => deps.requests!.settingsFor(u.id) ?? { jellyfinId: u.id, name: u.name, autoApprove: false, movieLimit: null, seasonLimit: null }),
    };
  });

  app.put('/api/people/:id/settings', admin, async (req, reply) => {
    if (!deps.requests) return reply.code(503).send({ error: 'requests not configured' });
    const body = PersonSettings.safeParse(req.body);
    if (!body.success || body.data.jellyfinId !== (req.params as { id: string }).id) return reply.code(400).send({ error: 'invalid request' });
    const who = deps.auth.currentAdmin(req);
    if (!who) return reply.code(401).send({ error: 'sign-in required' });
    return deps.requests.saveSettings(body.data, who);
  });

  app.get('/api/downloads', admin, async (_req, reply) => {
    if (!deps.downloads) return reply.code(503).send({ error: 'downloads not configured' });
    return deps.downloads.view();
  });

  // Phase 5: the problems check.
  app.get('/api/problems', admin, async (req, reply) => {
    if (!deps.problems) return reply.code(503).send({ error: 'problems not configured' });
    const q = ProblemsQuery.safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: 'invalid query' });
    const p = deps.problems;
    return { problems: p.list(q.data.state), run: p.latestRun(), running: p.running(), openCount: p.openCount() };
  });

  app.post('/api/problems/run', admin, async (_req, reply) => {
    if (!deps.problems) return reply.code(503).send({ error: 'problems not configured' });
    const run = deps.problems.run('manual');
    let timer: NodeJS.Timeout | undefined;
    const wait = new Promise<null>((r) => { timer = setTimeout(() => r(null), RUN_WAIT_MS); });
    const done = await Promise.race([run, wait]).finally(() => clearTimeout(timer));
    return done ? { run: done } : { running: true };
  });

  app.post('/api/problems/:id/dismiss', admin, async (req, reply) => {
    if (!deps.problems) return reply.code(503).send({ error: 'problems not configured' });
    const id = ProblemId.safeParse((req.params as { id: string }).id);
    const body = DismissRequest.safeParse(req.body ?? {});
    if (!id.success || !body.success) return reply.code(400).send({ error: 'invalid request' });
    const who = deps.auth.currentAdmin(req);
    if (!who) return reply.code(401).send({ error: 'sign-in required' });
    return deps.problems.dismiss(id.data, body.data.note, who);
  });

  app.post('/api/problems/:id/undismiss', admin, async (req, reply) => {
    if (!deps.problems) return reply.code(503).send({ error: 'problems not configured' });
    const id = ProblemId.safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: 'invalid request' });
    const who = deps.auth.currentAdmin(req);
    if (!who) return reply.code(401).send({ error: 'sign-in required' });
    return deps.problems.undismiss(id.data, who);
  });

  app.get('/api/problems/:id/preview', admin, async (req, reply) => {
    if (!deps.problemFixes) return reply.code(503).send({ error: 'problems not configured' });
    const id = ProblemId.safeParse((req.params as { id: string }).id);
    const q = PreviewQuery.safeParse(req.query);
    if (!id.success || !q.success) return reply.code(400).send({ error: 'invalid request' });
    return deps.problemFixes.preview(id.data, q.data.fix, q.data.targetIndex);
  });

  app.post('/api/problems/:id/fix', admin, async (req, reply) => {
    if (!deps.problemFixes) return reply.code(503).send({ error: 'problems not configured' });
    const id = ProblemId.safeParse((req.params as { id: string }).id);
    const body = FixRequest.safeParse(req.body);
    if (!id.success || !body.success) return reply.code(400).send({ error: 'invalid request' });
    const who = deps.auth.currentAdmin(req);
    if (!who) return reply.code(401).send({ error: 'sign-in required' });
    return deps.problemFixes.apply(id.data, body.data, who);
  });

  app.get('/api/problems/:id/delete-preview', admin, async (req, reply) => {
    if (!deps.problemFixes) return reply.code(503).send({ error: 'problems not configured' });
    const id = ProblemId.safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: 'invalid request' });
    return deps.problemFixes.deletePreview(id.data);
  });

  app.post('/api/problems/:id/delete-files', admin, async (req, reply) => {
    if (!deps.problemFixes) return reply.code(503).send({ error: 'problems not configured' });
    const id = ProblemId.safeParse((req.params as { id: string }).id);
    const body = DeleteRequest.safeParse(req.body);
    if (!id.success || !body.success) return reply.code(400).send({ error: 'invalid request' });
    const who = deps.auth.currentAdmin(req);
    if (!who) return reply.code(401).send({ error: 'sign-in required' });
    return deps.problemFixes.deleteFiles(id.data, body.data, who);
  });

  app.get('/api/library', admin, async (req, reply) => {
    const q = LibraryQuery.safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: 'invalid query' });
    return deps.library.query(q.data);
  });

  app.post('/api/library/refresh', admin, async () => {
    const sources = await deps.library.refresh();
    deps.sortNew?.();
    return { sources };
  });

  app.get('/api/classification/report', admin, async () => deps.classification.report());

  app.post('/api/classification/run', admin, async () => {
    const { items, skipped } = deps.library.allItems();
    return deps.classification.run(items, skipped);
  });

  app.post('/api/pins', admin, async (req, reply) => {
    const body = PinBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid request' });
    const who = deps.auth.currentAdmin(req);
    if (!who) return reply.code(401).send({ error: 'sign-in required' });
    return { classification: deps.classification.pin(body.data.key, body.data.section, who) };
  });

  app.delete('/api/pins/:key', admin, async (req, reply) => {
    const key = (req.params as { key: string }).key;
    if (key.length > 40) return reply.code(400).send({ error: 'invalid request' });
    const who = deps.auth.currentAdmin(req);
    if (!who) return reply.code(401).send({ error: 'sign-in required' });
    return { classification: deps.classification.unpin(key, who) };
  });

  app.get('/api/change-log', admin, async (req, reply) => {
    const q = ChangeLogQuery.safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: 'invalid query' });
    return { entries: deps.classification.changeLog(q.data.limit) };
  });

  app.get('/api/layout', admin, async () => loadLayout(deps.db));

  app.put('/api/layout', admin, async (req, reply) => {
    const body = Layout.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid request' });
    const who = deps.auth.currentAdmin(req);
    if (!who) return reply.code(401).send({ error: 'sign-in required' });
    return saveLayout(deps.db, body.data, who);
  });

  app.get('/api/folders', admin, async () => deps.apply.foldersPreview());

  app.get('/api/quality', admin, async (req, reply) => {
    const q = QualityQuery.safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: 'invalid query' });
    const view = await deps.apply.qualityPreview({ assignProfile: q.data.assignProfile === '1' });
    return {
      definition: {
        profile: { name: BRIGARR_PROFILE_NAME, ...BRIGARR_PROFILE_SETTINGS },
        allowed720: ALLOWED_720, cutoffGroup: CUTOFF_GROUP, formats: BRIGARR_FORMATS,
      },
      apps: view.apps,
      plan: view.plan,
    };
  });

  app.get('/api/tags', admin, async () => deps.apply.preview('tags'));

  app.post('/api/apply/:kind', admin, async (req, reply) => {
    const kind = PlanKind.safeParse((req.params as { kind: string }).kind);
    const body = ApplyBody.safeParse(req.body);
    if (!kind.success || !body.success || !isApplyKind(kind.data)) return reply.code(400).send({ error: 'invalid request' });
    const who = deps.auth.currentAdmin(req);
    if (!who) return reply.code(401).send({ error: 'sign-in required' });
    return reply.code(202).send(await deps.apply.apply(kind.data, body.data, who));
  });

  app.get('/api/runs', admin, async (req, reply) => {
    const q = RunsQuery.safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: 'invalid query' });
    return { runs: deps.apply.runs(q.data.limit) };
  });

  app.get('/api/runs/:id', admin, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const run = Number.isInteger(id) ? deps.apply.run(id) : null;
    if (!run) return reply.code(404).send({ error: 'not found' });
    return run;
  });

  app.post('/api/moves/preview', admin, async (req, reply) => {
    const body = MoveRequest.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid request' });
    return deps.batches.preview(body.data);
  });

  app.post('/api/moves', admin, async (req, reply) => {
    const move = MoveRequest.safeParse(req.body);
    const extras = StartExtras.safeParse(req.body);
    if (!move.success || !extras.success) return reply.code(400).send({ error: 'invalid request' });
    const who = deps.auth.currentAdmin(req);
    if (!who) return reply.code(401).send({ error: 'sign-in required' });
    return reply.code(202).send(await deps.batches.start({ ...move.data, ...extras.data }, 'manual', who));
  });

  app.get('/api/backfill', admin, async () => deps.batches.backfill());

  app.post('/api/backfill/run', admin, async (req, reply) => {
    const body = StartExtras.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid request' });
    const who = deps.auth.currentAdmin(req);
    if (!who) return reply.code(401).send({ error: 'sign-in required' });
    const { next } = await deps.batches.backfill();
    if (!next) throw new ConflictError('Nothing is left to move.');
    const keys = next.rows.map((r) => r.key);
    return reply.code(202).send(await deps.batches.start({ keys, allowCrossDrive: false, ...body.data }, 'backfill', who));
  });

  app.get('/api/lock', admin, async (): Promise<LockState> => {
    const held = deps.lock.holder();
    if (!held) return { running: null };
    const step = held.kind === 'move' && held.id !== null
      ? deps.batches.batch(held.id)?.steps.find((s) => s.status === 'running')?.name ?? null
      : null;
    return { running: { ...held, step } };
  });

  app.get('/api/batches', admin, async (req, reply) => {
    const q = BatchesQuery.safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: 'invalid query' });
    return { batches: deps.batches.batches(q.data.limit) };
  });

  app.get('/api/batches/:id', admin, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const batch = Number.isInteger(id) ? deps.batches.batch(id) : null;
    if (!batch) return reply.code(404).send({ error: 'not found' });
    return batch;
  });

  app.post('/api/batches/:id/ack', admin, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    if (!Number.isInteger(id)) return reply.code(404).send({ error: 'not found' });
    const who = deps.auth.currentAdmin(req);
    if (!who) return reply.code(401).send({ error: 'sign-in required' });
    return deps.batches.acknowledge(id, who);
  });

  app.get('/api/jellyfin/users', admin, async () => {
    try {
      return { users: await deps.jellyfin.auditUsers() };
    } catch (e) {
      return { users: [], error: e instanceof ClientError ? e.message : 'jellyfin: unexpected error' };
    }
  });

  // Read-only proof for backfill step 4: totals only, nothing saved, cached or logged.
  app.post('/api/jellyfin/watch-history/count', admin, async () => {
    const { items } = deps.library.allItems();
    const movieTmdbIds = new Set(items.filter((i) => i.kind === 'movie' && i.tmdbId !== null).map((i) => i.tmdbId!));
    const showTvdbIds = new Set(items.filter((i) => i.kind === 'show' && i.tvdbId !== null).map((i) => i.tvdbId!));
    try {
      return await deps.jellyfin.countWatchHistory({ movieTmdbIds, showTvdbIds });
    } catch (e) {
      return { error: e instanceof ClientError ? e.message : 'jellyfin: unexpected error' };
    }
  });

  app.get('/api/poster/:key', admin, async (req, reply) => {
    const match = POSTER_KEY.exec((req.params as { key: string }).key);
    if (!match) return reply.code(400).send({ error: 'invalid poster key' });
    const [, source, id] = match as unknown as [string, 'sonarr' | 'radarr', string];
    let poster: { contentType: string; body: Uint8Array };
    try {
      poster = await deps.posters[source].getPoster(Number(id));
    } catch {
      return reply.code(404).send({ error: 'no poster' });
    }
    if (!POSTER_TYPES.has(poster.contentType.split(';')[0]!.trim().toLowerCase())) return reply.code(502).send({ error: 'not an image' });
    return reply
      .header('content-type', poster.contentType)
      .header('cache-control', 'private, max-age=86400')
      .send(Buffer.from(poster.body));
  });

  if (deps.webDir && existsSync(join(deps.webDir, 'index.html'))) {
    const webDir = deps.webDir;
    await app.register(async (web) => {
      web.addHook('preHandler', deps.auth.requireAdmin);
      await web.register(fastifyStatic, { root: webDir, prefix: '/', wildcard: true, index: 'index.html' });
      web.setNotFoundHandler((req, reply) => {
        if (req.method !== 'GET' || req.url.startsWith('/api/') || req.url.startsWith('/auth/')) {
          return reply.code(404).send({ error: 'not found' });
        }
        return reply.sendFile('index.html');
      });
    });
  }

  return app;
}
