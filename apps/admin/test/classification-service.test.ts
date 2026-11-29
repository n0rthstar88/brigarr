import type { ClassificationReport, ClassifyFacts, LibraryItem } from '@brigarr/contracts';
import { describe, expect, it } from 'vitest';
import { BadRequestError, NotFoundError, createClassificationService } from '../src/server/classification-service';
import { openDb } from '../src/server/db';
import { james, makeItem, sixTitles } from './helpers';

const OK_TMDB: ClassificationReport['tmdb'] = { enabled: true, ok: true, message: null };

function setup(tmdb: ClassificationReport['tmdb'] = OK_TMDB) {
  const db = openDb(':memory:');
  const gather = async (items: LibraryItem[]) => ({
    facts: new Map<string, ClassifyFacts>(items.map((i) => [i.key, { tmdb: null, audioLanguages: null }])),
    tmdb,
  });
  const service = createClassificationService({ db, facts: { gather }, now: () => new Date('2026-11-22T12:00:00Z') });
  return { db, service };
}

describe('classification service', () => {
  it('reports how many titles need review and what would move', async () => {
    const { service } = setup();
    const report = await service.run(sixTitles(), 0);
    expect(report).toMatchObject({ ranAt: '2026-11-22T12:00:00.000Z', total: 6, needsReview: 1, noReview: 5, pinned: 0, meetsTarget: false });
    expect(report.noReviewShare).toBeCloseTo(5 / 6);
    expect(report.moves).toContainEqual({ from: 'anime', to: 'kids-movies', count: 1 });
    expect(report.moves).toContainEqual({ from: 'anime', to: 'anime-movies', count: 1 });
    expect(report.moves).toHaveLength(2);
    expect(report.byReason['unrated-kidish']).toBe(1);
    expect(report.bySection['kids-shows']).toBe(1);
  });

  it('pins a title and logs who did it', async () => {
    const { service } = setup();
    await service.run(sixTitles(), 0);
    const c = service.pin('sonarr:2', 'kids-shows', james);
    expect(c.section).toBe('kids-shows');
    expect(service.report().needsReview).toBe(0);
    expect(service.changeLog(10)[0]).toMatchObject({
      who: 'James', action: 'pin', target: 'tvdb:71663', key: 'sonarr:2',
      before: { pinned: null, suggested: 'shows' }, after: { pinned: 'kids-shows' },
    });
  });

  it('pinStable pins a title before it has a classification row, and the next run uses it', async () => {
    const { service } = setup();
    // The Simpsons (tvdb:71663) needs review; pinned before the title is classified (a title just added on Import).
    service.pinStable('tvdb:71663', 'kids-shows', james);
    expect(service.changeLog(10)[0]).toMatchObject({ who: 'James', action: 'pin', target: 'tvdb:71663', before: { pinned: null }, after: { pinned: 'kids-shows' } });
    await service.run(sixTitles(), 0);
    expect(service.all().get('sonarr:2')).toMatchObject({ section: 'kids-shows', pinned: 'kids-shows' });
  });

  it('counts a pin that overrules a confident result as a correction', async () => {
    const { service } = setup();
    await service.run(sixTitles(), 0);
    service.pin('sonarr:1', 'kids-shows', james);
    expect(service.report().corrections).toBe(1);
  });

  it('refuses a section of the wrong kind and an unknown title', async () => {
    const { service } = setup();
    await service.run(sixTitles(), 0);
    expect(() => service.pin('radarr:1', 'shows', james)).toThrow(BadRequestError);
    expect(() => service.pin('radarr:1', 'shows', james)).toThrow("section doesn't fit a movie");
    expect(() => service.pin('sonarr:1', 'movies', james)).toThrow("section doesn't fit a show");
    expect(() => service.pin('radarr:999', 'movies', james)).toThrow(NotFoundError);
    expect(() => service.unpin('radarr:999', james)).toThrow(NotFoundError);
  });

  it('unpins, and does nothing for a title that is not pinned', async () => {
    const { service } = setup();
    await service.run(sixTitles(), 0);
    service.unpin('sonarr:3', james);
    expect(service.changeLog(10)).toHaveLength(0);
    service.pin('sonarr:2', 'kids-shows', james);
    const back = service.unpin('sonarr:2', james);
    expect(back.section).toBeNull();
    expect(service.changeLog(10).map((e) => e.action)).toEqual(['unpin', 'pin']);
  });

  it('the Review change log lists pin decisions only, not apply, batch or layout rows', async () => {
    const { service, db } = setup();
    await service.run(sixTitles(), 0);
    service.pin('sonarr:2', 'kids-shows', james);
    const add = db.prepare('INSERT INTO change_log (at, who_sub, who_name, action, target, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const [action, target] of [['apply:add-root', 'sonarr:add-root:/x'], ['batch:move', 'batch:1'], ['layout', 'layout'], ['batch:recover', 'batch:2']]) {
      add.run('2026-11-23T00:00:00Z', 'u1', 'James', action, target, null, '{}');
    }
    expect(service.changeLog(10).map((e) => e.action)).toEqual(['pin']);
    expect(service.changeLog(1).map((e) => e.action)).toEqual(['pin']);
  });

  it('keeps pins when the copies are rebuilt with new ids, and lists orphan pins (RF 4)', async () => {
    const { service } = setup();
    await service.run(sixTitles(), 0);
    service.pin('sonarr:2', 'kids-shows', james);
    await service.run(sixTitles(50), 0);
    expect(service.all().get('sonarr:52')?.section).toBe('kids-shows');
    const withoutSimpsons = sixTitles(50).filter((i) => i.title !== 'The Simpsons');
    const report = await service.run(withoutSimpsons, 0);
    expect(report.orphanPins).toEqual([{ stableId: 'tvdb:71663', section: 'kids-shows' }]);
  });

  it('skips one title with bad data instead of failing the run (RF 2)', async () => {
    const { service } = setup();
    const bad = makeItem({ sourceId: 77, genres: [null as unknown as string] });
    const report = await service.run([...sixTitles(), bad], 0);
    expect(report.total).toBe(6);
    expect(report.skipped).toBe(1);
  });

  it('classifies a phase 1 cached title that has no keywords field', async () => {
    const { service } = setup();
    const { keywords: _k, audioLanguages: _a, ...old } = makeItem({ sourceId: 78, certification: 'R' });
    const report = await service.run([...sixTitles(), old as unknown as LibraryItem], 0);
    expect(report.total).toBe(7);
    expect(service.all().get('radarr:78')?.section).toBe('movies');
  });

  it('reports skipped bad records (RF 2)', async () => {
    const { service } = setup();
    await service.run(sixTitles(), 2);
    expect(service.report().skipped).toBe(2);
  });

  it('carries the TMDB status and classifies movies the same without TMDB (RF 3)', async () => {
    const off = setup({ enabled: true, ok: false, message: 'TMDB unreachable' });
    const on = setup();
    const a = await off.service.run(sixTitles(), 0);
    await on.service.run(sixTitles(), 0);
    expect(a.tmdb).toEqual({ enabled: true, ok: false, message: 'TMDB unreachable' });
    for (const key of ['radarr:1', 'radarr:2', 'radarr:3']) {
      expect(off.service.all().get(key)?.section).toBe(on.service.all().get(key)?.section);
    }
  });

  it('has an empty report before the first run', () => {
    const { service } = setup();
    expect(service.report()).toMatchObject({ ranAt: null, total: 0, noReviewShare: 0, meetsTarget: false, orphanPins: [] });
  });

  it('runs one classification at a time', async () => {
    const db = openDb(':memory:');
    let calls = 0;
    const gather = async (items: LibraryItem[]) => {
      calls++;
      await new Promise((r) => setTimeout(r, 10));
      return { facts: new Map<string, ClassifyFacts>(items.map((i) => [i.key, { tmdb: null, audioLanguages: null }])), tmdb: OK_TMDB };
    };
    const service = createClassificationService({ db, facts: { gather } });
    const [a, b] = await Promise.all([service.run(sixTitles(), 0), service.run(sixTitles(), 0)]);
    expect(calls).toBe(1);
    expect(a.total).toBe(6);
    expect(b.total).toBe(6);
    await service.run(sixTitles(), 0);
    expect(calls).toBe(2);
  });
});
