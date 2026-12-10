import { describe, expect, it } from 'vitest';
import { ClientError, JellyfinClient, toRadarrItem, toSonarrItem } from '@brigarr/clients';
import jfSeries from '../../../packages/clients/test/fixtures/jellyfin-series.json';
import jfAlice from '../../../packages/clients/test/fixtures/jellyfin-items-user1.json';
import jfBob from '../../../packages/clients/test/fixtures/jellyfin-items-user2.json';
import type { JellyfinUserAudit } from '@brigarr/contracts';
import series from '../../../packages/clients/test/fixtures/sonarr-series.json';
import movies from '../../../packages/clients/test/fixtures/radarr-movies.json';
import { loadConfig } from '../src/server/config';
import { openDb } from '../src/server/db';
import { createLibraryService } from '../src/server/library-service';
import { buildServer } from '../src/server/routes';
import type { AuthPlugin } from '../src/server/auth-types';
import { goodEnv, sixTitles, stubArr } from './helpers';
import { ConflictError, createApplyService, createLock } from '../src/server/apply-service';
import { createStateService } from '../src/server/state-service';
import { BadRequestError, createClassificationService, NotFoundError } from '../src/server/classification-service';
import { WRITES_OFF, rootPath, type Classification, type LibraryItem } from '@brigarr/contracts';
import { createBatchService } from '../src/server/batch-service';
import type { MoveState } from '../src/server/move-plan';
import { ALL_WRITES_ON } from '../src/server/writes';

const config = loadConfig({ ...goodEnv(), TMDB_TOKEN: 'tmdb-secret-6' });
const ACTION = { 'x-brigarr': '1' };

export { stubAuth } from './helpers';
import { stubAuth } from './helpers';

type Poster = { contentType: string; body: Uint8Array };
const jpeg = async (): Promise<Poster> => ({ contentType: 'image/jpeg', body: new Uint8Array([0xff, 0xd8, 0xff]) });

async function setup(opts: {
  allow?: boolean; jellyfin?: () => Promise<JellyfinUserAudit[]>; poster?: (id: number) => Promise<Poster>;
  items?: LibraryItem[]; classify?: boolean; sonarr?: ReturnType<typeof stubArr>; moveState?: MoveState; watch?: JellyfinClient['countWatchHistory']; db?: ReturnType<typeof openDb>; lock?: ReturnType<typeof createLock>;
  extra?: Record<string, unknown>;
} = {}) {
  const db = opts.db ?? openDb(':memory:');
  const items = opts.items ?? [...series.map(toSonarrItem), ...movies.map(toRadarrItem)];
  const classification = createClassificationService({
    db,
    facts: { gather: async (list) => ({ facts: new Map(list.map((i) => [i.key, { tmdb: null, audioLanguages: null }])), tmdb: { enabled: false, ok: true, message: null } }) },
  });
  const library = createLibraryService({
    sonarr: { getSeries: async () => ({ items: items.filter((i) => i.kind === 'show'), skipped: 0 }) },
    radarr: { getMovies: async () => ({ items: items.filter((i) => i.kind === 'movie'), skipped: 0 }) },
    db,
    classifications: classification,
  });
  await library.refresh();
  if (opts.classify) await classification.run(library.allItems().items, 0);
  const writers = { sonarr: opts.sonarr ?? stubArr('sonarr'), radarr: stubArr('radarr'), jellyfin: null };
  const state = createStateService({ ...writers, library, classification, db, writesOn: ALL_WRITES_ON });
  const lock = opts.lock ?? createLock();
  const apply = createApplyService({ db, state, writers, lock });
  const movePort = (app: 'sonarr' | 'radarr') => ({
    backup: async () => ({ name: `${app}.zip` }), edit: async () => {}, waitForMoves: async () => {}, titlePath: async () => '/nowhere',
  });
  const batches = createBatchService({
    db, lock, sonarr: movePort('sonarr'), radarr: movePort('radarr'), jellyfin: null, library, classification,
    state: async () => opts.moveState ?? {
      items: new Map(), classifications: new Map(), roots: { sonarr: [], radarr: [] }, free: new Map(), managedJellyfin: false, jellyfinPaths: new Map(), writesOn: ALL_WRITES_ON,
    },
    sleep: async () => {},
  });
  const app = await buildServer({
    config,
    version: '0.1.0',
    db,
    apply,
    batches,
    lock,
    library,
    classification,
    jellyfin: { auditUsers: opts.jellyfin ?? (async () => []), countWatchHistory: opts.watch ?? (async () => { throw new Error('unused'); }) },
    auth: stubAuth(opts.allow ?? true),
    posters: { sonarr: { getPoster: opts.poster ?? jpeg }, radarr: { getPoster: opts.poster ?? jpeg } },
    ...(opts.extra ?? {}),
  });
  return app;
}

describe('routes', () => {
  it('health is public', async () => {
    const app = await setup({ allow: false });
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, version: '0.1.0' });
  });

  it('about: the build facts, signed in only', async () => {
    const about = { version: '0.19.0', commit: 'abc1234', buildDate: '2026-12-04T10:00:00Z', repo: 'n0rthstar88/brigarr' };
    const out = await setup({ allow: false, extra: { about } });
    expect((await out.inject({ method: 'GET', url: '/api/about' })).statusCode).toBe(401);
    const ok = await setup({ allow: true, extra: { about } });
    const res = await ok.inject({ method: 'GET', url: '/api/about' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(about);
    // Without build facts the version alone, from the server's own version.
    expect((await (await setup({ allow: true })).inject({ method: 'GET', url: '/api/about' })).json())
      .toEqual({ version: '0.1.0', commit: null, buildDate: null, repo: 'n0rthstar88/brigarr' });
  });

  it('a /settings/<tab> link opens that tab in the app (polish: Discord links)', async () => {
    const app = await setup();
    const res = await app.inject({ method: 'GET', url: '/settings/indexers' });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('/#/settings/indexers');
    expect((await app.inject({ method: 'GET', url: '/settings/nope' })).headers.location).toBe('/');
  });

  it('wizard routes: off without a store (503); unknown steps 404', async () => {
    const app = await setup();
    expect((await app.inject({ method: 'GET', url: '/api/wizard/status' })).statusCode).toBe(503);
    expect((await app.inject({ method: 'POST', url: '/api/wizard/step/nope', headers: ACTION, payload: {} })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/api/wizard/check/review', headers: ACTION })).statusCode).toBe(404);
  });

  it('audit F6 + review I3: finishing setup runs the problems check, then restarts (settings are read at start)', async () => {
    const order: string[] = [];
    const wizard = { finish: () => { order.push('finish'); }, status: () => ({ finished: false }) };
    const problems = { run: async (t: string) => { order.push(`check:${t}`); return { id: 1 }; }, list: () => [], latestRun: () => null, running: () => false, openCount: () => 0, dismiss: () => {}, undismiss: () => {} };
    const app = await setup({ extra: { wizard, problems, restart: () => { order.push('restart'); } } });
    const res = await app.inject({ method: 'POST', url: '/api/wizard/finish', headers: ACTION });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, restarting: true });
    await new Promise((r) => setTimeout(r, 50));
    expect(order).toEqual(['finish', 'check:manual', 'restart']);
  });

  it('review I3: a save after setup is finished restarts; during the first pass it waits for Finish', async () => {
    let finished = false;
    let restarts = 0;
    const wizard = { status: () => ({ finished }), save: async () => {}, saveStep: async () => ({ ok: true }) };
    const app = await setup({ extra: { wizard, restart: () => { restarts++; } } });
    const step = () => app.inject({ method: 'POST', url: '/api/wizard/step/guest', headers: ACTION, payload: {} });
    const apps = () => app.inject({ method: 'POST', url: '/api/wizard/apps/save', headers: ACTION, payload: { apps: {} } });
    expect((await step()).json()).toEqual({ ok: true });
    expect((await apps()).json()).toEqual({ ok: true });
    finished = true;
    expect((await step()).json()).toEqual({ ok: true, restarting: true });
    expect((await apps()).json()).toEqual({ ok: true, restarting: true });
    await new Promise((r) => setTimeout(r, 50));
    expect(restarts).toBe(2);
  });

  it('audit F10: Refresh also starts sorting the new titles', async () => {
    let sorted = 0;
    const app = await setup({ extra: { sortNew: () => { sorted++; } } });
    expect((await app.inject({ method: 'POST', url: '/api/library/refresh', headers: ACTION })).statusCode).toBe(200);
    expect(sorted).toBe(1);
  });

  it('library needs a session', async () => {
    const app = await setup({ allow: false });
    expect((await app.inject({ method: 'GET', url: '/api/library' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/jellyfin/users' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/library/refresh', headers: ACTION })).statusCode).toBe(401);
  });

  it('filters the library by section', async () => {
    const app = await setup();
    const res = await app.inject({ method: 'GET', url: '/api/library?section=anime' });
    expect(res.statusCode).toBe(200);
    expect(res.json().items).toHaveLength(2);
  });

  it('rejects a bad query', async () => {
    const app = await setup();
    expect((await app.inject({ method: 'GET', url: '/api/library?limit=999' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/api/library?drive=data1' })).statusCode).toBe(400);
  });

  it('shows a Jellyfin failure as an error message, not a crash', async () => {
    const app = await setup({ jellyfin: async () => { throw new ClientError('jellyfin', 'HTTP 401', 401); } });
    const res = await app.inject({ method: 'GET', url: '/api/jellyfin/users' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ users: [], error: 'jellyfin: HTTP 401' });
  });

  it('refresh returns source status', async () => {
    const app = await setup();
    const res = await app.inject({ method: 'POST', url: '/api/library/refresh', headers: ACTION });
    expect(res.statusCode).toBe(200);
    expect(res.json().sources.map((s: { app: string }) => s.app)).toEqual(['sonarr', 'radarr']);
  });

  it('never returns a configured secret', async () => {
    const app = await setup();
    for (const [method, url] of [['GET', '/api/health'], ['GET', '/api/library'], ['GET', '/api/jellyfin/users'], ['POST', '/api/library/refresh'], ['GET', '/api/classification/report'], ['POST', '/api/classification/run'], ['GET', '/api/change-log']] as const) {
      const body = (await app.inject({ method, url })).body;
      for (const secret of config.secretValues) expect(body).not.toContain(secret);
    }
  });
});

describe('poster route', () => {
  it('serves poster bytes from the owning app', async () => {
    const seen: number[] = [];
    const app = await setup({ poster: async (id) => { seen.push(id); return jpeg(); } });
    const res = await app.inject({ method: 'GET', url: '/api/poster/sonarr:12' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/jpeg');
    expect(res.headers['cache-control']).toBe('private, max-age=86400');
    expect(Array.from(res.rawPayload)).toEqual([0xff, 0xd8, 0xff]);
    expect(seen).toEqual([12]);
  });

  it('rejects malformed keys', async () => {
    const app = await setup();
    for (const url of ['/api/poster/sonarr:abc', '/api/poster/lidarr:1', '/api/poster/..%2F..%2Fetc', '/api/poster/sonarr:1:2']) {
      expect((await app.inject({ method: 'GET', url })).statusCode).toBe(400);
    }
  });

  it('refuses non-image content', async () => {
    const app = await setup({ poster: async () => ({ contentType: 'text/html', body: new Uint8Array([60]) }) });
    expect((await app.inject({ method: 'GET', url: '/api/poster/radarr:3' })).statusCode).toBe(502);
  });

  it('returns 404 when the app has no poster', async () => {
    const app = await setup({ poster: async () => { throw new ClientError('radarr', 'HTTP 404', 404); } });
    expect((await app.inject({ method: 'GET', url: '/api/poster/radarr:3' })).statusCode).toBe(404);
  });

  it('needs a session', async () => {
    const app = await setup({ allow: false });
    expect((await app.inject({ method: 'GET', url: '/api/poster/radarr:3' })).statusCode).toBe(401);
  });
});

describe('error handling', () => {
  it('never sends an internal error message to the browser', async () => {
    const library = createLibraryService({
      sonarr: { getSeries: async () => ({ items: [], skipped: 0 }) }, radarr: { getMovies: async () => ({ items: [], skipped: 0 }) }, db: openDb(':memory:'),
    });
    library.refresh = async () => { throw new Error('SQLITE_FULL: database or disk is full at /config/admin.db'); };
    const jellyfin = { auditUsers: async () => [], countWatchHistory: async () => { throw new Error('unused'); } };
    const app = await buildServer({
      config, version: '0.1.0', db: {} as never, apply: {} as never, batches: {} as never, lock: createLock(), library, classification: createClassificationService({ db: openDb(':memory:'), facts: { gather: async () => ({ facts: new Map(), tmdb: { enabled: false, ok: true, message: null } }) } }), jellyfin, auth: stubAuth(true),
      posters: { sonarr: { getPoster: jpeg }, radarr: { getPoster: jpeg } },
    });
    const res = await app.inject({ method: 'POST', url: '/api/library/refresh', headers: ACTION });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: 'internal error' });
    expect(res.body).not.toContain('SQLITE');
  });
});

describe('security', () => {
  const expectHeaders = (headers: Record<string, unknown>) => {
    expect(headers['content-security-policy']).toBe(
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    );
    expect(headers['x-frame-options']).toBe('DENY');
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['referrer-policy']).toBe('no-referrer');
  };

  it('sets security headers on every response', async () => {
    const app = await setup();
    expectHeaders((await app.inject({ method: 'GET', url: '/api/health' })).headers);
    expectHeaders((await app.inject({ method: 'GET', url: '/api/nothing-here' })).headers);
    expectHeaders((await app.inject({ method: 'GET', url: '/api/poster/sonarr:12' })).headers);
  });

  it('refuses actions without the Brigarr request header', async () => {
    const app = await setup();
    const bare = await app.inject({ method: 'POST', url: '/api/library/refresh' });
    expect(bare.statusCode).toBe(403);
    expect(bare.json()).toEqual({ error: 'missing request header' });
    expect((await app.inject({ method: 'POST', url: '/auth/logout' })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/api/library/refresh', headers: ACTION })).statusCode).toBe(200);
  });

  it('refuses actions on percent-encoded paths without the header', async () => {
    const app = await setup();
    expect((await app.inject({ method: 'POST', url: '/%61pi/library/refresh' })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/auth/%6Cogout' })).statusCode).toBe(403);
    expect((await app.inject({ method: 'DELETE', url: '/%61pi/pins/sonarr:2' })).statusCode).toBe(403);
  });

  it('blocks svg posters and allows webp', async () => {
    const svg = await setup({ poster: async () => ({ contentType: 'image/svg+xml', body: new Uint8Array([60]) }) });
    expect((await svg.inject({ method: 'GET', url: '/api/poster/sonarr:12' })).statusCode).toBe(502);
    const webp = await setup({ poster: async () => ({ contentType: 'image/webp', body: new Uint8Array([1]) }) });
    expect((await webp.inject({ method: 'GET', url: '/api/poster/sonarr:12' })).statusCode).toBe(200);
  });
});

describe('classification routes', () => {
  const pin = (app: Awaited<ReturnType<typeof setup>>, payload: unknown, headers: Record<string, string> = ACTION) =>
    app.inject({ method: 'POST', url: '/api/pins', headers, payload: payload as Record<string, unknown> });

  it('pins a title and logs who did it', async () => {
    const app = await setup({ items: sixTitles(), classify: true });
    const res = await pin(app, { key: 'sonarr:2', section: 'kids-shows' });
    expect(res.statusCode).toBe(200);
    expect(res.json().classification.section).toBe('kids-shows');
    const log = await app.inject({ method: 'GET', url: '/api/change-log' });
    expect(log.json().entries[0]).toMatchObject({ who: 'James', action: 'pin', target: 'tvdb:71663' });
  });

  it('needs the Brigarr request header', async () => {
    const app = await setup({ items: sixTitles(), classify: true });
    expect((await pin(app, { key: 'sonarr:2', section: 'kids-shows' }, {})).statusCode).toBe(403);
  });

  it('explains a wrong section, and rejects unknown titles and old section ids', async () => {
    const app = await setup({ items: sixTitles(), classify: true });
    const wrong = await pin(app, { key: 'radarr:1', section: 'shows' });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json()).toEqual({ error: "section doesn't fit a movie" });
    expect((await pin(app, { key: 'radarr:999', section: 'movies' })).statusCode).toBe(404);
    expect((await pin(app, { key: 'radarr:1', section: 'anime' })).statusCode).toBe(400);
    expect((await pin(app, { section: 'movies' })).statusCode).toBe(400);
  });

  it('unpins', async () => {
    const app = await setup({ items: sixTitles(), classify: true });
    await pin(app, { key: 'sonarr:2', section: 'kids-shows' });
    const res = await app.inject({ method: 'DELETE', url: '/api/pins/sonarr:2', headers: ACTION });
    expect(res.statusCode).toBe(200);
    expect(res.json().classification.section).toBeNull();
    expect((await app.inject({ method: 'DELETE', url: '/api/pins/sonarr:999', headers: ACTION })).statusCode).toBe(404);
  });

  it('filters the library by review and refuses old section ids', async () => {
    const app = await setup({ items: sixTitles(), classify: true });
    const res = await app.inject({ method: 'GET', url: '/api/library?review=1' });
    expect(res.json().items.map((i: { title: string }) => i.title)).toEqual(['The Simpsons']);
    expect((await app.inject({ method: 'GET', url: '/api/library?target=anime' })).statusCode).toBe(400);
  });

  it('reports before any run, and after a run on request', async () => {
    const app = await setup({ items: sixTitles() });
    const before = await app.inject({ method: 'GET', url: '/api/classification/report' });
    expect(before.statusCode).toBe(200);
    expect(before.json().ranAt).toBeNull();
    const ran = await app.inject({ method: 'POST', url: '/api/classification/run', headers: ACTION });
    expect(ran.json()).toMatchObject({ total: 6, needsReview: 1 });
  });

  it('limits the change log length', async () => {
    const app = await setup({ items: sixTitles(), classify: true });
    expect((await app.inject({ method: 'GET', url: '/api/change-log?limit=500' })).statusCode).toBe(400);
  });
});

describe('watch-history check', () => {
  const people = [{ Id: 'a1', Name: 'Alice' }, { Id: 'b2', Name: 'Bob' }];
  const fakeJellyfin = () => new JellyfinClient({
    baseUrl: 'http://jellyfin.test:8096', apiKey: 'jf',
    fetchImpl: (async (url: string) => {
      const u = new URL(url);
      if (u.pathname === '/Users') return Response.json(people);
      if (u.searchParams.get('IncludeItemTypes') === 'Series') return Response.json(jfSeries);
      return Response.json(u.searchParams.get('userId') === 'a1' ? jfAlice : jfBob);
    }) as unknown as typeof fetch,
  });

  it('returns totals only and stores nothing', async () => {
    const jf = fakeJellyfin();
    const db = openDb(':memory:');
    const app = await setup({ db, items: sixTitles(), classify: true, watch: (known, size) => jf.countWatchHistory(known, size) });
    const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>).map((t) => t.name);
    const counts = () => names.map((n) => (db.prepare(`SELECT count(*) AS c FROM "${n}"`).get() as { c: number }).c);
    const before = counts();
    const res = await app.inject({ method: 'POST', url: '/api/jellyfin/watch-history/count', headers: ACTION });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ users: 2, entries: 6 });
    for (const secret of ['Alice', 'Bob', 'a1', 'b2']) expect(res.body).not.toContain(secret);
    expect(names.length).toBeGreaterThan(5);
    expect(counts()).toEqual(before);
  });

  it('shows a Jellyfin failure as a message', async () => {
    const app = await setup({ watch: async () => { throw new ClientError('jellyfin', 'HTTP 401', 401); } });
    const res = await app.inject({ method: 'POST', url: '/api/jellyfin/watch-history/count', headers: ACTION });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ error: 'jellyfin: HTTP 401' });
  });
});

describe('change routes', () => {
  const body = (fingerprint: string) => ({ fingerprint, options: { assignProfile: false } });
  const post = (app: Awaited<ReturnType<typeof setup>>, url: string, payload: unknown, headers: Record<string, string> = ACTION) =>
    app.inject({ method: 'POST', url, headers, payload: payload as object });

  it('need a session, and POST needs the request header', async () => {
    const out = await setup({ allow: false });
    for (const url of ['/api/layout', '/api/folders', '/api/quality', '/api/tags', '/api/runs', '/api/runs/1']) {
      expect((await out.inject({ method: 'GET', url })).statusCode, url).toBe(401);
    }
    const app = await setup();
    expect((await post(app, '/api/apply/folders', body('a'.repeat(64)), {})).statusCode).toBe(403);
  });

  it('rejects a bad fingerprint, an unknown kind, and a missing run', async () => {
    const app = await setup();
    expect((await post(app, '/api/apply/folders', body('short'))).statusCode).toBe(400);
    expect((await post(app, '/api/apply/moves', body('a'.repeat(64)))).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/api/runs/999' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/runs/abc' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/quality?assignProfile=2' })).statusCode).toBe(400);
  });

  it('previews, applies with the fingerprint (202), and answers 409 when things changed', async () => {
    const sonarr = stubArr('sonarr');
    const app = await setup({ sonarr });
    const folders = (await app.inject({ method: 'GET', url: '/api/folders' })).json();
    expect(folders.plan.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(folders.plan.changes.length).toBeGreaterThan(0);
    const quality = (await app.inject({ method: 'GET', url: '/api/quality?assignProfile=1' })).json();
    expect(quality.definition.formats.length).toBeGreaterThan(0);
    expect(Object.keys(quality.apps)).toEqual(['sonarr', 'radarr']);
    expect((await app.inject({ method: 'GET', url: '/api/tags' })).json().kind).toBe('tags');

    const res = await post(app, '/api/apply/folders', body(folders.plan.fingerprint));
    expect(res.statusCode).toBe(202);
    expect(res.json().status).toBe('running');
    const id = res.json().id as number;
    for (let i = 0; i < 100; i++) {
      if ((await app.inject({ method: 'GET', url: `/api/runs/${id}` })).json().status !== 'running') break;
      await new Promise((r) => setTimeout(r, 5));
    }
    const finished = (await app.inject({ method: 'GET', url: `/api/runs/${id}` })).json();
    expect(finished.status).toBe('done');
    expect((await app.inject({ method: 'GET', url: '/api/runs?limit=5' })).json().runs[0].id).toBe(id);

    const stale = await post(app, '/api/apply/folders', body(folders.plan.fingerprint));
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toEqual({ error: 'Things changed since the preview. Preview again.' });
  });

  it('409 for a held lock carries running; a stale preview has no running', async () => {
    const lock = createLock();
    const app = await setup({ lock });
    const folders = (await app.inject({ method: 'GET', url: '/api/folders' })).json();
    const release = lock.tryAcquire({ kind: 'move', planKind: null, label: 'Moving 1000 Men and Me' })!;
    lock.setId(4);
    const held = await post(app, '/api/apply/folders', body(folders.plan.fingerprint));
    expect(held.statusCode).toBe(409);
    expect(held.json()).toEqual({
      error: 'Another change is still running.',
      running: { kind: 'move', id: 4, planKind: null, label: 'Moving 1000 Men and Me' },
    });
    release();
    const stale = await post(app, '/api/apply/folders', body('f'.repeat(64)));
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toEqual({ error: 'Things changed since the preview. Preview again.' });
  });

  it('GET /api/lock needs sign-in', async () => {
    const app = await setup({ allow: false });
    expect((await app.inject({ method: 'GET', url: '/api/lock' })).statusCode).toBe(401);
  });

  it('GET /api/lock says nothing runs, then names a batch and its current step', async () => {
    const lock = createLock();
    const db = openDb(':memory:');
    const app = await setup({ lock, db });
    expect((await app.inject({ method: 'GET', url: '/api/lock' })).json()).toEqual({ running: null });
    const steps = ['backup', 'save-watch', 'move', 'rescan', 'restore', 'verify'].map((name, i) => ({
      name, status: i < 3 ? 'ok' : i === 3 ? 'running' : 'pending', message: null, at: null,
    }));
    const batch = {
      id: 4, createdAt: '2026-11-25T02:21:03.067Z', who: 'James', mode: 'manual', keys: ['radarr:1'], titles: ['1000 Men and Me'],
      status: 'running', steps, backups: [], snapshotNote: 'x', watch: null, acknowledgedBy: null,
    };
    db.prepare('INSERT INTO move_batches (id, created_at, status, json) VALUES (?, ?, ?, ?)').run(4, batch.createdAt, 'running', JSON.stringify(batch));
    lock.tryAcquire({ kind: 'move', planKind: null, label: 'Moving 1000 Men and Me' });
    lock.setId(4);
    expect((await app.inject({ method: 'GET', url: '/api/lock' })).json()).toEqual({
      running: { kind: 'move', id: 4, planKind: null, label: 'Moving 1000 Men and Me', step: 'rescan' },
    });
  });

  it('keeps api keys and tokens out of every response, even when a write fails with them in its message', async () => {
    const secret = config.secretValues[0]!;
    const sonarr = stubArr('sonarr', { failWith: new Error(`connect failed with X-Api-Key ${secret}`) });
    const app = await setup({ sonarr });
    const folders = (await app.inject({ method: 'GET', url: '/api/folders' })).json();
    const started = await post(app, '/api/apply/folders', body(folders.plan.fingerprint));
    const id = started.json().id as number;
    const seen = [JSON.stringify(folders), started.body];
    for (let i = 0; i < 100; i++) {
      const r = await app.inject({ method: 'GET', url: `/api/runs/${id}` });
      if (r.json().status !== 'running') { seen.push(r.body); break; }
      await new Promise((r2) => setTimeout(r2, 5));
    }
    for (const url of ['/api/layout', '/api/quality', '/api/tags', '/api/runs']) seen.push((await app.inject({ method: 'GET', url })).body);
    expect(JSON.parse(seen[2]!).status).toBe('failed');
    for (const text of seen) for (const value of config.secretValues) expect(text).not.toContain(value);
  });

  it('saves the layout through PUT', async () => {
    const app = await setup();
    const layout = { drives: ['data', 'data2', 'data3', 'data4'], defaultDrive: 'data3' };
    const bad = await app.inject({ method: 'PUT', url: '/api/layout', headers: ACTION, payload: { drives: [], defaultDrive: 'data' } });
    expect(bad.statusCode).toBe(400);
    const res = await app.inject({ method: 'PUT', url: '/api/layout', headers: ACTION, payload: layout });
    expect(res.statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/layout' })).json()).toEqual(layout);
  });
});

describe('move and batch routes', () => {
  const post = (app: Awaited<ReturnType<typeof setup>>, url: string, payload: unknown, headers: Record<string, string> = ACTION) =>
    app.inject({ method: 'POST', url, headers, payload: payload as object });
  const akira: LibraryItem = {
    ...toRadarrItem(movies[0]!), key: 'radarr:1', sourceId: 1, title: 'Akira', path: '/data/Media-Server/Anime/Akira (1988)', drive: 'data', section: 'anime',
  };
  const moveState = (): MoveState => ({
    items: new Map([[akira.key, akira]]),
    classifications: new Map([[akira.key, {
      key: akira.key, stableId: akira.key, current: 'movies', suggested: 'anime-movies', section: 'anime-movies', rating: 'unrated', tags: [], review: [], pinned: null, why: [],
    } satisfies Classification]]),
    roots: { sonarr: [], radarr: [{ id: 1, path: rootPath('data', 'anime-movies'), freeSpace: null, accessible: true }] },
    free: new Map(),
    managedJellyfin: false,
    jellyfinPaths: new Map(),
    writesOn: ALL_WRITES_ON,
  });

  it('need a session and the request header', async () => {
    const out = await setup({ allow: false });
    for (const url of ['/api/backfill', '/api/batches', '/api/batches/1']) expect((await out.inject({ method: 'GET', url })).statusCode, url).toBe(401);
    const app = await setup({ moveState: moveState() });
    expect((await post(app, '/api/moves/preview', { keys: ['radarr:1'], section: 'anime-movies' }, {})).statusCode).toBe(403);
  });

  it('previews a move and the next backfill batch', async () => {
    const app = await setup({ moveState: moveState() });
    const preview = await post(app, '/api/moves/preview', { keys: ['radarr:1'], section: 'anime-movies' });
    expect(preview.statusCode).toBe(200);
    expect(preview.json()).toMatchObject({ movable: 1, blocked: 0 });
    expect((await post(app, '/api/moves/preview', { keys: ['radarr:1'] })).statusCode).toBe(400);
    const backfill = (await app.inject({ method: 'GET', url: '/api/backfill' })).json();
    expect(backfill).toMatchObject({ titlesLeft: 1, batchesLeft: 1 });
    expect(backfill.next.rows[0].key).toBe('radarr:1');
  });

  it('rejects an empty snapshot note (400) and a stale fingerprint (409)', async () => {
    const app = await setup({ moveState: moveState() });
    const next = (await app.inject({ method: 'GET', url: '/api/backfill' })).json().next;
    expect((await post(app, '/api/backfill/run', { fingerprint: next.fingerprint, snapshotNote: '   ' })).statusCode).toBe(400);
    expect((await post(app, '/api/moves', { keys: ['radarr:1'], section: 'anime-movies', fingerprint: next.fingerprint })).statusCode).toBe(400);
    const stale = await post(app, '/api/backfill/run', { fingerprint: 'a'.repeat(64), snapshotNote: 'snapshot' });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toEqual({ error: 'Things changed since the preview. Preview again.' });
  });

  it('starts a backfill batch (202) and lists it', async () => {
    const app = await setup({ moveState: moveState() });
    const next = (await app.inject({ method: 'GET', url: '/api/backfill' })).json().next;
    const res = await post(app, '/api/backfill/run', { fingerprint: next.fingerprint, snapshotNote: 'snapshot' });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toMatchObject({ id: 1, status: 'running', mode: 'backfill', keys: ['radarr:1'], snapshotNote: 'snapshot' });
    const list = (await app.inject({ method: 'GET', url: '/api/batches?limit=5' })).json();
    expect(list.batches).toHaveLength(1);
    expect((await app.inject({ method: 'GET', url: '/api/batches/1' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/batches/99' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/batches?limit=0' })).statusCode).toBe(400);
  });

  it('starts a manual move (202) from a mixed preview with only the titles that can move', async () => {
    const app = await setup({ moveState: moveState() });
    const body = { keys: ['radarr:1', 'radarr:404'], section: 'anime-movies' };
    const preview = (await post(app, '/api/moves/preview', body)).json();
    expect(preview).toMatchObject({ movable: 1, blocked: 1 });
    const res = await post(app, '/api/moves', { ...body, fingerprint: preview.fingerprint, snapshotNote: 'snapshot' });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toMatchObject({ mode: 'manual', status: 'running', keys: ['radarr:1'], titles: ['Akira'] });
  });

  it('refuses a move with writes off (400, our sentence)', async () => {
    const app = await setup({ moveState: { ...moveState(), writesOn: { sonarr: false, radarr: false, jellyfin: false, sabnzbd: false } } });
    const body = { keys: ['radarr:1'], section: 'anime-movies' };
    const preview = (await post(app, '/api/moves/preview', body)).json();
    const res = await post(app, '/api/moves', { ...body, fingerprint: preview.fingerprint, snapshotNote: 'snapshot' });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'This batch needs Radarr writes, which are off right now. Nothing was moved.' });
    expect((await app.inject({ method: 'GET', url: '/api/batches?limit=5' })).json().batches).toEqual([]);
  });

  it('answers 400 when acknowledging a batch that is not stopped or failed, 404 when missing', async () => {
    const db = openDb(':memory:');
    db.prepare('INSERT INTO move_batches (id, created_at, finished_at, status, json) VALUES (1, ?, ?, ?, ?)').run('x', 'x', 'done', JSON.stringify({
      id: 1, createdAt: 'x', who: 'James', mode: 'manual', keys: [], titles: [], status: 'done', steps: [], backups: [], snapshotNote: 'n', watch: null, acknowledgedBy: null,
    }));
    const app = await setup({ db, moveState: moveState() });
    const res = await post(app, '/api/batches/1/ack', {});
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'Only a stopped or failed batch needs checking.' });
    expect((await post(app, '/api/batches/9/ack', {})).statusCode).toBe(404);
  });
});

describe('SABnzbd hook route', () => {
  const TOKEN = 'hook-token-0123456789abcdef0123456789';
  const NZO = '7379aba1-3001-4093-b308-a9d2a561e3ea';
  const body = { nzoId: NZO, name: 'Show.S01E02', category: 'shows', dir: '/data3/SABNZBD/complete/shows/Show.S01E02', ppStatus: 0 };
  const auth = (t: string) => ({ ...ACTION, authorization: `Bearer ${t}`, 'content-type': 'application/json' });

  async function hookServer(opts: { token?: string | null; handle?: (r: unknown) => Promise<unknown> } = {}) {
    const calls: unknown[] = [];
    const lines: string[] = [];
    const cfg = opts.token === null ? config : loadConfig({ ...goodEnv(), HOOK_TOKEN: opts.token ?? TOKEN });
    const stream = { write: (l: string) => { lines.push(l); } };
    const app = await buildServer({
      config: cfg, version: '0.1.0', db: {} as never, apply: {} as never, batches: {} as never, lock: createLock(),
      library: {} as never, classification: {} as never,
      jellyfin: { auditUsers: async () => [], countWatchHistory: async () => { throw new Error('unused'); } },
      auth: stubAuth(false),
      posters: { sonarr: { getPoster: jpeg }, radarr: { getPoster: jpeg } },
      hook: {
        handle: async (r) => { calls.push(r); return (opts.handle ? opts.handle(r) : { decision: 'pass' }) as never; },
      },
      fastifyOptions: { logger: { level: 'info', stream } },
    });
    return { app, calls, lines };
  }

  it('hook 401 without token, 401 with wrong token (constant-time compare), 400 on bad body, 200 with token and no session', async () => {
    const { app, calls, lines } = await hookServer();
    const post = (headers: Record<string, string>, payload: unknown) => app.inject({ method: 'POST', url: '/api/hook/sab', headers, payload: JSON.stringify(payload) });
    expect((await post({ ...ACTION, 'content-type': 'application/json' }, body)).statusCode).toBe(401);
    expect((await post(auth('wrong'), body)).statusCode).toBe(401);
    expect((await post(auth(TOKEN.slice(0, -1) + 'X'), body)).statusCode).toBe(401);
    expect((await post({ ...auth(TOKEN), authorization: `Basic ${TOKEN}` }, body)).statusCode).toBe(401);
    expect(calls).toEqual([]);
    for (const bad of [{ ...body, nzoId: '../etc' }, { ...body, ppStatus: 'x' }, { ...body, dir: 'a'.repeat(4097) }, {}]) {
      const res = await post(auth(TOKEN), bad);
      expect(res.statusCode).toBe(400);
    }
    expect(calls).toEqual([]);
    const ok = await post(auth(TOKEN), body);
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ decision: 'pass' });
    expect(calls).toEqual([body]);
    // Needs the action header like every other POST.
    expect((await post({ authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body)).statusCode).toBe(403);
    const log = lines.join('\n');
    expect(log).not.toContain(TOKEN);
    expect(log).toMatch(new RegExp(`"nzoId":"${NZO}".*"decision":"pass"`));
    expect(log).toMatch(/"ms":\d+/);
  });

  it('body over 8 KB → 413', async () => {
    const { app, calls } = await hookServer();
    const res = await app.inject({ method: 'POST', url: '/api/hook/sab', headers: auth(TOKEN), payload: JSON.stringify({ ...body, name: 'n'.repeat(9000) }) });
    expect(res.statusCode).toBe(413);
    expect(calls).toEqual([]);
  });

  it('503 when no hook token is configured', async () => {
    const { app, calls } = await hookServer({ token: null });
    const res = await app.inject({ method: 'POST', url: '/api/hook/sab', headers: auth(TOKEN), payload: JSON.stringify(body) });
    expect(res.statusCode).toBe(503);
    expect(calls).toEqual([]);
  });

  it('PathError → 400 with generic text; other errors → 500 generic; details only in the log', async () => {
    const { PathError } = await import('../src/server/probe');
    let fail: Error = new PathError('Path is outside the configured folders: /secret/place');
    const { app, lines } = await hookServer({ handle: async () => { throw fail; } });
    const post = () => app.inject({ method: 'POST', url: '/api/hook/sab', headers: auth(TOKEN), payload: JSON.stringify(body) });
    const r1 = await post();
    expect(r1.statusCode).toBe(400);
    expect(r1.json()).toEqual({ error: 'bad request' });
    fail = Object.assign(new Error('EXDEV: cross-device link not permitted, rename /data3/x -> /data/y'), { code: 'EXDEV' });
    const r2 = await post();
    expect(r2.statusCode).toBe(500);
    expect(r2.json()).toEqual({ error: 'internal error' });
    expect(r1.body + r2.body).not.toMatch(/secret|data3|EXDEV/);
    expect(lines.join('\n')).toContain('EXDEV');
    expect(lines.join('\n')).not.toContain(TOKEN);
  });

  it('held answer is passed through', async () => {
    const { app } = await hookServer({ handle: async () => ({ decision: 'held', reason: 'subbed', heldPath: '/data3/SABNZBD/held/x/y' }) });
    const res = await app.inject({ method: 'POST', url: '/api/hook/sab', headers: auth(TOKEN), payload: JSON.stringify(body) });
    expect(res.json()).toEqual({ decision: 'held', reason: 'subbed', heldPath: '/data3/SABNZBD/held/x/y' });
  });
});

describe('held copies routes', () => {
  const job = { id: 1, nzoId: '7379aba1-3001-4093-b308-a9d2a561e3ea', status: 'waiting' };
  async function heldServer(allow: boolean, decide?: (id: number, body: unknown) => Promise<unknown>) {
    const calls: Array<{ id: number; body: unknown; who: string }> = [];
    let on = false;
    const app = await buildServer({
      config, version: '0.1.0', db: {} as never, apply: {} as never, batches: {} as never, lock: createLock(),
      library: {} as never, classification: {} as never,
      jellyfin: { auditUsers: async () => [], countWatchHistory: async () => { throw new Error('unused'); } },
      auth: stubAuth(allow),
      posters: { sonarr: { getPoster: jpeg }, radarr: { getPoster: jpeg } },
      held: {
        list: () => [job as never],
        decide: async (id, body, who) => { calls.push({ id, body, who: who.name }); return (decide ? decide(id, body) : job) as never; },
        autoDelete: () => on,
        setAutoDelete: (v) => { on = v; },
      },
    });
    return { app, calls };
  }
  const json = { ...ACTION, 'content-type': 'application/json' };
  const decideBody = { approve: ['/data3/SABNZBD/held/x/a.mkv'], approveAnyway: [], reject: [], blockRelease: false };

  it('POST /api/held/:id/decide needs X-Brigarr and a session', async () => {
    const out = await heldServer(false);
    const noHeader = await out.app.inject({ method: 'POST', url: '/api/held/1/decide', headers: { 'content-type': 'application/json' }, payload: JSON.stringify(decideBody) });
    expect(noHeader.statusCode).toBe(403);
    const noSession = await out.app.inject({ method: 'POST', url: '/api/held/1/decide', headers: json, payload: JSON.stringify(decideBody) });
    expect(noSession.statusCode).toBe(401);
    for (const [method, url] of [['GET', '/api/held'], ['GET', '/api/settings/auto-delete'], ['POST', '/api/settings/auto-delete']] as const) {
      expect((await out.app.inject({ method, url, headers: json, payload: method === 'POST' ? '{"on":true}' : undefined })).statusCode).toBe(401);
    }
    expect(out.calls).toEqual([]);

    const ok = await heldServer(true);
    const signedInNoHeader = await ok.app.inject({ method: 'POST', url: '/api/held/1/decide', headers: { 'content-type': 'application/json' }, payload: JSON.stringify(decideBody) });
    expect(signedInNoHeader.statusCode).toBe(403);
    const res = await ok.app.inject({ method: 'POST', url: '/api/held/1/decide', headers: json, payload: JSON.stringify(decideBody) });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(job);
    expect(ok.calls).toEqual([{ id: 1, body: { ...decideBody, pickMyself: false }, who: 'James' }]);
  });

  it('decide refuses a bad id or body with 400 and passes service errors through', async () => {
    const { app, calls } = await heldServer(true, async () => { throw new BadRequestError(WRITES_OFF); });
    const post = (url: string, payload: unknown) => app.inject({ method: 'POST', url, headers: json, payload: JSON.stringify(payload) });
    expect((await post('/api/held/abc/decide', decideBody)).statusCode).toBe(400);
    expect((await post('/api/held/1/decide', { ...decideBody, approve: 'x' })).statusCode).toBe(400);
    expect((await post('/api/held/1/decide', { ...decideBody, blockRelease: 'yes' })).statusCode).toBe(400);
    expect(calls).toEqual([]);
    const off = await post('/api/held/1/decide', decideBody);
    expect(off.statusCode).toBe(400);
    expect(off.json()).toEqual({ error: WRITES_OFF });
  });

  it('lists held jobs and reads and sets the auto-delete switch', async () => {
    const { app } = await heldServer(true);
    expect((await app.inject({ method: 'GET', url: '/api/held' })).json()).toEqual({ jobs: [job] });
    expect((await app.inject({ method: 'GET', url: '/api/settings/auto-delete' })).json()).toEqual({ on: false });
    expect((await app.inject({ method: 'POST', url: '/api/settings/auto-delete', headers: json, payload: '{"on":"yes"}' })).statusCode).toBe(400);
    const set = await app.inject({ method: 'POST', url: '/api/settings/auto-delete', headers: json, payload: '{"on":true}' });
    expect(set.statusCode).toBe(200);
    expect(set.json()).toEqual({ on: true });
    expect((await app.inject({ method: 'GET', url: '/api/settings/auto-delete' })).json()).toEqual({ on: true });
  });
});

describe('import routes', () => {
  type Call = { fn: string; args: unknown[] };
  async function importServer(allow: boolean, withService = true) {
    const calls: Call[] = [];
    const rec = (fn: string, out: unknown) => async (...args: unknown[]) => { calls.push({ fn, args: args.map((a) => (a && typeof a === 'object' && 'sub' in a ? 'James' : a)) }); return out as never; };
    const app = await buildServer({
      config, version: '0.1.0', db: {} as never, apply: {} as never, batches: {} as never, lock: createLock(),
      library: {} as never, classification: {} as never,
      jellyfin: { auditUsers: async () => [], countWatchHistory: async () => { throw new Error('unused'); } },
      auth: stubAuth(allow),
      posters: { sonarr: { getPoster: jpeg }, radarr: { getPoster: jpeg } },
      ...(withService ? {
        imports: {
          stuck: rec('stuck', []), search: rec('search', []), add: rec('add', { app: 'sonarr', id: 9 }), importFiles: rec('importFiles', undefined),
          importAll: rec('importAll', { imported: [], skipped: [] }),
          sendToHeld: rec('sendToHeld', undefined), remove: rec('remove', undefined), addDownload: rec('addDownload', { nzoId: 'n1' }),
          episodes: rec('episodes', [{ id: 1001, season: 1, episode: 1, absolute: 1, title: 'Pilot' }, { id: 1002, season: 1, episode: 2, absolute: null }]),
          guesses: rec('guesses', [{ path: '/x/a.mkv', season: 1, episodes: [1], episodeIds: [1001] }]),
        },
      } : {}),
    });
    return { app, calls };
  }
  const json = { ...ACTION, 'content-type': 'application/json' };
  const target = { app: 'sonarr', id: 42, files: [{ path: '/data3/SABNZBD/complete/shows/x/a.mkv', episodeIds: [1005] }] };

  function multipart(file: { field?: string; name: string; bytes: Buffer } | null, intended?: string) {
    const b = 'brigarrboundary';
    const parts: Buffer[] = [];
    if (intended !== undefined) parts.push(Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="intended"\r\n\r\n${intended}\r\n`));
    if (file) {
      parts.push(Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="${file.field ?? 'nzb'}"; filename="${file.name}"\r\nContent-Type: application/x-nzb\r\n\r\n`));
      parts.push(file.bytes, Buffer.from('\r\n'));
    }
    parts.push(Buffer.from(`--${b}--\r\n`));
    return { headers: { ...ACTION, 'content-type': `multipart/form-data; boundary=${b}` }, payload: Buffer.concat(parts) };
  }

  it('every import route needs a session, and actions need X-Brigarr', async () => {
    const out = await importServer(false);
    for (const url of ['/api/import', '/api/import/search?term=x', '/api/import/episodes?titleId=42', '/api/import/guesses?key=held:1&titleId=42']) expect((await out.app.inject({ method: 'GET', url })).statusCode).toBe(401);
    const posts: Array<[string, unknown]> = [
      ['/api/import/add', { hit: { app: 'sonarr', tmdbId: null, tvdbId: 1 }, section: null }],
      ['/api/import/files', { key: 'queue:sonarr:7', target }],
      ['/api/import/all', {}],
      ['/api/import/send-to-held', { key: 'queue:sonarr:7' }],
      ['/api/import/remove', { key: 'held:3', search: true }],
      ['/api/import/downloads', { url: 'https://x.test/a.nzb', intended: null }],
    ];
    for (const [url, body] of posts) {
      expect((await out.app.inject({ method: 'POST', url, headers: json, payload: JSON.stringify(body) })).statusCode).toBe(401);
    }
    const ok = await importServer(true);
    for (const [url, body] of posts) {
      expect((await ok.app.inject({ method: 'POST', url, headers: { 'content-type': 'application/json' }, payload: JSON.stringify(body) })).statusCode).toBe(403);
    }
    expect([...out.calls, ...ok.calls]).toEqual([]);
    for (const [url, body] of posts) {
      expect((await ok.app.inject({ method: 'POST', url, headers: json, payload: JSON.stringify(body) })).statusCode).toBe(200);
    }
    expect(ok.calls).toEqual([
      { fn: 'add', args: [{ app: 'sonarr', tmdbId: null, tvdbId: 1 }, null, 'James'] },
      { fn: 'importFiles', args: ['queue:sonarr:7', target, 'James'] },
      { fn: 'importAll', args: ['James'] },
      { fn: 'sendToHeld', args: ['queue:sonarr:7', 'James'] },
      { fn: 'remove', args: ['held:3', { search: true }, 'James'] },
      { fn: 'addDownload', args: [{ url: 'https://x.test/a.nzb' }, null, 'James'] },
    ]);
    expect((await ok.app.inject({ method: 'GET', url: '/api/import/search?term=hellsing' })).json()).toEqual({ hits: [] });
    expect((await ok.app.inject({ method: 'GET', url: '/api/import' })).json()).toEqual({ items: [] });
  });

  it('lists a show\'s episodes and the guesses for a picked show', async () => {
    const { app, calls } = await importServer(true);
    const eps = await app.inject({ method: 'GET', url: '/api/import/episodes?titleId=42' });
    expect(eps.json()).toEqual({ episodes: [{ id: 1001, season: 1, episode: 1, absolute: 1, title: 'Pilot' }, { id: 1002, season: 1, episode: 2, absolute: null, title: null }] });
    const g = await app.inject({ method: 'GET', url: '/api/import/guesses?key=queue:sonarr:7&titleId=42' });
    expect(g.json()).toEqual({ guesses: [{ path: '/x/a.mkv', season: 1, episodes: [1], episodeIds: [1001] }] });
    for (const url of ['/api/import/episodes', '/api/import/episodes?titleId=0', '/api/import/guesses?titleId=42', '/api/import/guesses?key=bad&titleId=42']) {
      expect((await app.inject({ method: 'GET', url })).statusCode).toBe(400);
    }
    expect(calls).toEqual([{ fn: 'episodes', args: [42] }, { fn: 'guesses', args: ['queue:sonarr:7', 42] }]);
  });

  it('refuses bad keys and bodies with 400 and answers 503 without the service', async () => {
    const { app, calls } = await importServer(true);
    const post = (url: string, body: unknown) => app.inject({ method: 'POST', url, headers: json, payload: JSON.stringify(body) });
    expect((await post('/api/import/files', { key: 'queue:lidarr:7', target })).statusCode).toBe(400);
    expect((await post('/api/import/files', { key: 'held:0', target })).statusCode).toBe(400);
    expect((await post('/api/import/files', { key: 'held:1', target: { ...target, id: -1 } })).statusCode).toBe(400);
    expect((await post('/api/import/remove', { key: 'held:1' })).statusCode).toBe(400);
    expect((await post('/api/import/add', { hit: { app: 'sonarr', tmdbId: null, tvdbId: 1 }, section: 'nowhere' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/api/import/search' })).statusCode).toBe(400);
    expect(calls).toEqual([]);
    const none = await importServer(true, false);
    expect((await none.app.inject({ method: 'GET', url: '/api/import' })).statusCode).toBe(503);
  });

  it('takes an .nzb upload and refuses other files and files over 2 MB', async () => {
    const { app, calls } = await importServer(true);
    const nzb = Buffer.from('<?xml version="1.0"?><nzb/>');
    const up = multipart({ name: 'Show.S01E05.nzb', bytes: nzb }, JSON.stringify({ app: 'sonarr', id: 42, files: [] }));
    const res = await app.inject({ method: 'POST', url: '/api/import/downloads', ...up });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ nzoId: 'n1' });
    expect(calls).toHaveLength(1);
    const [src, intended] = calls[0]!.args as [{ nzb: Uint8Array; name: string }, unknown];
    expect(src.name).toBe('Show.S01E05.nzb');
    expect(Buffer.from(src.nzb).equals(nzb)).toBe(true);
    expect(intended).toEqual({ app: 'sonarr', id: 42, files: [] });

    const exe = await app.inject({ method: 'POST', url: '/api/import/downloads', ...multipart({ name: 'evil.exe', bytes: nzb }) });
    expect(exe.statusCode).toBe(400);
    expect(exe.json()).toEqual({ error: 'Only .nzb files can be added.' });
    const big = await app.inject({ method: 'POST', url: '/api/import/downloads', ...multipart({ name: 'big.nzb', bytes: Buffer.alloc(3 * 1024 * 1024, 0x41) }) });
    expect(big.statusCode).toBe(400);
    expect(big.json()).toEqual({ error: 'That file is over 2 MB.' });
    const wrongField = await app.inject({ method: 'POST', url: '/api/import/downloads', ...multipart({ field: 'file', name: 'a.nzb', bytes: nzb }) });
    expect(wrongField.statusCode).toBe(400);
    const badIntended = await app.inject({ method: 'POST', url: '/api/import/downloads', ...multipart({ name: 'a.nzb', bytes: nzb }, '{not json') });
    expect(badIntended.statusCode).toBe(400);
    const noFile = await app.inject({ method: 'POST', url: '/api/import/downloads', ...multipart(null, 'null') });
    expect(noFile.statusCode).toBe(400);
    expect(calls).toHaveLength(1);
  });

  it('passes service refusals through as plain messages', async () => {
    const out = await buildServer({
      config, version: '0.1.0', db: {} as never, apply: {} as never, batches: {} as never, lock: createLock(),
      library: {} as never, classification: {} as never,
      jellyfin: { auditUsers: async () => [], countWatchHistory: async () => { throw new Error('unused'); } },
      auth: stubAuth(true),
      posters: { sonarr: { getPoster: jpeg }, radarr: { getPoster: jpeg } },
      imports: {
        stuck: async () => { throw new Error('/data3/SABNZBD secret path'); }, search: async () => [], add: async () => { throw new BadRequestError('Pick a section'); },
        importFiles: async () => ({ ok: true as const }), importAll: async () => ({ imported: [], skipped: [] }), sendToHeld: async () => {}, remove: async () => {}, addDownload: async () => ({ nzoId: 'n' }),
        episodes: async () => [], guesses: async () => [],
      },
    });
    const add = await out.inject({ method: 'POST', url: '/api/import/add', headers: json, payload: JSON.stringify({ hit: { app: 'sonarr', tmdbId: null, tvdbId: 1 }, section: null }) });
    expect(add.statusCode).toBe(400);
    expect(add.json()).toEqual({ error: 'Pick a section' });
    const list = await out.inject({ method: 'GET', url: '/api/import' });
    expect(list.statusCode).toBe(500);
    expect(list.json()).toEqual({ error: 'internal error' });
  });
});

describe('release routes', () => {
  type Call = { fn: string; args: unknown[] };
  const release = {
    guid: 'g1', indexerId: 3, indexer: 'brigarr-fake-indexer', title: 'Lo.2009.1080p.WEB-DL-BRIGTEST', ageDays: 3, sizeBytes: 2e9,
    quality: 'WEBDL-1080p', languages: ['English'], score: 0, formats: [], releaseGroup: 'BRIGTEST', allowed: true, rejections: [],
  };
  async function releaseServer(allow: boolean, grab?: () => Promise<void>) {
    const calls: Call[] = [];
    const app = await buildServer({
      config, version: '0.1.0', db: {} as never, apply: {} as never, batches: {} as never, lock: createLock(),
      library: {} as never, classification: {} as never,
      jellyfin: { auditUsers: async () => [], countWatchHistory: async () => { throw new Error('unused'); } },
      auth: stubAuth(allow),
      posters: { sonarr: { getPoster: jpeg }, radarr: { getPoster: jpeg } },
      releases: {
        list: async (t) => { calls.push({ fn: 'list', args: [t] }); return [release]; },
        grab: async (t, r, who) => { calls.push({ fn: 'grab', args: [t, r, who.name] }); await grab?.(); },
      },
    });
    return { app, calls };
  }
  const json = { ...ACTION, 'content-type': 'application/json' };
  const grabBody = { target: { app: 'radarr', titleId: 420 }, guid: 'g1', indexerId: 3 };

  it('GET /api/releases needs a session', async () => {
    const out = await releaseServer(false);
    expect((await out.app.inject({ method: 'GET', url: '/api/releases?app=radarr&titleId=420' })).statusCode).toBe(401);
    expect(out.calls).toEqual([]);
    const ok = await releaseServer(true);
    const res = await ok.app.inject({ method: 'GET', url: '/api/releases?app=sonarr&titleId=125&season=&episodeId=9001' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ releases: [release] });
    // An empty season= is "no season", never season 0.
    expect(ok.calls).toEqual([{ fn: 'list', args: [{ app: 'sonarr', titleId: 125, episodeId: 9001 }] }]);
    for (const url of ['/api/releases?app=lidarr&titleId=1', '/api/releases?app=radarr&titleId=0', '/api/releases?app=radarr&titleId=x',
      '/api/releases?app=sonarr&titleId=125', '/api/releases?app=sonarr&titleId=125&season=', '/api/releases?app=radarr&titleId=1&season=1',
      '/api/releases?app=sonarr&titleId=125&season=1&episodeId=9001']) {
      expect((await ok.app.inject({ method: 'GET', url })).statusCode).toBe(400);
    }
    expect(ok.calls).toHaveLength(1);
  });

  it('POST /api/releases/grab needs X-Brigarr', async () => {
    const out = await releaseServer(false);
    expect((await out.app.inject({ method: 'POST', url: '/api/releases/grab', headers: json, payload: JSON.stringify(grabBody) })).statusCode).toBe(401);
    const ok = await releaseServer(true);
    const noHeader = await ok.app.inject({ method: 'POST', url: '/api/releases/grab', headers: { 'content-type': 'application/json' }, payload: JSON.stringify(grabBody) });
    expect(noHeader.statusCode).toBe(403);
    expect([...out.calls, ...ok.calls]).toEqual([]);
    for (const bad of [{ ...grabBody, guid: '' }, { ...grabBody, indexerId: 'x' }, { ...grabBody, target: { app: 'sonarr', titleId: 1 } }]) {
      expect((await ok.app.inject({ method: 'POST', url: '/api/releases/grab', headers: json, payload: JSON.stringify(bad) })).statusCode).toBe(400);
    }
    const res = await ok.app.inject({ method: 'POST', url: '/api/releases/grab', headers: json, payload: JSON.stringify(grabBody) });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    expect(ok.calls).toEqual([{ fn: 'grab', args: [{ app: 'radarr', titleId: 420 }, { guid: 'g1', indexerId: 3, anyway: false }, 'James'] }]);
    await ok.app.inject({ method: 'POST', url: '/api/releases/grab', headers: json, payload: JSON.stringify({ ...grabBody, anyway: true }) });
    expect(ok.calls[1]).toEqual({ fn: 'grab', args: [{ app: 'radarr', titleId: 420 }, { guid: 'g1', indexerId: 3, anyway: true }, 'James'] });

    const refused = await releaseServer(true, async () => { throw new BadRequestError("This release can't be picked"); });
    const r = await refused.app.inject({ method: 'POST', url: '/api/releases/grab', headers: json, payload: JSON.stringify(grabBody) });
    expect(r.statusCode).toBe(400);
    expect(r.json()).toEqual({ error: "This release can't be picked" });
  });

  it('release routes answer 503 without the service', async () => {
    const app = await buildServer({
      config, version: '0.1.0', db: {} as never, apply: {} as never, batches: {} as never, lock: createLock(),
      library: {} as never, classification: {} as never,
      jellyfin: { auditUsers: async () => [], countWatchHistory: async () => { throw new Error('unused'); } },
      auth: stubAuth(true),
      posters: { sonarr: { getPoster: jpeg }, radarr: { getPoster: jpeg } },
    });
    expect((await app.inject({ method: 'GET', url: '/api/releases?app=radarr&titleId=1' })).statusCode).toBe(503);
    expect((await app.inject({ method: 'POST', url: '/api/releases/grab', headers: json, payload: JSON.stringify(grabBody) })).statusCode).toBe(503);
  });
});

describe('problems routes (phase 5)', () => {
  const problem = { id: 3, kind: 'unowned-folder', subject: 'folder:/data/x', state: 'open' };
  async function problemsServer(allow: boolean, over: { fix?: () => Promise<unknown>; del?: () => Promise<unknown> } = {}) {
    const calls: unknown[][] = [];
    const app = await buildServer({
      config, version: '0.1.0', db: {} as never, apply: {} as never, batches: {} as never, lock: createLock(),
      library: {} as never, classification: {} as never,
      jellyfin: { auditUsers: async () => [], countWatchHistory: async () => { throw new Error('unused'); } },
      auth: stubAuth(allow),
      posters: { sonarr: { getPoster: jpeg }, radarr: { getPoster: jpeg } },
      problems: {
        list: (f) => { calls.push(['list', f]); return [problem as never]; },
        latestRun: () => null,
        running: () => false,
        openCount: () => 1,
        run: async (t) => { calls.push(['run', t]); return { id: 1, startedAt: 'a', finishedAt: 'b', trigger: t, counts: {}, skipped: [] }; },
        dismiss: (id, note, who) => { calls.push(['dismiss', id, note, who.name]); return problem as never; },
        undismiss: (id, who) => { calls.push(['undismiss', id, who.name]); return problem as never; },
      },
      problemFixes: {
        preview: async (id, fix, i) => { calls.push(['preview', id, fix, i]); return { problemId: id, fix, fingerprint: 'f', steps: [], touches: [] }; },
        apply: async (id, req, who) => { calls.push(['fix', id, req, who.name]); return (over.fix ? over.fix() : problem) as never; },
        deletePreview: async (id) => { calls.push(['delete-preview', id]); return {} as never; },
        deleteFiles: async (id, req, who) => { calls.push(['delete', id, req, who.name]); return (over.del ? over.del() : problem) as never; },
      },
    });
    return { app, calls };
  }
  const json = { ...ACTION, 'content-type': 'application/json' };

  it('problems routes need a session and X-Brigarr', async () => {
    const out = await problemsServer(false);
    for (const url of ['/api/problems', '/api/problems/3/preview?fix=unlink', '/api/problems/3/delete-preview']) {
      expect((await out.app.inject({ method: 'GET', url })).statusCode).toBe(401);
    }
    for (const url of ['/api/problems/run', '/api/problems/3/dismiss', '/api/problems/3/undismiss', '/api/problems/3/fix', '/api/problems/3/delete-files']) {
      expect((await out.app.inject({ method: 'POST', url, headers: json, payload: '{}' })).statusCode).toBe(401);
    }
    const ok = await problemsServer(true);
    expect((await ok.app.inject({ method: 'POST', url: '/api/problems/run', headers: { 'content-type': 'application/json' }, payload: '{}' })).statusCode).toBe(403);
    expect(out.calls).toEqual([]);
  });

  it('lists, runs, dismisses and previews', async () => {
    const { app, calls } = await problemsServer(true);
    const list = await app.inject({ method: 'GET', url: '/api/problems?state=dismissed' });
    expect(list.json()).toEqual({ problems: [problem], run: null, running: false, openCount: 1 });
    expect((await app.inject({ method: 'GET', url: '/api/problems?state=nope' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/problems/run', headers: json, payload: '{}' })).json().run.trigger).toBe('manual');
    await app.inject({ method: 'POST', url: '/api/problems/3/dismiss', headers: json, payload: JSON.stringify({ note: 'extras' }) });
    await app.inject({ method: 'POST', url: '/api/problems/3/undismiss', headers: json, payload: '{}' });
    await app.inject({ method: 'GET', url: '/api/problems/3/preview?fix=unlink&targetIndex=1' });
    expect(calls).toEqual([['list', 'dismissed'], ['run', 'manual'], ['dismiss', 3, 'extras', 'James'], ['undismiss', 3, 'James'], ['preview', 3, 'unlink', 1]]);
  });

  it('unknown fix id 400', async () => {
    const { app, calls } = await problemsServer(true);
    expect((await app.inject({ method: 'GET', url: '/api/problems/3/preview?fix=delete-all' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/problems/3/fix', headers: json, payload: JSON.stringify({ fix: 'delete-all', fingerprint: 'f' }) })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/problems/x/fix', headers: json, payload: JSON.stringify({ fix: 'unlink', fingerprint: 'f' }) })).statusCode).toBe(400);
    expect(calls).toEqual([]);
  });

  it('fix answers 409 changed', async () => {
    const { app } = await problemsServer(true, { fix: async () => { throw new ConflictError('changed'); } });
    const res = await app.inject({ method: 'POST', url: '/api/problems/3/fix', headers: json, payload: JSON.stringify({ fix: 'unlink', fingerprint: 'f' }) });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'changed' });
  });

  it('delete-files answers 400 on wrong confirm', async () => {
    const { app, calls } = await problemsServer(true, { del: async () => { throw new BadRequestError('Type 1.5 KB to confirm.'); } });
    const res = await app.inject({ method: 'POST', url: '/api/problems/3/delete-files', headers: json, payload: JSON.stringify({ fingerprint: 'f', confirm: 'x' }) });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'Type 1.5 KB to confirm.' });
    expect(calls).toEqual([['delete', 3, { fingerprint: 'f', confirm: 'x' }, 'James']]);
  });

  it('503 when problems are not configured', async () => {
    const app = await buildServer({
      config, version: '0.1.0', db: {} as never, apply: {} as never, batches: {} as never, lock: createLock(),
      library: {} as never, classification: {} as never,
      jellyfin: { auditUsers: async () => [], countWatchHistory: async () => { throw new Error('unused'); } },
      auth: stubAuth(true), posters: { sonarr: { getPoster: jpeg }, radarr: { getPoster: jpeg } },
    });
    expect((await app.inject({ method: 'GET', url: '/api/problems' })).statusCode).toBe(503);
  });
});

describe('requests and downloads routes (phase 6b)', () => {
  async function srv(allow: boolean) {
    const calls: unknown[][] = [];
    const app = await buildServer({
      config, version: '0.1.0', db: {} as never, apply: {} as never, batches: {} as never, lock: createLock(),
      library: {} as never, classification: {} as never,
      jellyfin: { auditUsers: async () => [{ id: 'u-emily', name: 'Emily', isAdmin: false, isDisabled: false, isHidden: true, allLibraries: true, libraries: [], maxParentalRating: null, lastActivity: null }], countWatchHistory: async () => { throw new Error('unused'); } },
      auth: stubAuth(allow), posters: { sonarr: { getPoster: jpeg }, radarr: { getPoster: jpeg } },
      requests: {
        list: (tab) => { calls.push(['list', tab]); return []; },
        decide: async (id, b, who) => { calls.push(['decide', id, b, (who as { name: string }).name]); return { id } as never; },
        settingsFor: () => null,
        saveSettings: (s) => { calls.push(['save', s]); return s; },
        waitingCount: () => 2,
      },
      downloads: { view: async () => ({ sab: [], sonarr: [], radarr: [], held: 1, stuck: 0, errors: [] }) },
    });
    return { app, calls };
  }
  const json = { ...ACTION, 'content-type': 'application/json' };

  it('need a session and X-Brigarr', async () => {
    const out = await srv(false);
    for (const url of ['/api/requests?tab=waiting', '/api/downloads', '/api/people']) expect((await out.app.inject({ method: 'GET', url })).statusCode).toBe(401);
    const ok = await srv(true);
    expect((await ok.app.inject({ method: 'POST', url: '/api/requests/1/decide', headers: { 'content-type': 'application/json' }, payload: '{"approve":true}' })).statusCode).toBe(403);
  });

  it('list, decide and people settings', async () => {
    const { app, calls } = await srv(true);
    expect((await app.inject({ method: 'GET', url: '/api/requests?tab=waiting' })).json()).toEqual({ requests: [], waiting: 2 });
    expect((await app.inject({ method: 'GET', url: '/api/requests?tab=nope' })).statusCode).toBe(400);
    await app.inject({ method: 'POST', url: '/api/requests/4/decide', headers: json, payload: JSON.stringify({ approve: false, reason: 'no' }) });
    expect((await app.inject({ method: 'POST', url: '/api/requests/4/decide', headers: json, payload: JSON.stringify({ approve: true, section: 'nope' }) })).statusCode).toBe(400);
    const people = (await app.inject({ method: 'GET', url: '/api/people' })).json();
    expect(people.people[0]).toEqual({ jellyfinId: 'u-emily', name: 'Emily', autoApprove: false, movieLimit: null, seasonLimit: null });
    await app.inject({ method: 'PUT', url: '/api/people/u-emily/settings', headers: json, payload: JSON.stringify({ jellyfinId: 'u-emily', name: 'Emily', autoApprove: true, movieLimit: null, seasonLimit: null }) });
    expect(calls).toEqual([['list', 'waiting'], ['decide', 4, { approve: false, reason: 'no' }, 'James'], ['save', { jellyfinId: 'u-emily', name: 'Emily', autoApprove: true, movieLimit: null, seasonLimit: null }]]);
  });

  it('downloads answers the view', async () => {
    const { app } = await srv(true);
    expect((await app.inject({ method: 'GET', url: '/api/downloads' })).json()).toMatchObject({ held: 1 });
  });
});

describe('invite routes (phase 6d)', () => {
  async function srv(allow: boolean) {
    const calls: unknown[][] = [];
    const app = await buildServer({
      config, version: '0.1.0', db: {} as never, apply: {} as never, batches: {} as never, lock: createLock(),
      library: {} as never, classification: {} as never,
      jellyfin: { auditUsers: async () => [], countWatchHistory: async () => { throw new Error('unused'); } },
      auth: stubAuth(allow), posters: { sonarr: { getPoster: jpeg }, radarr: { getPoster: jpeg } },
      invites: {
        mode: 'test',
        list: () => [],
        create: async (b) => { calls.push(['create', b]); return { invite: { id: 1 } as never, link: 'https://g/join/abc' }; },
        revoke: (id) => { calls.push(['revoke', id]); if (id === 9) throw new NotFoundError('invite not found'); },
        removeTestAccounts: async () => { calls.push(['remove']); return { removed: 2, failed: 0 }; },
        houseRules: () => 'Be kind.',
        setHouseRules: (t) => { calls.push(['rules', t]); return t; },
      },
    });
    return { app, calls };
  }
  const json = { ...ACTION, 'content-type': 'application/json' };

  it('need sign-in and X-Brigarr', async () => {
    const out = await srv(false);
    for (const url of ['/api/invites', '/api/house-rules']) expect((await out.app.inject({ method: 'GET', url })).statusCode).toBe(401);
    const ok = await srv(true);
    expect((await ok.app.inject({ method: 'POST', url: '/api/invites', headers: { 'content-type': 'application/json' }, payload: '{"kind":"regular"}' })).statusCode).toBe(403);
  });

  it('list, make, revoke, remove test accounts, house rules', async () => {
    const { app, calls } = await srv(true);
    expect((await app.inject({ method: 'GET', url: '/api/invites' })).json()).toEqual({ mode: 'test', invites: [] });
    expect((await app.inject({ method: 'POST', url: '/api/invites', headers: json, payload: '{"kind":"kid","note":"Tv"}' })).json()).toEqual({ invite: { id: 1 }, link: 'https://g/join/abc' });
    expect((await app.inject({ method: 'POST', url: '/api/invites', headers: json, payload: '{"kind":"admin"}' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/invites/3/revoke', headers: json, payload: '{}' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/api/invites/9/revoke', headers: json, payload: '{}' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/api/invites/remove-test-accounts', headers: json, payload: '{}' })).json()).toEqual({ removed: 2, failed: 0 });
    expect((await app.inject({ method: 'GET', url: '/api/house-rules' })).json()).toEqual({ text: 'Be kind.' });
    expect((await app.inject({ method: 'PUT', url: '/api/house-rules', headers: json, payload: '{"text":"New"}' })).json()).toEqual({ text: 'New' });
    expect(calls).toEqual([['create', { kind: 'kid', note: 'Tv', days: 7, uses: 1 }], ['revoke', 3], ['revoke', 9], ['remove'], ['rules', 'New']]);
  });
});

describe('update routes (phase 7a)', () => {
  async function srv(allow: boolean, configured = true) {
    const calls: unknown[][] = [];
    const view = { configured, dryRun: true, checkedAt: null, error: null, freeBytes: 1, rows: [], running: null, brigarr: null };
    const app = await buildServer({
      config, version: '0.1.0', db: {} as never, apply: {} as never, batches: {} as never, lock: createLock(),
      library: {} as never, classification: {} as never,
      jellyfin: { auditUsers: async () => [], countWatchHistory: async () => { throw new Error('unused'); } },
      auth: stubAuth(allow), posters: { sonarr: { getPoster: jpeg }, radarr: { getPoster: jpeg } },
      updates: {
        view: () => view,
        checkNow: async () => { calls.push(['check']); return view; },
        update: async (s, who) => { calls.push(['update', s, (who as { name: string }).name]); return { id: 'j1' } as never; },
        updateAll: async () => { calls.push(['all']); return { queued: ['sonarr'] }; },
        rollback: async (s, r) => { calls.push(['rollback', s, r]); return { id: 'j2' } as never; },
        job: async (id) => ({ id }) as never,
      },
    });
    return { app, calls };
  }
  const json = { ...ACTION, 'content-type': 'application/json' };
  it('need sign-in and X-Brigarr', async () => {
    const out = await srv(false);
    expect((await out.app.inject({ method: 'GET', url: '/api/updates' })).statusCode).toBe(401);
    const ok = await srv(true);
    expect((await ok.app.inject({ method: 'POST', url: '/api/updates/check', headers: { 'content-type': 'application/json' }, payload: '{}' })).statusCode).toBe(403);
  });
  it('view, check, update, all, rollback, job', async () => {
    const { app, calls } = await srv(true);
    expect((await app.inject({ method: 'GET', url: '/api/updates' })).json()).toMatchObject({ configured: true, dryRun: true });
    await app.inject({ method: 'POST', url: '/api/updates/check', headers: json, payload: '{}' });
    expect((await app.inject({ method: 'POST', url: '/api/updates/sonarr/update', headers: json, payload: '{}' })).json()).toEqual({ id: 'j1' });
    expect((await app.inject({ method: 'POST', url: '/api/updates/all', headers: json, payload: '{}' })).json()).toEqual({ queued: ['sonarr'] });
    await app.inject({ method: 'POST', url: '/api/updates/sonarr/rollback', headers: json, payload: '{"restoreConfig":true}' });
    expect((await app.inject({ method: 'GET', url: '/api/updates/jobs/j1' })).json()).toEqual({ id: 'j1' });
    expect((await app.inject({ method: 'POST', url: '/api/updates/..%2Fx/update', headers: json, payload: '{}' })).statusCode).toBe(400);
    expect(calls).toEqual([['check'], ['update', 'sonarr', 'James'], ['all'], ['rollback', 'sonarr', true]]);
  });
  it('not set up → actions 503', async () => {
    const { app } = await srv(true, false);
    expect((await app.inject({ method: 'POST', url: '/api/updates/sonarr/update', headers: json, payload: '{}' })).statusCode).toBe(503);
  });
});

describe('discord settings routes (phase 7b)', () => {
  async function srv(allow: boolean, withDiscord = true) {
    const calls: unknown[][] = [];
    let switches: Record<string, boolean> = { held: true, review: true };
    const status = () => ({ mode: 'bot' as const, connected: true, lastError: null, switches });
    const app = await buildServer({
      config, version: '0.1.0', db: {} as never, apply: {} as never, batches: {} as never, lock: createLock(),
      library: {} as never, classification: {} as never,
      jellyfin: { auditUsers: async () => [], countWatchHistory: async () => { throw new Error('unused'); } },
      auth: stubAuth(allow), posters: { sonarr: { getPoster: jpeg }, radarr: { getPoster: jpeg } },
      ...(withDiscord ? { discord: { status, setSwitch: (kind: string, on: boolean, who: { name: string }) => { calls.push([kind, on, who.name]); switches = { ...switches, [kind]: on }; return status(); } } } : {}),
    });
    return { app, calls };
  }
  const json = { ...ACTION, 'content-type': 'application/json' };
  it('switch needs admin and a known kind', async () => {
    const out = await srv(false);
    expect((await out.app.inject({ method: 'GET', url: '/api/settings/discord' })).statusCode).toBe(401);
    const { app, calls } = await srv(true);
    expect((await app.inject({ method: 'GET', url: '/api/settings/discord' })).json()).toMatchObject({ mode: 'bot', connected: true });
    expect((await app.inject({ method: 'POST', url: '/api/settings/discord/switch', headers: { 'content-type': 'application/json' }, payload: '{"kind":"held","on":false}' })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/api/settings/discord/switch', headers: json, payload: '{"kind":"pigeons","on":false}' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/settings/discord/switch', headers: json, payload: '{"kind":"held","on":false}' })).json().switches.held).toBe(false);
    expect(calls).toEqual([['held', false, 'James']]);
  });
  it('without Discord: status says off, switch 503', async () => {
    const { app } = await srv(true, false);
    expect((await app.inject({ method: 'GET', url: '/api/settings/discord' })).json()).toEqual({ mode: 'off', connected: false, lastError: null, switches: {} });
    expect((await app.inject({ method: 'POST', url: '/api/settings/discord/switch', headers: json, payload: '{"kind":"held","on":false}' })).statusCode).toBe(503);
  });
});

describe('settings routes (phase 8c)', () => {
  async function srv(allow: boolean, settings?: Record<string, unknown>) {
    const app = await buildServer({
      config, version: '0.1.0', db: {} as never, apply: {} as never, batches: {} as never, lock: createLock(),
      library: {} as never, classification: {} as never,
      jellyfin: { auditUsers: async () => [], countWatchHistory: async () => { throw new Error('unused'); } },
      auth: stubAuth(allow), posters: { sonarr: { getPoster: jpeg }, radarr: { getPoster: jpeg } },
      ...(settings ? { settings: settings as never } : {}),
    });
    return app;
  }
  const json = { ...ACTION, 'content-type': 'application/json' };
  const edit = { kind: 'indexer', op: 'remove', id: 2 };

  it('needs admin; not set up answers 503', async () => {
    expect((await (await srv(false)).inject({ method: 'GET', url: '/api/settings/indexers' })).statusCode).toBe(401);
    const app = await srv(true);
    expect((await app.inject({ method: 'GET', url: '/api/settings/indexers' })).statusCode).toBe(503);
    expect((await app.inject({ method: 'POST', url: '/api/settings/preview', headers: json, payload: JSON.stringify(edit) })).statusCode).toBe(503);
  });

  it('refuses bad edits and tests before calling anything', async () => {
    const calls: string[] = [];
    const app = await srv(true, { preview: async () => { calls.push('preview'); return {}; }, test: async () => { calls.push('test'); return { ok: true }; } });
    expect((await app.inject({ method: 'POST', url: '/api/settings/preview', headers: json, payload: '{"kind":"indexer","op":"explode","id":2}' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/settings/test', headers: json, payload: JSON.stringify({ target: 'server', input: { host: 'bad host; rm', port: 563, ssl: true, username: '', connections: 1, priority: 1, enabled: true } }) })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/settings/apply', headers: json, payload: JSON.stringify({ edit, fingerprint: 'short' }) })).statusCode).toBe(400);
    expect(calls).toEqual([]);
  });

  it('preview, apply (202) and test pass the edit through; an unreachable Prowlarr is 502 in our words', async () => {
    const seen: unknown[] = [];
    const app = await srv(true, {
      preview: async (e: unknown) => { seen.push(['preview', e]); return { kind: 'indexers', changes: [] }; },
      apply: async (e: unknown, fp: string, who: { name: string }) => { seen.push(['apply', e, fp, who.name]); return { id: 5 }; },
      test: async (t: string) => { seen.push(['test', t]); return { ok: false, message: 'Invalid API Key' }; },
      indexers: async () => { throw new ClientError('prowlarr', 'unreachable'); },
    });
    expect((await app.inject({ method: 'POST', url: '/api/settings/preview', headers: json, payload: JSON.stringify(edit) })).json()).toMatchObject({ kind: 'indexers' });
    const applied = await app.inject({ method: 'POST', url: '/api/settings/apply', headers: json, payload: JSON.stringify({ edit, fingerprint: 'f'.repeat(64) }) });
    expect(applied.statusCode).toBe(202);
    expect(applied.json()).toEqual({ id: 5 });
    expect((await app.inject({ method: 'POST', url: '/api/settings/test', headers: json, payload: JSON.stringify({ target: 'indexer', input: { definition: 'Newznab', name: 'N', enabled: true, values: { apiKey: 'k' } } }) })).json()).toEqual({ ok: false, message: 'Invalid API Key' });
    const down = await app.inject({ method: 'GET', url: '/api/settings/indexers' });
    expect(down.statusCode).toBe(502);
    expect(down.json()).toEqual({ error: 'Prowlarr: unreachable' });
    expect(seen.map((s) => (s as unknown[])[0])).toEqual(['preview', 'apply', 'test']);
  });
});
