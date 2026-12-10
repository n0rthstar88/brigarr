import { describe, expect, it, vi } from 'vitest';
import { ClientError, type EpisodeRow, type QueueItem, type SeriesFacts } from '@brigarr/clients';
import { WRITES_OFF, type EpisodeFileView, type SeasonView } from '@brigarr/contracts';
import { ConflictError, createLock } from '../src/server/apply-service';
import type { AdminSession } from '../src/server/auth-types';
import { BadRequestError, NotFoundError } from '../src/server/classification-service';
import { openDb } from '../src/server/db';
import { createDownloadsDb } from '../src/server/downloads-db';
import { createShowService, seasonSummary } from '../src/server/show-service';
import { ALL_WRITES_OFF, ALL_WRITES_ON, type WritesOn } from '../src/server/writes';

const NOW = new Date('2026-12-10T08:00:00Z');
const JAMES: AdminSession = { sub: 'u1', name: 'James', groups: ['brigarr-admins'], expiresAt: Number.MAX_SAFE_INTEGER };

const SERIES: SeriesFacts = {
  id: 243, title: 'As Told By Ginger', year: 2000, status: 'ended', network: 'Nickelodeon', runtimeMin: 25, certification: 'TV-Y7',
  overview: 'o', path: '/data2/Kids/As Told By Ginger', qualityProfileId: 7, monitored: true, sizeBytes: 9e9,
  posterRemoteUrl: 'https://img/p.jpg',
  seasons: [
    { season: 0, monitored: false, aired: 1, onDisk: 1, total: 1, sizeBytes: 1e8 },
    { season: 1, monitored: true, aired: 3, onDisk: 2, total: 3, sizeBytes: 4e9 },
    { season: 2, monitored: true, aired: 2, onDisk: 2, total: 2, sizeBytes: 4e9 },
    { season: 3, monitored: true, aired: 0, onDisk: 0, total: 1, sizeBytes: 0 },
  ],
};
const ep = (id: number, season: number, episode: number, over: Partial<EpisodeRow> = {}): EpisodeRow => ({
  id, season, episode, title: `E${episode}`, airDateUtc: '2001-01-01T00:00:00Z', monitored: true, hasFile: false, episodeFileId: null, overview: null, ...over,
});
const EPISODES: EpisodeRow[] = [
  ep(100, 0, 1, { hasFile: true, episodeFileId: 50 }),
  ep(11, 1, 1, { hasFile: true, episodeFileId: 51 }),
  ep(12, 1, 2, { hasFile: true, episodeFileId: 52 }),
  ep(13, 1, 3),
  ep(21, 2, 1, { hasFile: true, episodeFileId: 60 }),
  ep(22, 2, 2, { hasFile: true, episodeFileId: 60 }),
  ep(31, 3, 1, { airDateUtc: '2027-06-01T00:00:00Z' }),
];
const file = (id: number): EpisodeFileView => ({
  id, relativePath: `f${id}.mkv`, path: `/d/f${id}.mkv`, sizeBytes: 1, quality: 'WEBDL-480p', resolution: '768x576', videoCodec: 'x264',
  audio: ['English'], subtitles: [], releaseGroup: 'AndreMor', episodeIds: [],
});
const queueItem = (over: Partial<QueueItem>): QueueItem => ({
  id: 1, downloadId: 'DL1', title: 't', titleId: 243, episodeIds: [], state: 'downloading', status: 'ok', messages: [], outputPath: null, ...over,
});

function setup(o: { writes?: WritesOn; series?: SeriesFacts | null; queue?: QueueItem[]; seriesThrows?: boolean; backupFails?: boolean } = {}) {
  const db = openDb(':memory:');
  db.prepare('INSERT INTO library_items (key, source, json) VALUES (?, ?, ?)').run('sonarr:243', 'sonarr', JSON.stringify({ title: 'As Told By Ginger', posterUrl: '/api/poster/sonarr:243' }));
  const sonarr = {
    series: vi.fn(async () => {
      if (o.seriesThrows) throw new ClientError('sonarr', 'HTTP 500', 500);
      return o.series === undefined ? SERIES : o.series;
    }),
    episodeList: vi.fn(async () => EPISODES),
    episodeFiles: vi.fn(async () => [file(50), file(51), file(52), file(60)]),
    episodeHistory: vi.fn(async () => []),
    commandState: vi.fn(async (id: number) => ({ id, state: 'done' as const, message: 'Completed' })),
    setSeriesMonitored: vi.fn(async () => {}),
    setSeasonMonitored: vi.fn(async () => {}),
    setEpisodesMonitored: vi.fn(async () => {}),
    startCommand: vi.fn(async (_b: unknown) => 77),
    queue: vi.fn(async () => o.queue ?? []),
    qualityProfiles: vi.fn(async () => [{ id: 7, name: 'HD-1080p' }, { id: 8, name: 'SD' }] as never),
    renamePreview: vi.fn(async () => [{ fileId: 60, season: 2, episodes: [1, 2], existing: 'Season 2/old.mkv', renamed: 'Season 2/New.mkv' }]),
    deleteEpisodeFiles: vi.fn(async (_ids: number[]) => {}),
    seriesEdit: vi.fn(async () => ({ monitored: true, monitorNewItems: 'all' as const, qualityProfileId: 7, seriesType: 'standard' as const, seasonFolder: true, tags: [] })),
    editSeries: vi.fn(async () => {}),
    deleteSeries: vi.fn(async () => {}),
    seriesHistory: vi.fn(async (_id: number, _labels?: Map<number, string>) => []),
    tags: vi.fn(async () => [{ id: 3, label: 'brigarr-subbed' }]),
    backup: vi.fn(async () => { if (o.backupFails) throw new ClientError('sonarr', 'backup failed'); return { name: 'sonarr_backup_1.zip' }; }),
  };
  const lock = createLock();
  const onDeleted = vi.fn();
  const shows = createShowService({ sonarr, db, lock, onDeleted, writesOn: () => o.writes ?? ALL_WRITES_ON, now: () => NOW });
  const log = () => db.prepare('SELECT action, target, after_json FROM change_log ORDER BY id').all() as { action: string; target: string; after_json: string }[];
  return { db, sonarr, shows, log, lock, onDeleted };
}

describe('show service get', () => {
  it('builds the page: seasons newest first, specials last, multi-episode files, header size without specials', async () => {
    const s = setup();
    const d = await s.shows.get(243);
    expect(d.seasons.map((x) => x.season)).toEqual([3, 2, 1, 0]);
    expect(d.seasons[2]!.episodes.map((e) => e.episode)).toEqual([1, 2, 3]);
    expect(d.files.find((f) => f.id === 60)!.episodeIds).toEqual([21, 22]);
    expect(d.sizeBytes).toBe(8e9);
    expect(d).toMatchObject({ title: 'As Told By Ginger', qualityProfile: 'HD-1080p', posterUrl: '/api/poster/sonarr:243', writes: true, section: null });
    expect(d.seasons[0]!.episodes[0]).toMatchObject({ id: 31, aired: false, fileId: null, status: null });
  });

  it('shows a download in progress and a held copy on their episodes', async () => {
    const s = setup({ queue: [queueItem({ id: 5, downloadId: 'A', episodeIds: [13], sizeBytes: 200, leftBytes: 50, etaSec: 60 })] });
    createDownloadsDb(s.db).insertHeld({
      nzoId: 'n1', name: 'x', category: 'manual', app: 'sonarr', downloadId: null, queueId: null, title: null, reason: 'bad', status: 'waiting',
      path: '/h', files: [], heldAt: NOW.toISOString(), approvedAt: null, wouldAutoDelete: false,
      named: { app: 'sonarr', titleId: 243, episodes: { '/h/a.avi': [100] } },
    });
    const d = await s.shows.get(243);
    const all = d.seasons.flatMap((x) => x.episodes);
    expect(all.find((e) => e.id === 13)!.status).toEqual({ kind: 'downloading', percent: 75, etaSec: 60 });
    expect(all.find((e) => e.id === 100)!.status).toMatchObject({ kind: 'held' });
  });

  it('an import waiting in the queue is importing', async () => {
    const s = setup({ queue: [queueItem({ episodeIds: [13], state: 'importPending' })] });
    const d = await s.shows.get(243);
    expect(d.seasons.flatMap((x) => x.episodes).find((e) => e.id === 13)!.status).toEqual({ kind: 'importing' });
  });

  it('a series Sonarr no longer has is NotFound', async () => {
    await expect(setup({ series: null }).shows.get(9)).rejects.toThrow(NotFoundError);
  });

  it('Sonarr down is a ConflictError that says so', async () => {
    const s = setup({ seriesThrows: true });
    await expect(s.shows.get(243)).rejects.toThrow(ConflictError);
    await expect(s.shows.get(243)).rejects.toThrow("Can't reach Sonarr");
  });

  it('writes off is on the page', async () => {
    expect((await setup({ writes: ALL_WRITES_OFF }).shows.get(243)).writes).toBe(false);
  });
});

describe('seasonSummary', () => {
  const season = (aired: number, onDisk: number): SeasonView => ({ season: 1, monitored: true, aired, onDisk, total: aired, sizeBytes: 0, episodes: [] });
  it('complete, missing and not aired', () => {
    expect(seasonSummary(season(20, 20))).toBe('complete');
    expect(seasonSummary(season(20, 17))).toBe('missing');
    expect(seasonSummary(season(0, 0))).toBe('not-aired');
  });
});

describe('show service writes', () => {
  it('writes off refuses before any call', async () => {
    const s = setup({ writes: ALL_WRITES_OFF });
    await expect(s.shows.monitor(243, { scope: 'series', monitored: false }, JAMES)).rejects.toThrow(WRITES_OFF);
    await expect(s.shows.search(243, { scope: 'series' }, JAMES)).rejects.toThrow(WRITES_OFF);
    await expect(s.shows.refresh(243, JAMES)).rejects.toThrow(WRITES_OFF);
    expect(s.sonarr.setSeriesMonitored).not.toHaveBeenCalled();
    expect(s.sonarr.startCommand).not.toHaveBeenCalled();
    expect(s.log()).toEqual([]);
  });

  it('episodes of another show are refused', async () => {
    const s = setup();
    await expect(s.shows.monitor(243, { scope: 'episodes', episodeIds: [11, 999], monitored: false }, JAMES)).rejects.toThrow(BadRequestError);
    await expect(s.shows.search(243, { scope: 'episodes', episodeIds: [999] }, JAMES)).rejects.toThrow('Those episodes are not part of this show.');
    expect(s.sonarr.setEpisodesMonitored).not.toHaveBeenCalled();
  });

  it('monitor calls the matching Sonarr write and logs it', async () => {
    const s = setup();
    await s.shows.monitor(243, { scope: 'season', season: 1, monitored: false }, JAMES);
    await s.shows.monitor(243, { scope: 'episodes', episodeIds: [11, 12], monitored: true }, JAMES);
    await s.shows.monitor(243, { scope: 'series', monitored: true }, JAMES);
    expect(s.sonarr.setSeasonMonitored).toHaveBeenCalledWith(243, 1, false);
    expect(s.sonarr.setEpisodesMonitored).toHaveBeenCalledWith([11, 12], true);
    expect(s.sonarr.setSeriesMonitored).toHaveBeenCalledWith(243, true);
    expect(s.log().map((r) => [r.action, r.target])).toEqual([['show.monitor', 'sonarr:243'], ['show.monitor', 'sonarr:243'], ['show.monitor', 'sonarr:243']]);
  });

  it('search starts the right command, returns its id and logs it', async () => {
    const s = setup();
    expect(await s.shows.search(243, { scope: 'episodes', episodeIds: [13] }, JAMES)).toBe(77);
    await s.shows.search(243, { scope: 'season', season: 1 }, JAMES);
    await s.shows.search(243, { scope: 'series' }, JAMES);
    expect(s.sonarr.startCommand.mock.calls.map((c) => c[0])).toEqual([
      { name: 'EpisodeSearch', episodeIds: [13] }, { name: 'SeasonSearch', seriesId: 243, seasonNumber: 1 }, { name: 'SeriesSearch', seriesId: 243 },
    ]);
    expect(JSON.parse(s.log()[0]!.after_json)).toMatchObject({ scope: 'episodes', commandId: 77 });
  });

  it('refresh starts RefreshSeries', async () => {
    const s = setup();
    expect(await s.shows.refresh(243, JAMES)).toBe(77);
    expect(s.sonarr.startCommand).toHaveBeenCalledWith({ name: 'RefreshSeries', seriesId: 243 });
    expect(s.log()[0]!.action).toBe('show.refresh');
  });

  it('a Sonarr failure on a write says so and logs it as failed', async () => {
    const s = setup();
    s.sonarr.startCommand.mockRejectedValueOnce(new Error('boom'));
    await expect(s.shows.refresh(243, JAMES)).rejects.toThrow('Sonarr did not take it. Try again.');
    expect(JSON.parse(s.log()[0]!.after_json)).toMatchObject({ failed: expect.any(String) });
  });

  it('command passes Sonarr state through', async () => {
    expect(await setup().shows.command(243, 77)).toEqual({ id: 77, state: 'done', message: 'Completed' });
  });
});

describe('show service step 2', () => {
  // Files 50 (S00), 51, 52, 60 (two episodes); each file() is 1 byte, so any pick totals "1 B"…"4 B".
  it('delete files: typed size, backup first, then delete and log before/after', async () => {
    const s = setup();
    await s.shows.deleteFiles(243, { fileIds: [51, 60], confirm: ' 2 b ' }, JAMES);
    expect(s.sonarr.backup.mock.invocationCallOrder[0]!).toBeLessThan(s.sonarr.deleteEpisodeFiles.mock.invocationCallOrder[0]!);
    expect(s.sonarr.deleteEpisodeFiles).toHaveBeenCalledWith([51, 60]);
    const row = s.log().at(-1)!;
    expect(row).toMatchObject({ action: 'show.delete-files', target: 'sonarr:243' });
    expect(JSON.parse(row.after_json)).toMatchObject({ deleted: [51, 60], backup: 'sonarr_backup_1.zip' });
    expect(s.lock.holder()).toBeNull();
  });

  it('delete files refuses a wrong size, files not of this show, writes off, a held lock and a failed backup — nothing deleted', async () => {
    const wrong = setup();
    await expect(wrong.shows.deleteFiles(243, { fileIds: [51], confirm: '2 B' }, JAMES)).rejects.toThrow('Type 1 B to confirm.');
    await expect(wrong.shows.deleteFiles(243, { fileIds: [51, 999], confirm: '2 B' }, JAMES)).rejects.toThrow('Those files are not part of this show any more.');
    expect(wrong.sonarr.backup).not.toHaveBeenCalled();
    const off = setup({ writes: ALL_WRITES_OFF });
    await expect(off.shows.deleteFiles(243, { fileIds: [51], confirm: '1 B' }, JAMES)).rejects.toThrow(WRITES_OFF);
    const busy = setup();
    const release = busy.lock.tryAcquire({ kind: 'move', planKind: null, label: 'Moving titles' })!;
    const err = await busy.shows.deleteFiles(243, { fileIds: [51], confirm: '1 B' }, JAMES).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as ConflictError).running).toMatchObject({ label: 'Moving titles' });
    release();
    const nobackup = setup({ backupFails: true });
    await expect(nobackup.shows.deleteFiles(243, { fileIds: [51], confirm: '1 B' }, JAMES)).rejects.toThrow('Sonarr backup failed, so nothing was changed.');
    for (const x of [wrong, off, busy, nobackup]) expect(x.sonarr.deleteEpisodeFiles).not.toHaveBeenCalled();
    expect(nobackup.lock.holder()).toBeNull();
  });

  it('rename: only files Sonarr still lists, backup then RenameFiles, logged', async () => {
    const s = setup();
    expect(await s.shows.renamePreview(243)).toHaveLength(1);
    expect(await s.shows.rename(243, { fileIds: [60] }, JAMES)).toBe(77);
    expect(s.sonarr.startCommand).toHaveBeenCalledWith({ name: 'RenameFiles', seriesId: 243, files: [60] });
    expect(s.sonarr.backup).toHaveBeenCalled();
    expect(s.log().at(-1)).toMatchObject({ action: 'show.rename' });
    await expect(s.shows.rename(243, { fileIds: [51] }, JAMES)).rejects.toThrow('Those files no longer need renaming. Look at the preview again.');
  });

  it('edit: checks the profile and tags, backs up, logs before and after', async () => {
    const s = setup();
    const view = await s.shows.editView(243);
    expect(view.qualityProfiles.map((p) => p.id)).toEqual([7, 8]);
    expect(view.tags).toEqual([{ id: 3, label: 'brigarr-subbed' }]);
    const edit = { monitored: true, monitorNewItems: 'none' as const, qualityProfileId: 8, seriesType: 'anime' as const, seasonFolder: true, tags: [3] };
    await s.shows.edit(243, edit, JAMES);
    expect(s.sonarr.editSeries).toHaveBeenCalledWith(243, edit);
    const row = s.db.prepare("SELECT before_json, after_json FROM change_log WHERE action = 'show.edit'").get() as { before_json: string; after_json: string };
    expect(JSON.parse(row.before_json)).toMatchObject({ qualityProfileId: 7 });
    expect(JSON.parse(row.after_json)).toMatchObject({ qualityProfileId: 8, backup: 'sonarr_backup_1.zip' });
    await expect(s.shows.edit(243, { ...edit, qualityProfileId: 99 }, JAMES)).rejects.toThrow("That quality profile isn't in Sonarr.");
    await expect(s.shows.edit(243, { ...edit, tags: [42] }, JAMES)).rejects.toThrow("That tag isn't in Sonarr.");
  });

  it('delete show: typed title, backup, delete, then the library is told', async () => {
    const s = setup();
    await expect(s.shows.deleteShow(243, { deleteFiles: true, addExclusion: false, confirm: 'Ginger' }, JAMES)).rejects.toThrow("Type the show's title to confirm.");
    expect(s.sonarr.deleteSeries).not.toHaveBeenCalled();
    await s.shows.deleteShow(243, { deleteFiles: true, addExclusion: false, confirm: '  as told by ginger ' }, JAMES);
    expect(s.sonarr.deleteSeries).toHaveBeenCalledWith(243, true, false);
    expect(s.onDeleted).toHaveBeenCalledWith(243);
    const row = s.log().at(-1)!;
    expect(row.action).toBe('show.delete');
    await expect(setup({ series: null }).shows.deleteShow(243, { deleteFiles: false, addExclusion: false, confirm: 'x' }, JAMES)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('series history passes through; a Sonarr failure on delete is logged and plain', async () => {
    const s = setup();
    expect(await s.shows.seriesHistory(243)).toEqual([]);
    const labels = s.sonarr.seriesHistory.mock.calls[0]![1] as Map<number, string>;
    expect(labels.get(13)).toBe('S01E03');
    expect(labels.get(100)).toBe('S00E01');
    s.sonarr.deleteEpisodeFiles.mockRejectedValueOnce(new ClientError('sonarr', 'HTTP 500', 500));
    await expect(s.shows.deleteFiles(243, { fileIds: [51], confirm: '1 B' }, JAMES)).rejects.toThrow('Sonarr did not take it. Try again.');
    expect(JSON.parse(s.log().at(-1)!.after_json)).toMatchObject({ failed: expect.any(String) });
    expect(s.lock.holder()).toBeNull();
  });
});

