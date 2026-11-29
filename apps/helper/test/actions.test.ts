import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { HelperError, isMetadataName, mkdirSection, removeMetadata } from '../src/actions';

let base: string;
let root: string;
let backups: string;
const now = new Date('2026-11-25T12:00:00Z');

function file(rel: string, body = 'x'): string {
  const p = join(root, rel);
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, body);
  return p;
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'helper-'));
  root = join(base, 'data', 'Media-Server');
  backups = join(base, 'backups');
  mkdirSync(root, { recursive: true });
  mkdirSync(backups);
});

describe('isMetadataName', () => {
  it.each(['tvshow.nfo', 'S01E01.nfo', 'movie.nfo', 'season01-poster.jpg', 'season-specials-banner.png', 'fanart.jpg', 'poster.png', 'Movie (2001)-thumb.jpg'])(
    'accepts %s', (n) => expect(isMetadataName(n)).toBe(true));
  it.each(['Movie.mkv', 'Movie.en.srt', 'notes.txt', 'a.nfo.mkv', 'movie.srt', 'x.ass', 'clip.mp4', 'a.rmvb', 'b.mk3d', 'c.m2v', 'd.ogm', 'e.mka', 'f.smi', 'g.ttml', 'h.flac'])(
    'refuses %s', (n) => expect(isMetadataName(n)).toBe(false));
});

describe('removeMetadata', () => {
  it('removes tvshow.nfo and episode -thumb.jpg after backing them up', async () => {
    const a = file('Anime/Spirited Away (2001)/tvshow.nfo', 'nfo');
    const b = file('Anime/Spirited Away (2001)/Season 1/x - S01E01-thumb.jpg', 'jpg');
    const keep = file('Anime/Spirited Away (2001)/Spirited Away.mkv');
    const r = await removeMetadata([a, b], [root], backups, { dryRun: false, now });
    expect(r.removed).toEqual([a, b]);
    expect(existsSync(a)).toBe(false);
    expect(existsSync(b)).toBe(false);
    expect(existsSync(keep)).toBe(true);
    expect(readFileSync(join(backups, '2026-11-25', a.slice(1)), 'utf8')).toBe('nfo');
    expect(r.backedUp).toHaveLength(2);
  });

  it('refuses ..', async () => {
    file('Anime/x/tvshow.nfo');
    await expect(removeMetadata([join(root, 'Anime/x/../../../etc/tvshow.nfo')], [root], backups, { dryRun: false, now }))
      .rejects.toBeInstanceOf(HelperError);
  });

  it('refuses symlink out', async () => {
    const outside = join(base, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'tvshow.nfo'), 'secret');
    mkdirSync(join(root, 'Anime'), { recursive: true });
    symlinkSync(join(outside, 'tvshow.nfo'), join(root, 'Anime', 'tvshow.nfo'));
    symlinkSync(outside, join(root, 'Anime', 'linked'));
    await expect(removeMetadata([join(root, 'Anime', 'tvshow.nfo')], [root], backups, { dryRun: false, now })).rejects.toBeInstanceOf(HelperError);
    await expect(removeMetadata([join(root, 'Anime', 'linked', 'tvshow.nfo')], [root], backups, { dryRun: false, now })).rejects.toBeInstanceOf(HelperError);
    expect(existsSync(join(outside, 'tvshow.nfo'))).toBe(true);
  });

  it('refuses video even if name matches', async () => {
    const v = file('Anime/x/a.nfo.mkv');
    const s = file('Anime/x/movie.srt');
    await expect(removeMetadata([v], [root], backups, { dryRun: false, now })).rejects.toBeInstanceOf(HelperError);
    await expect(removeMetadata([s], [root], backups, { dryRun: false, now })).rejects.toBeInstanceOf(HelperError);
    expect(existsSync(v) && existsSync(s)).toBe(true);
  });

  it('refuses a path on an unlisted root', async () => {
    const other = join(base, 'data2', 'Media-Server', 'Anime', 'x');
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, 'tvshow.nfo'), 'x');
    await expect(removeMetadata([join(other, 'tvshow.nfo')], [root], backups, { dryRun: false, now })).rejects.toBeInstanceOf(HelperError);
  });

  it('one bad path refuses all', async () => {
    const good = file('Anime/x/tvshow.nfo');
    const bad = file('Anime/x/x.mkv');
    await expect(removeMetadata([good, bad], [root], backups, { dryRun: false, now })).rejects.toBeInstanceOf(HelperError);
    expect(existsSync(good)).toBe(true);
  });

  it('refuses relative paths and more than 200 paths', async () => {
    await expect(removeMetadata(['Anime/x/tvshow.nfo'], [root], backups, { dryRun: false, now })).rejects.toBeInstanceOf(HelperError);
    const many = Array.from({ length: 201 }, (_, i) => file(`Anime/x/e${i}.nfo`));
    await expect(removeMetadata(many, [root], backups, { dryRun: false, now })).rejects.toBeInstanceOf(HelperError);
  });

  it('dry run removes nothing', async () => {
    const a = file('Anime/x/tvshow.nfo');
    const r = await removeMetadata([a], [root], backups, { dryRun: true, now });
    expect(r).toEqual({ removed: [a], backedUp: [], dryRun: true });
    expect(existsSync(a)).toBe(true);
  });
});

describe('extrafanart', () => {
  it('only images inside extrafanart', async () => {
    const img = file('Anime/x/extrafanart/fanart1.jpg');
    const vid = file('Anime/x/extrafanart/clip.rmvb');
    const txt = file('Anime/x/extrafanart/notes.txt');
    await expect(removeMetadata([vid], [root], backups, { dryRun: false, now })).rejects.toBeInstanceOf(HelperError);
    await expect(removeMetadata([txt], [root], backups, { dryRun: false, now })).rejects.toBeInstanceOf(HelperError);
    expect((await removeMetadata([img], [root], backups, { dryRun: false, now })).removed).toEqual([img]);
  });
});

describe('mkdirSection', () => {
  it('creates a section or title folder, refuses depth 4, a missing parent and outside roots', async () => {
    mkdirSync(join(root, 'Kids'), { recursive: true });
    const sec = await mkdirSection(join(root, 'Kids', 'Movies'), [root], { dryRun: false });
    expect(sec).toEqual({ path: join(root, 'Kids', 'Movies'), created: true, dryRun: false });
    const title = await mkdirSection(join(root, 'Kids', 'Movies', 'Bluey (2018)'), [root], { dryRun: false });
    expect(title.created).toBe(true);
    expect((await mkdirSection(join(root, 'Kids', 'Movies'), [root], { dryRun: false })).created).toBe(false);
    await expect(mkdirSection(join(root, 'Kids', 'Movies', 'Bluey (2018)', 'Season 1'), [root], { dryRun: false })).rejects.toBeInstanceOf(HelperError);
    await expect(mkdirSection(join(root, 'Nope', 'Deeper'), [root], { dryRun: false })).rejects.toBeInstanceOf(HelperError);
    await expect(mkdirSection(join(base, 'elsewhere'), [root], { dryRun: false })).rejects.toBeInstanceOf(HelperError);
    await expect(mkdirSection(root, [root], { dryRun: false })).rejects.toBeInstanceOf(HelperError);
  });

  it('dry run creates nothing', async () => {
    const r = await mkdirSection(join(root, 'Anime Movies'), [root], { dryRun: true });
    expect(r).toEqual({ path: join(root, 'Anime Movies'), created: true, dryRun: true });
    expect(existsSync(join(root, 'Anime Movies'))).toBe(false);
  });
});
