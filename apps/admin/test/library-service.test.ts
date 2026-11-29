import { describe, expect, it } from 'vitest';
import { ClientError, toRadarrItem, toSonarrItem, type Mapped } from '@brigarr/clients';
import type { LibraryItem } from '@brigarr/contracts';
import series from '../../../packages/clients/test/fixtures/sonarr-series.json';
import movies from '../../../packages/clients/test/fixtures/radarr-movies.json';
import { openDb } from '../src/server/db';
import { createLibraryService, nextRefreshDelayMs } from '../src/server/library-service';
import { createClassificationService } from '../src/server/classification-service';
import { sixTitles } from './helpers';

const shows: LibraryItem[] = series.map(toSonarrItem);
const films: LibraryItem[] = movies.map(toRadarrItem);

type Fetch = () => Promise<LibraryItem[] | Mapped>;
const asMapped = (r: LibraryItem[] | Mapped): Mapped => (Array.isArray(r) ? { items: r, skipped: 0 } : r);

function setup(opts: { sonarr?: Fetch; radarr?: Fetch } = {}) {
  const sonarr = opts.sonarr ?? (async () => shows);
  const radarr = opts.radarr ?? (async () => films);
  const fakes = {
    sonarr: { getSeries: async () => asMapped(await sonarr()) },
    radarr: { getMovies: async () => asMapped(await radarr()) },
  };
  const service = createLibraryService({ ...fakes, db: openDb(':memory:'), now: () => new Date('2026-11-22T12:00:00Z') });
  return { service, fakes };
}

const titles = (items: LibraryItem[]) => items.map((i) => i.title);

describe('library service', () => {
  it('lists both apps sorted by sort title', async () => {
    const { service } = setup();
    await service.refresh();
    const page = service.query({ limit: 60, offset: 0 });
    expect(page.total).toBe(8);
    expect(titles(page.items).slice(0, 3)).toEqual(['Akira', "Bob's Burgers", 'Future Movie']);
  });

  it('filters by section, drive and kind', async () => {
    const { service } = setup();
    await service.refresh();
    expect(titles(service.query({ section: 'anime', limit: 60, offset: 0 }).items).sort()).toEqual(
      ['Spirited Away', 'The Ghost in the Shell'],
    );
    expect(titles(service.query({ drive: 'data3', kind: 'movie', limit: 60, offset: 0 }).items)).toEqual(
      ['Future Movie', "Kiki's Delivery Service"],
    );
  });

  it('finds Kiki\'s with or without the apostrophe, any case', async () => {
    const { service } = setup();
    await service.refresh();
    for (const search of ['kikis', "KIKI'S", 'delivery kiki']) {
      expect(titles(service.query({ search, limit: 60, offset: 0 }).items)).toEqual(["Kiki's Delivery Service"]);
    }
  });

  it('finds hyphenated titles however the hyphen is typed', async () => {
    const spidey = { ...films[0]!, key: 'radarr:77', sourceId: 77, title: 'Spider-Man: Homecoming', sortTitle: 'spiderman homecoming' };
    const { service } = setup({ radarr: async () => [...films, spidey] });
    await service.refresh();
    for (const search of ['spiderman', 'Spider-Man', 'spider man', 'spiderman homecoming', 'SPIDER-MAN homecoming']) {
      expect(titles(service.query({ search, limit: 60, offset: 0 }).items)).toEqual(['Spider-Man: Homecoming']);
    }
  });

  it('finds accented titles without the accent', async () => {
    const pokemon = { ...films[0]!, key: 'radarr:99', sourceId: 99, title: 'Pokémon: The First Movie', sortTitle: 'pokemon first movie' };
    const { service } = setup({ radarr: async () => [...films, pokemon] });
    await service.refresh();
    expect(titles(service.query({ search: 'pokemon', limit: 60, offset: 0 }).items)).toEqual(['Pokémon: The First Movie']);
  });

  it('keeps the last good Sonarr titles when Sonarr goes down', async () => {
    let sonarrUp = true;
    const { service } = setup({
      sonarr: async () => {
        if (!sonarrUp) throw new ClientError('sonarr', 'unreachable');
        return shows;
      },
    });
    await service.refresh();
    sonarrUp = false;
    const sources = await service.refresh();
    const page = service.query({ limit: 60, offset: 0 });
    expect(page.total).toBe(8);
    expect(sources.find((s) => s.app === 'sonarr')).toMatchObject({ ok: false, message: 'sonarr: unreachable' });
    expect(page.sources.find((s) => s.app === 'radarr')).toMatchObject({ ok: true, message: null });
    expect(page.sources.find((s) => s.app === 'sonarr')?.refreshedAt).toBe('2026-11-22T12:00:00.000Z');
  });

  it('shows Radarr alone when Sonarr has never worked', async () => {
    const { service } = setup({ sonarr: async () => { throw new ClientError('sonarr', 'HTTP 401', 401); } });
    await expect(service.refresh()).resolves.toBeDefined();
    const page = service.query({ limit: 60, offset: 0 });
    expect(page.total).toBe(4);
    expect(page.sources.find((s) => s.app === 'sonarr')).toMatchObject({ ok: false, message: 'sonarr: HTTP 401', refreshedAt: null });
  });

  it('never leaks a non-ClientError message', async () => {
    const { service } = setup({ sonarr: async () => { throw new Error('boom apikey=secret'); } });
    const sources = await service.refresh();
    expect(sources.find((s) => s.app === 'sonarr')?.message).toBe('sonarr: unexpected error');
  });

  it('sorts a title with no year after the same title with a year', async () => {
    const a = { ...films[2]!, key: 'radarr:50', sourceId: 50, title: 'Akira', year: null };
    const { service } = setup({ radarr: async () => [a, ...films] });
    await service.refresh();
    const akiras = service.query({ search: 'akira', limit: 60, offset: 0 }).items;
    expect(akiras.map((i) => i.year)).toEqual([1988, null]);
  });

  it('pages results', async () => {
    const { service } = setup();
    await service.refresh();
    const page = service.query({ limit: 3, offset: 3 });
    expect(page.items).toHaveLength(3);
    expect(page.total).toBe(8);
  });

  it('counts skipped bad records without failing the app', async () => {
    const { service } = setup({ radarr: async () => ({ items: films, skipped: 1 }) });
    const sources = await service.refresh();
    expect(sources.find((x) => x.app === 'radarr')).toMatchObject({ ok: true, skipped: 1 });
    expect(sources.find((x) => x.app === 'sonarr')).toMatchObject({ ok: true, skipped: 0 });
    expect(service.query({ limit: 60, offset: 0 }).total).toBe(8);
  });
});

describe('nextRefreshDelayMs', () => {
  const ok = { ok: true, message: null, refreshedAt: 'x', skipped: 0 };
  it('waits the normal interval when both apps answered', () => {
    expect(nextRefreshDelayMs([{ app: 'sonarr', ...ok }, { app: 'radarr', ...ok }], 15)).toBe(15 * 60_000);
  });
  it('retries after 30 seconds when an app failed (e.g. still starting)', () => {
    expect(nextRefreshDelayMs([{ app: 'sonarr', ok: false, message: 'sonarr: unreachable', refreshedAt: null, skipped: 0 }, { app: 'radarr', ...ok }], 15)).toBe(30_000);
  });
  it('retries soon when the refresh itself crashed (no status at all)', () => {
    expect(nextRefreshDelayMs([], 15)).toBe(30_000);
  });
});

describe('library with classifications', () => {
  async function classified(run = true) {
    const db = openDb(':memory:');
    const items = sixTitles();
    const classification = createClassificationService({
      db,
      facts: { gather: async (list) => ({ facts: new Map(list.map((i) => [i.key, { tmdb: null, audioLanguages: null }])), tmdb: { enabled: false, ok: true, message: null } }) },
    });
    const library = createLibraryService({
      sonarr: { getSeries: async () => ({ items: items.filter((i) => i.kind === 'show'), skipped: 1 }) },
      radarr: { getMovies: async () => ({ items: items.filter((i) => i.kind === 'movie'), skipped: 0 }) },
      db,
      classifications: classification,
    });
    await library.refresh();
    if (run) await classification.run(library.allItems().items, library.allItems().skipped);
    return library;
  }
  const q = { limit: 60, offset: 0 } as const;

  it('lists every title and the skipped count for classification', async () => {
    const library = await classified(false);
    expect(library.allItems().items).toHaveLength(6);
    expect(library.allItems().skipped).toBe(1);
  });

  it('filters by proposed section, review and tag', async () => {
    const library = await classified();
    expect(titles(library.query({ ...q, target: 'kids-shows' }).items)).toEqual(['Bluey']);
    expect(titles(library.query({ ...q, review: '1' }).items)).toEqual(['The Simpsons']);
    expect(titles(library.query({ ...q, tag: 'anime' }).items).sort()).toEqual(['Ghost in the Shell', 'Spirited Away']);
    expect(library.query(q).items.every((r) => r.classification !== null)).toBe(true);
  });

  it('shows rows without a classification before the first run', async () => {
    const library = await classified(false);
    expect(library.query(q).items.every((r) => r.classification === null)).toBe(true);
    expect(library.query({ ...q, target: 'shows' }).total).toBe(0);
  });
});
