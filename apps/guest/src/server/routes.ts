import { registerTraffic, type Traffic } from './traffic';
import fastifyStatic from '@fastify/static';
import { GuestRequestBody, MediaKind, SearchQuery, parseBuildInfo, type BuildInfo, type GuestProgress, type GuideInfo, type Viewer } from '@brigarr/contracts';
import { existsSync } from 'node:fs';
import Fastify, { type FastifyReply, type FastifyRequest, type FastifyServerOptions } from 'fastify';
import { z } from 'zod';
import { isThemeId } from '@brigarr/ui/src/themes';
import type { Catalog } from './catalog';
import type { ImageCache } from './images';
import { imageSignatureOk } from './imgsig';
import { GuestError, type GuestRequests } from './requests';
import type { Notifier } from './notify';
import { registerGuestSecurity } from './security';
import { registerJoin, type JoinAdmin, type SignInWith } from './join';
import type { ThemeStore } from './theme';

export interface GuestServerDeps {
  version: string;
  /** The image's build facts (footer, About); the version alone when absent. */
  about?: BuildInfo;
  /** Phase 7c: count visits (Cloudflare's IP/country believed only from the trusted proxy). */
  traffic?: { counter: Traffic; trusted: (addr: string) => boolean; tunnel: (addr: string) => boolean };
  auth: {
    register(app: ReturnType<typeof Fastify>): Promise<void>;
    routes(app: ReturnType<typeof Fastify>): void;
    currentViewer(req: FastifyRequest): Promise<Viewer | null>;
    requireGuest(req: FastifyRequest, reply: FastifyReply): Promise<unknown>;
    signInWith?: SignInWith;
  };
  /** 6d: joining by invite (needs the admin's internal API). */
  join?: JoinAdmin;
  /** 6d: the welcome guide — house rules from the admin, addresses from settings. */
  guide?: { source: { guide(kind: 'regular' | 'kid'): Promise<GuideInfo> }; jellyfinUrl: string; siteUrl: string };
  catalog: Pick<Catalog, 'home' | 'search' | 'title' | 'person' | 'allowedImage'>;
  /** What's on the server for a title (read only); absent when the admin's internal API isn't configured. */
  progress?: (kind: MediaKind, tmdbId: number) => Promise<GuestProgress | null>;
  images: Pick<ImageCache, 'get'>;
  /** 6b; absent when the admin's internal API isn't configured. */
  requests?: Pick<GuestRequests, 'create' | 'mine' | 'approvals' | 'decide'>;
  notifier?: Pick<Notifier, 'settings' | 'saveSettings' | 'sendTest'>;
  /** Phase 8c: the color theme (the guest's own, else the admin's default). */
  theme?: ThemeStore;
  /** The sign-in page's name, subtitle and notice (admin Settings → Look) and Jellyfin's login line; public. */
  signinLook?: () => Promise<{ title: string; subtitle: string; notice: string; disclaimer: string }>;
  /** Signs image URLs (the catalog uses the same key). */
  imageKey: Buffer;
  webDir?: string;
  fastifyOptions?: FastifyServerOptions;
}

const Id = z.coerce.number().int().min(1).max(1e9);
const EmailBody = z.object({ address: z.string().trim().max(200).nullable(), onReady: z.boolean(), onDeclined: z.boolean() });
const Decide = z.object({ approve: z.boolean(), reason: z.string().trim().max(200).optional() }).refine((b) => b.approve || !!b.reason, { message: 'reason' });
// A theme is only ever an id from Brigarr's fixed list: never free-form colors or CSS (the guest site is public).
const ThemeBody = z.object({ theme: z.string().max(40).refine(isThemeId).nullable() }).strict();
const ImageQuery = z.object({ k: z.enum(['movie', 'show', 'person']), id: Id, s: z.string().max(64) });

export async function buildGuestServer(deps: GuestServerDeps) {
  const app = Fastify(deps.fastifyOptions ?? {});
  // Counted first: a request the security hook refuses (e.g. a POST flood without x-brigarr) still shows up.
  if (deps.traffic) registerTraffic(app, deps.traffic.counter, deps.traffic.trusted, deps.traffic.tunnel);
  registerGuestSecurity(app);
  // Never show an error's own text to the page (it can carry upstream detail).
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof GuestError) return reply.code(err.status).send({ error: err.message });
    const status = err.statusCode && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500;
    if (status === 500) req.log.error({ err: err.name }, 'request failed');
    return reply.code(status).send({ error: status === 500 ? 'Something went wrong. Try again soon.' : 'bad request' });
  });
  await deps.auth.register(app);
  deps.auth.routes(app);
  if (deps.join && deps.auth.signInWith) registerJoin(app, { admin: deps.join, signInWith: deps.auth.signInWith });
  const guest = { preHandler: deps.auth.requireGuest };
  const viewer = async (req: FastifyRequest) => (await deps.auth.currentViewer(req))!;
  const guideCfg = deps.guide;
  if (guideCfg) {
    app.get('/api/guide', guest, async (req) => {
      const v = await viewer(req);
      const kind = v.role === 'kid' || v.kidsProfile ? 'kid' : 'regular';
      let info: GuideInfo = { ownerName: 'the owner', houseRules: '', kind };
      try {
        info = await guideCfg.source.guide(kind);
      } catch {
        // The admin isn't answering: the guide still shows, without house rules.
      }
      return { ...info, kind, jellyfinUrl: guideCfg.jellyfinUrl, siteUrl: guideCfg.siteUrl, username: v.name };
    });
  }

  app.get('/api/health', async () => ({ ok: true, version: deps.version }));
  const about: BuildInfo = deps.about ?? parseBuildInfo(null, { version: deps.version, repo: null });
  app.get('/api/about', async () => about);
  const signinLook = deps.signinLook;
  app.get('/api/signin-look', async () => (signinLook ? signinLook().catch(() => ({ title: '', subtitle: '', notice: '', disclaimer: '' })) : { title: '', subtitle: '', notice: '', disclaimer: '' }));

  // Phase 8c: public, so the sign-in page already wears the admin's default theme.
  const themes = deps.theme;
  if (themes) {
    app.get('/api/theme', async (req) => themes.get((await deps.auth.currentViewer(req))?.guestId ?? null));
    app.put('/api/me/theme', guest, async (req, reply) => {
      const b = ThemeBody.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: 'Pick a theme from the list.' });
      return themes.set((await viewer(req)).guestId, b.data.theme);
    });
  }

  app.post('/api/requests', guest, async (req, reply) => {
    if (!deps.requests) return reply.code(503).send({ error: "Requests aren't switched on yet." });
    const b = GuestRequestBody.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'bad request' });
    return deps.requests.create(await viewer(req), b.data);
  });

  app.get('/api/requests', guest, async (req, reply) => {
    if (!deps.requests) return reply.code(503).send({ error: "Requests aren't switched on yet." });
    return { requests: await deps.requests.mine(await viewer(req)) };
  });

  app.get('/api/approvals', guest, async (req, reply) => {
    if (!deps.requests) return reply.code(503).send({ error: "Requests aren't switched on yet." });
    return { approvals: deps.requests.approvals(await viewer(req)) };
  });

  app.post('/api/approvals/:id', guest, async (req, reply) => {
    if (!deps.requests) return reply.code(503).send({ error: "Requests aren't switched on yet." });
    const id = Id.safeParse((req.params as { id: string }).id);
    const b = Decide.safeParse(req.body);
    if (!id.success || !b.success) return reply.code(400).send({ error: 'A decline needs a reason.' });
    await deps.requests.decide(await viewer(req), id.data, b.data);
    return { ok: true };
  });

  app.get('/api/email', guest, async (req, reply) => {
    if (!deps.notifier) return reply.code(503).send({ error: "Email isn't set up yet." });
    return deps.notifier.settings(await viewer(req));
  });

  app.put('/api/email', guest, async (req, reply) => {
    if (!deps.notifier) return reply.code(503).send({ error: "Email isn't set up yet." });
    const b = EmailBody.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'bad request' });
    return deps.notifier.saveSettings(await viewer(req), b.data);
  });

  app.post('/api/email/test', guest, async (req, reply) => {
    if (!deps.notifier) return reply.code(503).send({ error: "Email isn't set up yet." });
    await deps.notifier.sendTest(await viewer(req));
    return { ok: true };
  });

  app.get('/api/home', guest, async (req) => ({ rows: await deps.catalog.home(await viewer(req)) }));

  app.get('/api/search', guest, async (req, reply) => {
    const q = SearchQuery.safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: 'Type something to search for.' });
    try {
      return { results: await deps.catalog.search(await viewer(req), q.data.q) };
    } catch {
      return reply.code(502).send({ error: "Search isn't working right now. Try again soon." });
    }
  });

  app.get('/api/title/:kind/:id', guest, async (req, reply) => {
    const p = req.params as { kind: string; id: string };
    const kind = MediaKind.safeParse(p.kind);
    const id = Id.safeParse(p.id);
    if (!kind.success || !id.success) return reply.code(400).send({ error: 'bad request' });
    const t = await deps.catalog.title(await viewer(req), kind.data, id.data);
    return t ?? reply.code(404).send({ error: 'not found' });
  });

  // "On the server": only for a title this viewer may see (kids profile), and never an error: no answer is no section.
  app.get('/api/title/:kind/:id/progress', guest, async (req, reply) => {
    const p = req.params as { kind: string; id: string };
    const kind = MediaKind.safeParse(p.kind);
    const id = Id.safeParse(p.id);
    if (!kind.success || !id.success) return reply.code(400).send({ error: 'bad request' });
    if (!(await deps.catalog.title(await viewer(req), kind.data, id.data))) return reply.code(404).send({ error: 'not found' });
    if (!deps.progress) return { progress: null };
    try {
      return { progress: await deps.progress(kind.data, id.data) };
    } catch {
      return { progress: null };
    }
  });

  app.get('/api/person/:id', guest, async (req, reply) => {
    const id = Id.safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: 'bad request' });
    const person = await deps.catalog.person(await viewer(req), id.data);
    return person ?? reply.code(404).send({ error: 'not found' });
  });

  app.get('/img/:size/:file', guest, async (req, reply) => {
    const { size, file } = req.params as { size: string; file: string };
    const q = ImageQuery.safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: 'bad request' });
    if (!imageSignatureOk(deps.imageKey, size, `/${file}`, q.data.k, q.data.id, q.data.s)) return reply.code(404).send({ error: 'not found' });
    if (!(await deps.catalog.allowedImage(await viewer(req), q.data.k, q.data.id))) return reply.code(404).send({ error: 'not found' });
    try {
      const img = await deps.images.get(size, `/${file}`);
      return reply.header('cache-control', 'private, max-age=86400').type(img.contentType).send(Buffer.from(img.body));
    } catch (e) {
      return e instanceof Error && e.message.includes('not allowed') ? reply.code(400).send({ error: 'bad request' }) : reply.code(502).send({ error: 'image not available' });
    }
  });

  if (deps.webDir && existsSync(deps.webDir)) {
    await app.register(fastifyStatic, { root: deps.webDir, wildcard: false });
    // The web app routes itself: any other non-API GET gets the page.
    app.setNotFoundHandler((req, reply) => {
      if (req.method !== 'GET' || req.url.startsWith('/api/') || req.url.startsWith('/img/')) return reply.code(404).send({ error: 'not found' });
      return reply.sendFile('index.html');
    });
  }
  return app;
}
