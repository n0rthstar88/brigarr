// Bulk move command names (the `name` the apps report in GET /api/v3/command): Sonarr BulkMoveSeries / MoveSeries,
// Radarr BulkMoveMovie / MoveMovie. The copies' command history holds no move yet, so these come from the apps'
// public source on GitHub (develop branch: NzbDrone.Core/Tv/Commands/{BulkMoveSeries,MoveSeries}Command.cs and
// NzbDrone.Core/Movies/Commands/{BulkMoveMovie,MoveMovie}Command.cs; name = class name without "Command").
import type { CommandState, EpisodeFileView, MovieFileView, Release, RenameItem, SeriesHistoryEvent, ShowEdit, ShowHistoryEvent } from '@brigarr/contracts';
import { ClientError, readOnlyFetch, writeFetch } from './http';
import { KEEP_MANUAL_BACKUPS, oldManualBackups } from './backups';
import { arrRequest, type ArrClientOptions } from './map-common';

export interface RootFolder { id: number; path: string; freeSpace: number | null; accessible: boolean }
export interface ArrTag { id: number; label: string }

export interface QualityProfile {
  id?: number;
  name: string;
  upgradeAllowed: boolean;
  cutoff: number;
  items: unknown[];
  minFormatScore: number;
  cutoffFormatScore: number;
  formatItems: Array<{ format: number; name?: string; score: number }>;
  language?: unknown;
  [key: string]: unknown;
}

export interface CustomFormat {
  id?: number;
  name: string;
  specifications: unknown[];
  [key: string]: unknown;
}

export interface EditBody {
  ids: number[];
  tags?: number[];
  applyTags?: 'add' | 'remove';
  rootFolderPath?: string;
  moveFiles?: boolean;
  qualityProfileId?: number;
}

export interface QueueItem {
  /** Queue record id (the first record when a Sonarr download covers several episodes); what removeFromQueue takes. */
  id: number;
  downloadId: string | null;
  title: string;
  titleId: number | null;
  episodeIds: number[];
  state: string;
  status: string;
  messages: string[];
  outputPath: string | null;
  /** Bytes in the download and still to come (0 when the app doesn't say), and time left. */
  sizeBytes?: number;
  leftBytes?: number;
  etaSec?: number | null;
}

export interface ImportCandidate {
  path: string;
  name: string;
  titleId: number | null;
  episodeIds: number[];
  /** Passed back to the app exactly as it returned them. */
  quality: unknown;
  languages: unknown;
  releaseGroup: string;
  rejections: string[];
}

export interface ManualImportFile {
  path: string;
  titleId: number;
  /** Sonarr only. */
  episodeIds?: number[];
  quality: unknown;
  languages: unknown;
  releaseGroup: string;
  /** Held downloads only; untracked (manual) imports omit it. */
  downloadId?: string;
}

export interface LookupResult {
  title: string;
  year: number | null;
  tvdbId: number | null;
  tmdbId: number | null;
  /** The app's lookup record, sent back when the title is added. */
  raw: Record<string, unknown>;
}

export interface EpisodeInfo {
  id: number; season: number; episode: number; absolute: number | null; title?: string | null;
  /** Sonarr's runtime for this episode (minutes); null when Sonarr has none. */
  runtimeMin?: number | null;
}
export interface ArrFile { id: number; path: string; bytes: number }
/** Sonarr's series page header and season counts (the show page). */
export interface SeriesFacts {
  id: number; title: string; year: number | null; status: string; network: string | null; runtimeMin: number | null;
  certification: string | null; overview: string | null; path: string; qualityProfileId: number; monitored: boolean; sizeBytes: number;
  seasons: { season: number; monitored: boolean; aired: number; onDisk: number; total: number; sizeBytes: number }[];
  posterRemoteUrl: string | null;
}
/** One episode as the show page lists it. */
export interface EpisodeRow {
  id: number; season: number; episode: number; title: string | null; airDateUtc: string | null; monitored: boolean; hasFile: boolean;
  episodeFileId: number | null; overview: string | null;
}
/** Radarr's movie page header with its file (Radarr embeds it in the movie). */
export interface MovieFacts {
  id: number; title: string; year: number | null; status: string; studio: string | null; runtimeMin: number | null;
  certification: string | null; overview: string | null; path: string; qualityProfileId: number; monitored: boolean; sizeBytes: number;
  isAvailable: boolean; posterRemoteUrl: string | null; file: MovieFileView | null;
}
export interface TitleFacts { runtimeMin: number | null; originalLanguage: string | null }

/**
 * A found release plus what Brigarr checks but doesn't show: the app's quality weight (its own quality order, for sorting)
 * and, Sonarr only, the series and episodes the app matched it to.
 */
export type ArrRelease = Release & { qualityWeight: number | null; seriesId: number | null; episodeIds: number[] };

export interface ArrWriterOptions extends ArrClientOptions {
  allowedHosts: ReadonlySet<string>;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const MAX_EDIT_IDS = 500;
/** An interactive search asks every indexer: much slower than any other read. */
const RELEASE_SEARCH_MS = 120_000;
const QUEUE_PAGE_SIZE = 100;
const QUEUE_MAX_PAGES = 200;
const MOVE_NAMES: Record<'sonarr' | 'radarr', readonly string[]> = {
  sonarr: ['BulkMoveSeries', 'MoveSeries'],
  radarr: ['BulkMoveMovie', 'MoveMovie'],
};

/** "1.02:03:04" or "00:12:30" → seconds; null for none or zero. */
function timeLeft(v: unknown): number | null {
  const m = typeof v === 'string' ? /^(?:(\d+)\.)?(\d{1,2}):(\d{2}):(\d{2})$/.exec(v) : null;
  if (!m) return null;
  const s = Number(m[1] ?? 0) * 86_400 + Number(m[2]) * 3600 + Number(m[3]) * 60 + Number(m[4]);
  return s > 0 ? s : null;
}

function str(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

function asObj(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** Events after which Jellyfin's library should change (imports, upgrades, renames, deletes). */
const LIBRARY_EVENTS = ['onDownload', 'onUpgrade', 'onImportComplete', 'onRename', 'onMovieDelete', 'onMovieFileDelete', 'onMovieFileDeleteForUpgrade', 'onSeriesDelete', 'onEpisodeFileDelete', 'onEpisodeFileDeleteForUpgrade'] as const;

const splitList = (v: unknown): string[] => (str(v) ?? '').split('/').map((x) => x.trim()).filter(Boolean);

/** One file with quality and media info, as both apps send it. */
function fileView(o: Record<string, unknown>, path: string): MovieFileView {
  const mi = asObj(o.mediaInfo) ?? {};
  return {
    id: o.id as number, relativePath: str(o.relativePath) ?? '', path, sizeBytes: typeof o.size === 'number' ? o.size : 0,
    quality: str(asObj(asObj(o.quality)?.quality)?.name) ?? 'Unknown', resolution: str(mi.resolution) || null,
    videoCodec: str(mi.videoCodec) || null, audio: splitList(mi.audioLanguages), subtitles: splitList(mi.subtitles),
    releaseGroup: str(o.releaseGroup) || null,
  };
}

const HISTORY_KINDS: Record<string, ShowHistoryEvent['kind']> = {
  grabbed: 'grabbed', downloadFolderImported: 'imported', downloadFailed: 'failed', episodeFileDeleted: 'deleted', movieFileDeleted: 'deleted',
  episodeFileRenamed: 'renamed', movieFileRenamed: 'renamed', downloadIgnored: 'ignored',
};

function historyEvents(rows: unknown[]): ShowHistoryEvent[] {
  return rows.flatMap((r) => {
    const o = asObj(r);
    if (!o || typeof o.date !== 'string') return [];
    const data = asObj(o.data) ?? {};
    return [{
      at: o.date, kind: HISTORY_KINDS[str(o.eventType) ?? ''] ?? 'other', sourceTitle: str(o.sourceTitle),
      quality: str(asObj(asObj(o.quality)?.quality)?.name), message: str(data.message) ?? str(data.reason),
    }];
  });
}

export class ArrWriter {
  private readonly pollMs: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly app: 'sonarr' | 'radarr', private readonly opts: ArrWriterOptions) {
    this.pollMs = opts.pollMs ?? 2_000;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  private get(path: string, timeoutMs?: number): Promise<unknown> {
    return readOnlyFetch({ ...arrRequest(this.app, this.opts, path), ...(timeoutMs ? { timeoutMs } : {}) });
  }

  private write(method: 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<unknown> {
    return writeFetch({ ...arrRequest(this.app, this.opts, path), method, body, allowedHosts: this.opts.allowedHosts });
  }

  private async list(path: string, timeoutMs?: number): Promise<unknown[]> {
    const raw = await this.get(path, timeoutMs);
    if (!Array.isArray(raw)) throw new ClientError(this.app, 'invalid JSON');
    return raw;
  }

  private titlesPath(): string {
    return this.app === 'sonarr' ? '/api/v3/series' : '/api/v3/movie';
  }

  /** Phase 7b: each disk the app sees, for the drive space alert. Entries without numbers are skipped. */
  async diskSpace(): Promise<{ path: string; freeSpace: number; totalSpace: number }[]> {
    return (await this.list('/api/v3/diskspace')).flatMap((r) => {
      const o = asObj(r);
      return o && typeof o.path === 'string' && typeof o.freeSpace === 'number' && typeof o.totalSpace === 'number'
        ? [{ path: o.path, freeSpace: o.freeSpace, totalSpace: o.totalSpace }] : [];
    });
  }

  /** Phase 7b: is the app answering? Throws when not. Phase 8c: answers with its version (Settings → Connections). */
  async ping(): Promise<string | null> {
    const v = asObj(await this.get('/api/v3/system/status', 10_000))?.version;
    return typeof v === 'string' ? v : null;
  }

  /** Setup wizard: the download clients (name, host, port). */
  async downloadClients(): Promise<{ id: number; name: string; host: string; port: number }[]> {
    return (await this.list('/api/v3/downloadclient')).flatMap((r) => {
      const o = asObj(r);
      if (!o || typeof o.id !== 'number') return [];
      const f = Object.fromEntries((Array.isArray(o.fields) ? o.fields : []).map((x) => [String(asObj(x)?.name), asObj(x)?.value]));
      return [{ id: o.id, name: String(o.name ?? ''), host: String(f.host ?? ''), port: Number(f.port ?? 0) }];
    });
  }

  /** Setup wizard: SABnzbd as a download client, filled from the app's own schema (category = Brigarr's). */
  async addSabClient(o: { host: string; port: number; apiKey: string; category: 'movies' | 'shows' }): Promise<{ id: number }> {
    const schema = (await this.list('/api/v3/downloadclient/schema')).map(asObj).find((s) => s?.implementation === 'Sabnzbd');
    if (!schema) throw new ClientError(this.app, 'SABnzbd download client not offered');
    const values: Record<string, unknown> = {
      host: o.host, port: o.port, useSsl: false, urlBase: '', apiKey: o.apiKey, username: '', password: '',
      tvCategory: o.category, movieCategory: o.category,
      // Same as the 4b test stack: Default priority for recent and older items.
      recentTvPriority: -100, olderTvPriority: -100, recentMoviePriority: -100, olderMoviePriority: -100,
    };
    const fields = (Array.isArray(schema.fields) ? schema.fields : []).map((x) => {
      const f = asObj(x) ?? {};
      return String(f.name) in values ? { ...f, value: values[String(f.name)] } : f;
    });
    const body = { ...schema, fields, name: 'SABnzbd', enable: true, priority: 1, removeCompletedDownloads: true, removeFailedDownloads: true, tags: [] };
    const res = asObj(await this.write('POST', '/api/v3/downloadclient', body));
    if (typeof res?.id !== 'number') throw new ClientError(this.app, 'download client not saved');
    return { id: res.id };
  }

  /** Setup wizard: the Jellyfin (MediaBrowser) connections (id, host). */
  async jellyfinConnects(): Promise<{ id: number; host: string }[]> {
    return (await this.list('/api/v3/notification')).flatMap((r) => {
      const o = asObj(r);
      if (!o || typeof o.id !== 'number' || o.implementation !== 'MediaBrowser') return [];
      const host = (Array.isArray(o.fields) ? o.fields : []).map(asObj).find((x) => x?.name === 'host')?.value;
      return [{ id: o.id, host: String(host ?? '') }];
    });
  }

  /** Setup wizard: Jellyfin as a Connect, so an import, rename or delete updates the library at once (paths match, no mapping). */
  async addJellyfinConnect(o: { host: string; port: number; apiKey: string }): Promise<{ id: number }> {
    const schema = (await this.list('/api/v3/notification/schema')).map(asObj).find((x) => x?.implementation === 'MediaBrowser');
    if (!schema) throw new ClientError(this.app, 'Jellyfin connection not offered');
    const values: Record<string, unknown> = { host: o.host, port: o.port, useSsl: false, urlBase: '', apiKey: o.apiKey, notify: false, updateLibrary: true };
    const fields = (Array.isArray(schema.fields) ? schema.fields : []).map((x) => {
      const f = asObj(x) ?? {};
      return String(f.name) in values ? { ...f, value: values[String(f.name)] } : f;
    });
    // Only the events this app's schema has (Sonarr and Radarr name their deletes differently).
    const events = Object.fromEntries(LIBRARY_EVENTS.filter((e) => e in schema).map((e) => [e, true]));
    const body = { ...schema, ...events, fields, name: 'Jellyfin', tags: [] };
    const res = asObj(await this.write('POST', '/api/v3/notification', body));
    if (typeof res?.id !== 'number') throw new ClientError(this.app, 'Jellyfin connection not saved');
    return { id: res.id };
  }

  /** Setup wizard: completed download handling (imports) and failed-download redownload on. */
  async setCompletedDownloadHandling(on: true): Promise<void> {
    const cur = asObj(await this.get('/api/v3/config/downloadclient'));
    if (!cur || typeof cur.id !== 'number') throw new ClientError(this.app, 'download settings not found');
    await this.write('PUT', `/api/v3/config/downloadclient/${cur.id}`, { ...cur, enableCompletedDownloadHandling: on, autoRedownloadFailed: on });
  }

  async rootFolders(): Promise<RootFolder[]> {
    return (await this.list('/api/v3/rootfolder')).map((r) => this.toRoot(r));
  }

  private toRoot(r: unknown): RootFolder {
    const o = asObj(r);
    if (!o || typeof o.id !== 'number' || typeof o.path !== 'string') throw new ClientError(this.app, 'invalid JSON');
    return {
      id: o.id,
      path: o.path,
      freeSpace: typeof o.freeSpace === 'number' ? o.freeSpace : null,
      accessible: o.accessible === true,
    };
  }

  async folderExists(path: string): Promise<boolean> {
    const trimmed = path.replace(/\/+$/, '');
    const parent = trimmed.slice(0, trimmed.lastIndexOf('/') + 1) || '/';
    let listing: unknown;
    try {
      listing = await this.get(`/api/v3/filesystem?path=${encodeURIComponent(parent)}&includeFiles=false&allowFoldersWithoutTrailingSlashes=true`);
    } catch (e) {
      // A parent that doesn't exist (a drive not mounted yet) comes back 4xx: the folder isn't there. 5xx still throws.
      if (e instanceof ClientError && e.status !== null && e.status >= 400 && e.status < 500) return false;
      throw e;
    }
    const raw = asObj(listing);
    const dirs = Array.isArray(raw?.directories) ? raw.directories : [];
    return dirs.some((d) => {
      const p = asObj(d)?.path;
      return typeof p === 'string' && p.replace(/\/+$/, '') === trimmed;
    });
  }

  async addRootFolder(path: string): Promise<RootFolder> {
    return this.toRoot(await this.write('POST', '/api/v3/rootfolder', { path }));
  }

  async removeRootFolder(id: number): Promise<void> {
    await this.write('DELETE', `/api/v3/rootfolder/${id}`);
  }

  async tags(): Promise<ArrTag[]> {
    return (await this.list('/api/v3/tag')).map((t) => this.toTag(t));
  }

  async createTag(label: string): Promise<ArrTag> {
    return this.toTag(await this.write('POST', '/api/v3/tag', { label }));
  }

  private toTag(t: unknown): ArrTag {
    const o = asObj(t);
    if (!o || typeof o.id !== 'number' || typeof o.label !== 'string') throw new ClientError(this.app, 'invalid JSON');
    return { id: o.id, label: o.label };
  }

  async titleTags(): Promise<Map<number, number[]>> {
    const out = new Map<number, number[]>();
    for (const r of await this.list(this.titlesPath())) {
      const o = asObj(r);
      if (!o || typeof o.id !== 'number') continue;
      out.set(o.id, Array.isArray(o.tags) ? o.tags.filter((t): t is number => typeof t === 'number') : []);
    }
    return out;
  }

  async titlePaths(): Promise<Map<number, string>> {
    const out = new Map<number, string>();
    for (const r of await this.list(this.titlesPath())) {
      const o = asObj(r);
      if (o && typeof o.id === 'number' && typeof o.path === 'string') out.set(o.id, o.path);
    }
    return out;
  }

  async titleProfiles(): Promise<Map<number, number>> {
    const out = new Map<number, number>();
    for (const r of await this.list(this.titlesPath())) {
      const o = asObj(r);
      if (o && typeof o.id === 'number' && typeof o.qualityProfileId === 'number') out.set(o.id, o.qualityProfileId);
    }
    return out;
  }

  async edit(body: EditBody): Promise<void> {
    if (body.ids.length > MAX_EDIT_IDS) throw new ClientError(this.app, 'too many titles in one call');
    const { ids, ...rest } = body;
    const idKey = this.app === 'sonarr' ? 'seriesIds' : 'movieIds';
    await this.write('PUT', `${this.titlesPath()}/editor`, { [idKey]: ids, ...rest });
  }

  async titlePath(id: number): Promise<string> {
    const path = asObj(await this.get(`${this.titlesPath()}/${id}`))?.path;
    if (typeof path !== 'string') throw new ClientError(this.app, 'invalid JSON');
    return path;
  }

  async backup(timeoutMs = 120_000): Promise<{ name: string }> {
    const queued = asObj(await this.write('POST', '/api/v3/command', { name: 'Backup' }));
    if (!queued || typeof queued.id !== 'number') throw new ClientError(this.app, 'backup failed');
    // Elapsed time is counted in poll intervals so a fake sleep in tests still reaches the timeout.
    for (let waited = 0; waited <= timeoutMs; waited += this.pollMs) {
      const status = asObj(await this.get(`/api/v3/command/${queued.id}`))?.status;
      if (status === 'completed') {
        const made = await this.newestBackup();
        await this.trimManualBackups(KEEP_MANUAL_BACKUPS).catch(() => undefined); // best effort: never fails the backup
        return made;
      }
      if (status === 'failed' || status === 'aborted') break;
      await this.sleep(this.pollMs);
    }
    throw new ClientError(this.app, 'backup failed');
  }

  /** 8c: delete manual backups beyond the newest `keep` (Brigarr makes one before every change). Scheduled ones are never touched. */
  private async trimManualBackups(keep: number): Promise<void> {
    for (const id of oldManualBackups(await this.list('/api/v3/system/backup'), keep)) {
      await this.write('DELETE', `/api/v3/system/backup/${id}`).catch(() => undefined);
    }
  }

  private async newestBackup(): Promise<{ name: string }> {
    let best: { name: string; time: number } | null = null;
    for (const b of await this.list('/api/v3/system/backup')) {
      const o = asObj(b);
      const time = typeof o?.time === 'string' ? Date.parse(o.time) : NaN;
      if (typeof o?.name === 'string' && !Number.isNaN(time) && (!best || time > best.time)) best = { name: o.name, time };
    }
    if (!best) throw new ClientError(this.app, 'backup failed');
    return { name: best.name };
  }

  /** Waits for the move command(s) to appear and finish; callers must still check titlePath afterwards. */
  async waitForMoves(since: Date, timeoutMs = 1_800_000, opts: { appearMs?: number } = {}): Promise<void> {
    const names = MOVE_NAMES[this.app];
    const appearMs = opts.appearMs ?? 60_000;
    // 5 s allowance: `since` is our clock, `queued` is the app's.
    const cutoff = since.getTime() - 5_000;
    let seen = false;
    for (let waited = 0; waited <= timeoutMs; waited += this.pollMs) {
      let pending = false;
      for (const c of await this.list('/api/v3/command')) {
        const o = asObj(c);
        if (!o || typeof o.name !== 'string' || !names.includes(o.name)) continue;
        const queued = typeof o.queued === 'string' ? Date.parse(o.queued) : NaN;
        if (Number.isNaN(queued) || queued < cutoff) continue;
        seen = true;
        if (o.status === 'failed' || o.status === 'aborted') throw new ClientError(this.app, 'move failed');
        if (o.status !== 'completed') pending = true;
      }
      if (seen && !pending) return;
      if (!seen && waited >= appearMs) throw new ClientError(this.app, 'move not seen');
      await this.sleep(this.pollMs);
    }
    throw new ClientError(this.app, 'move timed out');
  }

  /** The whole download queue, all pages. Sonarr records are per episode: records sharing a downloadId become one item. */
  async queue(): Promise<QueueItem[]> {
    const unknownFlag = this.app === 'sonarr' ? 'includeUnknownSeriesItems' : 'includeUnknownMovieItems';
    const items: QueueItem[] = [];
    const byDownload = new Map<string, QueueItem>();
    let seen = 0;
    for (let page = 1; page <= QUEUE_MAX_PAGES; page++) {
      const o = asObj(await this.get(`/api/v3/queue?page=${page}&pageSize=${QUEUE_PAGE_SIZE}&${unknownFlag}=false`));
      if (!o || !Array.isArray(o.records)) throw new ClientError(this.app, 'invalid JSON');
      for (const r of o.records) {
        const q = this.toQueueItem(r);
        const prior = q.downloadId === null ? undefined : byDownload.get(q.downloadId);
        if (prior) {
          for (const e of q.episodeIds) if (!prior.episodeIds.includes(e)) prior.episodeIds.push(e);
          for (const m of q.messages) if (!prior.messages.includes(m)) prior.messages.push(m);
          continue;
        }
        items.push(q);
        if (q.downloadId !== null) byDownload.set(q.downloadId, q);
      }
      seen += o.records.length;
      if (o.records.length === 0 || typeof o.totalRecords !== 'number' || seen >= o.totalRecords) return items;
    }
    throw new ClientError(this.app, 'queue too long');
  }

  private toQueueItem(r: unknown): QueueItem {
    const o = asObj(r);
    if (!o || typeof o.id !== 'number') throw new ClientError(this.app, 'invalid JSON');
    const sonarr = this.app === 'sonarr';
    const idKey = sonarr ? o.seriesId : o.movieId;
    const messages: string[] = [];
    for (const m of Array.isArray(o.statusMessages) ? o.statusMessages : []) {
      for (const text of asObj(m)?.messages as unknown[] ?? []) if (typeof text === 'string') messages.push(text);
    }
    const err = str(o.errorMessage);
    if (err) messages.push(err);
    return {
      id: o.id,
      downloadId: str(o.downloadId),
      title: str(o.title) ?? '',
      titleId: typeof idKey === 'number' ? idKey : null,
      episodeIds: sonarr && typeof o.episodeId === 'number' ? [o.episodeId] : [],
      state: str(o.trackedDownloadState) ?? '',
      status: str(o.trackedDownloadStatus) ?? '',
      messages,
      outputPath: str(o.outputPath),
      sizeBytes: typeof o.size === 'number' ? o.size : 0,
      leftBytes: typeof o.sizeleft === 'number' ? o.sizeleft : 0,
      etaSec: timeLeft(o.timeleft),
    };
  }

  /**
   * Removes a queue item. True when removed; false when the app answered 404 because the item was already gone (the
   * app drops a download it marked failed), which callers treat as done.
   */
  async removeFromQueue(id: number, o: { blocklist: boolean; search: boolean }): Promise<boolean> {
    try {
      await this.write('DELETE', `/api/v3/queue/${id}?removeFromClient=true&blocklist=${o.blocklist}&skipRedownload=${!o.search}`);
      return true;
    } catch (e: unknown) {
      if (e instanceof ClientError && e.status === 404) return false;
      throw e;
    }
  }

  /**
   * Files the app would import from a folder. Never by downloadId: with one the app looks in its own (gone) output path.
   * With `titleId` (and, Sonarr, `season`) the app evaluates the files against that title (R49): its own checks run even
   * when it couldn't tell from the names what the files are.
   */
  async manualImportCandidates(q: { folder: string; titleId?: number; season?: number }): Promise<ImportCandidate[]> {
    const ids = q.titleId === undefined ? ''
      : this.app === 'sonarr'
        ? `&seriesId=${q.titleId}${q.season === undefined ? '' : `&seasonNumber=${q.season}`}`
        : `&movieId=${q.titleId}`;
    const rows = await this.list(`/api/v3/manualimport?folder=${encodeURIComponent(q.folder)}${ids}&filterExistingFiles=false`);
    const out: ImportCandidate[] = [];
    for (const r of rows) {
      const o = asObj(r);
      if (!o || typeof o.path !== 'string') continue;
      const titleId = asObj(this.app === 'sonarr' ? o.series : o.movie)?.id;
      const episodes = Array.isArray(o.episodes) ? o.episodes : [];
      out.push({
        path: o.path,
        name: str(o.name) ?? '',
        titleId: typeof titleId === 'number' ? titleId : null,
        episodeIds: this.app === 'sonarr' ? episodes.map((e) => asObj(e)?.id).filter((n): n is number => typeof n === 'number') : [],
        quality: o.quality,
        languages: o.languages,
        releaseGroup: str(o.releaseGroup) ?? '',
        rejections: (Array.isArray(o.rejections) ? o.rejections : [])
          .map((x) => str(asObj(x)?.reason) ?? str(x))
          .filter((x): x is string => x !== null),
      });
    }
    return out;
  }

  /** Moves the files into the library and waits for the app's command to finish. */
  async manualImport(files: ManualImportFile[], timeoutMs = 300_000): Promise<void> {
    if (files.length === 0) return;
    const sonarr = this.app === 'sonarr';
    const body = {
      name: 'ManualImport',
      importMode: 'move',
      files: files.map((f) => ({
        path: f.path,
        ...(sonarr ? { seriesId: f.titleId, episodeIds: f.episodeIds ?? [] } : { movieId: f.titleId }),
        quality: f.quality,
        languages: f.languages,
        releaseGroup: f.releaseGroup,
        ...(f.downloadId ? { downloadId: f.downloadId } : {}),
      })),
    };
    const queued = asObj(await this.write('POST', '/api/v3/command', body));
    if (!queued || typeof queued.id !== 'number') throw new ClientError(this.app, 'import failed');
    for (let waited = 0; waited <= timeoutMs; waited += this.pollMs) {
      const c = asObj(await this.get(`/api/v3/command/${queued.id}`));
      if (c?.status === 'failed' || c?.status === 'aborted') throw new ClientError(this.app, 'import failed');
      if (c?.status === 'completed') {
        if (c.result === 'unsuccessful') throw new ClientError(this.app, 'import failed');
        return;
      }
      await this.sleep(this.pollMs);
    }
    throw new ClientError(this.app, 'import timed out');
  }

  /**
   * The app's interactive search for a movie (Radarr), or a Sonarr episode or season. Only display fields are kept:
   * downloadUrl / magnetUrl / infoUrl never leave this method (an indexer link can carry the indexer's key).
   */
  async releases(t: { titleId: number; season?: number; episodeId?: number }): Promise<ArrRelease[]> {
    let query: string;
    if (this.app === 'radarr') query = `movieId=${t.titleId}`;
    else if (t.episodeId !== undefined) query = `episodeId=${t.episodeId}`;
    else if (t.season !== undefined) query = `seriesId=${t.titleId}&seasonNumber=${t.season}`;
    else throw new ClientError(this.app, 'a season or an episode is needed');
    const out: ArrRelease[] = [];
    for (const r of await this.list(`/api/v3/release?${query}`, RELEASE_SEARCH_MS)) {
      const o = asObj(r);
      if (!o || typeof o.guid !== 'string' || typeof o.indexerId !== 'number') continue;
      const names = (v: unknown): string[] =>
        (Array.isArray(v) ? v : []).map((x) => str(asObj(x)?.name)).filter((x): x is string => x !== null);
      out.push({
        guid: o.guid,
        indexerId: o.indexerId,
        indexer: str(o.indexer) ?? '',
        title: str(o.title) ?? '',
        ageDays: typeof o.age === 'number' ? o.age : 0,
        sizeBytes: typeof o.size === 'number' ? o.size : 0,
        quality: str(asObj(asObj(o.quality)?.quality)?.name) ?? 'Unknown',
        languages: names(o.languages),
        score: typeof o.customFormatScore === 'number' ? o.customFormatScore : 0,
        formats: names(o.customFormats),
        releaseGroup: str(o.releaseGroup) || null,
        allowed: o.downloadAllowed === true && o.rejected !== true,
        rejections: (Array.isArray(o.rejections) ? o.rejections : [])
          .map((x) => str(x) ?? str(asObj(x)?.reason))
          .filter((x): x is string => x !== null),
        qualityWeight: typeof o.qualityWeight === 'number' ? o.qualityWeight : null,
        // The copies answer with mappedSeriesId / mappedEpisodeInfo (seriesId and episodeIds stay null; Task 13 live).
        seriesId: this.app !== 'sonarr' ? null
          : typeof o.seriesId === 'number' ? o.seriesId : typeof o.mappedSeriesId === 'number' ? o.mappedSeriesId : null,
        episodeIds: this.app !== 'sonarr' ? []
          : Array.isArray(o.episodeIds) ? o.episodeIds.filter((n): n is number => typeof n === 'number')
          : Array.isArray(o.mappedEpisodeInfo) ? o.mappedEpisodeInfo.flatMap((e) => (asObj(e) && typeof asObj(e)!.id === 'number' ? [asObj(e)!.id as number] : [])) : [],
      });
    }
    return out;
  }

  /** Sends a release from the app's last search to its download client (the app tracks it like any grab). */
  async grab(r: { guid: string; indexerId: number }): Promise<void> {
    await this.write('POST', '/api/v3/release', { guid: r.guid, indexerId: r.indexerId });
  }

  async lookup(term: string): Promise<LookupResult[]> {
    const path = this.app === 'sonarr' ? '/api/v3/series/lookup' : '/api/v3/movie/lookup';
    const out: LookupResult[] = [];
    for (const r of await this.list(`${path}?term=${encodeURIComponent(term)}`)) {
      const o = asObj(r);
      if (!o || typeof o.title !== 'string') continue;
      out.push({
        title: o.title,
        year: typeof o.year === 'number' && o.year > 0 ? o.year : null,
        tvdbId: typeof o.tvdbId === 'number' && o.tvdbId > 0 ? o.tvdbId : null,
        tmdbId: typeof o.tmdbId === 'number' && o.tmdbId > 0 ? o.tmdbId : null,
        raw: o,
      });
    }
    return out;
  }

  /** Adds a looked-up title, monitored but without any search. Returns the new id. */
  async addTitle(r: LookupResult, o: { rootFolderPath: string; qualityProfileId: number }): Promise<number> {
    const addOptions = this.app === 'sonarr'
      ? { monitor: 'none', searchForMissingEpisodes: false, searchForCutoffUnmetEpisodes: false }
      : { monitor: 'movieOnly', searchForMovie: false };
    const created = asObj(await this.write('POST', this.titlesPath(), {
      ...r.raw,
      qualityProfileId: o.qualityProfileId,
      rootFolderPath: o.rootFolderPath,
      monitored: true,
      addOptions,
    }));
    if (!created || typeof created.id !== 'number') throw new ClientError(this.app, 'invalid JSON');
    return created.id;
  }

  /** Adds a looked-up title at an exact existing folder (phase 5: link a folder no app owns), monitored, no search. */
  async addTitleAt(r: LookupResult, o: { path: string; qualityProfileId: number }): Promise<number> {
    const addOptions = this.app === 'sonarr'
      ? { monitor: 'none', searchForMissingEpisodes: false, searchForCutoffUnmetEpisodes: false }
      : { monitor: 'movieOnly', searchForMovie: false };
    const path = o.path.replace(/\/+$/, '');
    const created = asObj(await this.write('POST', this.titlesPath(), {
      ...r.raw,
      qualityProfileId: o.qualityProfileId,
      path,
      rootFolderPath: path.replace(/\/[^/]*$/, ''),
      monitored: true,
      addOptions,
    }));
    if (!created || typeof created.id !== 'number') throw new ClientError(this.app, 'invalid JSON');
    return created.id;
  }

  /**
   * Adds a requested title with a search started (phase 6b). Sonarr: only the requested seasons are monitored (all but specials
   * for 'all', which also monitors new seasons); season folders on.
   */
  async addRequested(r: LookupResult, o: { rootFolderPath: string; qualityProfileId: number; seasons?: 'all' | number[] }): Promise<number> {
    let body: Record<string, unknown>;
    if (this.app === 'sonarr') {
      const wanted = o.seasons ?? 'all';
      const seasons = (Array.isArray(r.raw.seasons) ? r.raw.seasons : []).map((x) => {
        const n = asObj(x)?.seasonNumber;
        const season = typeof n === 'number' ? n : -1;
        return { seasonNumber: season, monitored: wanted === 'all' ? season > 0 : wanted.includes(season) };
      });
      body = {
        ...r.raw, seasons, qualityProfileId: o.qualityProfileId, rootFolderPath: o.rootFolderPath, monitored: true, seasonFolder: true,
        monitorNewItems: wanted === 'all' ? 'all' : 'none',
        // 'skip' keeps the season flags above; 'none' would unmonitor every season after the add (Sonarr v4).
        addOptions: { monitor: 'skip', searchForMissingEpisodes: true, searchForCutoffUnmetEpisodes: false },
      };
    } else {
      body = { ...r.raw, qualityProfileId: o.qualityProfileId, rootFolderPath: o.rootFolderPath, monitored: true, addOptions: { monitor: 'movieOnly', searchForMovie: true } };
    }
    const created = asObj(await this.write('POST', this.titlesPath(), body));
    if (!created || typeof created.id !== 'number') throw new ClientError(this.app, 'invalid JSON');
    return created.id;
  }

  /** Monitors more seasons of an existing series (never unmonitors); 'all' also monitors new seasons. */
  async monitorSeasons(seriesId: number, seasons: 'all' | number[]): Promise<void> {
    if (this.app !== 'sonarr') throw new ClientError(this.app, 'seasons are a Sonarr call');
    const o = asObj(await this.get(`/api/v3/series/${seriesId}`));
    if (!o) throw new ClientError(this.app, 'invalid JSON');
    const list = (Array.isArray(o.seasons) ? o.seasons : []).map((x) => {
      const s = asObj(x) ?? {};
      const n = typeof s.seasonNumber === 'number' ? s.seasonNumber : -1;
      const want = seasons === 'all' ? n > 0 : seasons.includes(n);
      return { ...s, monitored: s.monitored === true || want };
    });
    await this.write('PUT', `/api/v3/series/${seriesId}?moveFiles=false`, {
      ...o, seasons: list, monitored: true, ...(seasons === 'all' ? { monitorNewItems: 'all' } : {}),
    });
  }

  /** Starts a search: movies, a whole series, or the given seasons. */
  async searchTitle(id: number, seasons?: number[]): Promise<void> {
    if (this.app === 'radarr') {
      await this.write('POST', '/api/v3/command', { name: 'MoviesSearch', movieIds: [id] });
      return;
    }
    if (!seasons?.length) {
      await this.write('POST', '/api/v3/command', { name: 'SeriesSearch', seriesId: id });
      return;
    }
    for (const seasonNumber of seasons) await this.write('POST', '/api/v3/command', { name: 'SeasonSearch', seriesId: id, seasonNumber });
  }

  /** A series' seasons with aired and on-disk episode counts (statistics as Sonarr reports them). */
  async seasonsOf(seriesId: number): Promise<{ season: number; monitored: boolean; aired: number; onDisk: number }[]> {
    const o = asObj(await this.get(`/api/v3/series/${seriesId}`));
    if (!o) throw new ClientError(this.app, 'invalid JSON');
    return (Array.isArray(o.seasons) ? o.seasons : []).map((x) => {
      const s = asObj(x) ?? {};
      const st = asObj(s.statistics) ?? {};
      return {
        season: typeof s.seasonNumber === 'number' ? s.seasonNumber : -1, monitored: s.monitored === true,
        aired: typeof st.episodeCount === 'number' ? st.episodeCount : 0, onDisk: typeof st.episodeFileCount === 'number' ? st.episodeFileCount : 0,
      };
    });
  }

  /** Radarr: the movie is out (released, or available by Radarr's own rule). */
  async released(id: number): Promise<boolean> {
    const o = asObj(await this.get(`${this.titlesPath()}/${id}`));
    return o?.status === 'released' || o?.isAvailable === true;
  }

  async episodes(seriesId: number): Promise<EpisodeInfo[]> {
    if (this.app !== 'sonarr') throw new ClientError(this.app, 'episodes are a Sonarr call');
    const out: EpisodeInfo[] = [];
    for (const r of await this.list(`/api/v3/episode?seriesId=${seriesId}`)) {
      const o = asObj(r);
      if (!o || typeof o.id !== 'number' || typeof o.seasonNumber !== 'number' || typeof o.episodeNumber !== 'number') continue;
      out.push({
        id: o.id, season: o.seasonNumber, episode: o.episodeNumber, absolute: typeof o.absoluteEpisodeNumber === 'number' ? o.absoluteEpisodeNumber : null,
        title: str(o.title),
        runtimeMin: typeof o.runtime === 'number' && o.runtime > 0 ? o.runtime : null,
      });
    }
    return out;
  }

  private sonarrOnly(): void {
    if (this.app !== 'sonarr') throw new ClientError(this.app, 'shows are a Sonarr call');
  }

  /** The show page header and season counts; null when Sonarr has no such series (404). */
  async series(id: number): Promise<SeriesFacts | null> {
    this.sonarrOnly();
    let raw: unknown;
    try {
      raw = await this.get(`/api/v3/series/${id}`);
    } catch (e: unknown) {
      if (e instanceof ClientError && e.status === 404) return null;
      throw e;
    }
    const o = asObj(raw);
    if (!o || typeof o.id !== 'number') throw new ClientError(this.app, 'invalid JSON');
    const n = (v: unknown): number => (typeof v === 'number' ? v : 0);
    const images = Array.isArray(o.images) ? o.images.map(asObj) : [];
    return {
      id: o.id, title: str(o.title) ?? '', year: typeof o.year === 'number' && o.year > 0 ? o.year : null, status: str(o.status) ?? '',
      network: str(o.network) || null, runtimeMin: typeof o.runtime === 'number' && o.runtime > 0 ? o.runtime : null,
      certification: str(o.certification) || null, overview: str(o.overview) || null, path: str(o.path) ?? '',
      qualityProfileId: n(o.qualityProfileId), monitored: o.monitored === true, sizeBytes: n(asObj(o.statistics)?.sizeOnDisk),
      seasons: (Array.isArray(o.seasons) ? o.seasons : []).map((x) => {
        const s = asObj(x) ?? {};
        const st = asObj(s.statistics) ?? {};
        return {
          season: typeof s.seasonNumber === 'number' ? s.seasonNumber : -1, monitored: s.monitored === true,
          aired: n(st.episodeCount), onDisk: n(st.episodeFileCount), total: n(st.totalEpisodeCount), sizeBytes: n(st.sizeOnDisk),
        };
      }),
      posterRemoteUrl: str(images.find((i) => i?.coverType === 'poster')?.remoteUrl) ?? null,
    };
  }

  async episodeList(seriesId: number): Promise<EpisodeRow[]> {
    this.sonarrOnly();
    const out: EpisodeRow[] = [];
    for (const r of await this.list(`/api/v3/episode?seriesId=${seriesId}`)) {
      const o = asObj(r);
      if (!o || typeof o.id !== 'number' || typeof o.seasonNumber !== 'number' || typeof o.episodeNumber !== 'number') continue;
      out.push({
        id: o.id, season: o.seasonNumber, episode: o.episodeNumber, title: str(o.title), airDateUtc: str(o.airDateUtc),
        monitored: o.monitored === true, hasFile: o.hasFile === true,
        episodeFileId: typeof o.episodeFileId === 'number' && o.episodeFileId > 0 ? o.episodeFileId : null, overview: str(o.overview),
      });
    }
    return out;
  }

  /** The series' files with quality and media info; `episodeIds` is filled by the caller from the episode list. */
  async episodeFiles(seriesId: number): Promise<EpisodeFileView[]> {
    this.sonarrOnly();
    const out: EpisodeFileView[] = [];
    for (const r of await this.list(`/api/v3/episodefile?seriesId=${seriesId}`)) {
      const o = asObj(r);
      if (!o || typeof o.id !== 'number' || typeof o.path !== 'string') continue;
      out.push({ ...fileView(o, o.path), episodeIds: [] });
    }
    return out;
  }

  /** Sonarr's history for one episode, newest first. */
  async episodeHistory(episodeId: number): Promise<ShowHistoryEvent[]> {
    this.sonarrOnly();
    const raw = asObj(await this.get(`/api/v3/history?episodeId=${episodeId}&pageSize=50&sortKey=date&sortDirection=descending`));
    return historyEvents(Array.isArray(raw?.records) ? raw.records : []);
  }

  /** A show or movie page command's state (both apps). */
  async commandState(id: number): Promise<CommandState> {
    const o = asObj(await this.get(`/api/v3/command/${id}`));
    if (!o) throw new ClientError(this.app, 'invalid JSON');
    const status = str(o.status) ?? '';
    const state: CommandState['state'] = status === 'queued' ? 'queued' : status === 'started' ? 'running'
      : status === 'completed' ? 'done' : ['failed', 'aborted', 'cancelled', 'orphaned'].includes(status) ? 'failed' : 'running';
    return { id, state, message: state === 'done' || state === 'failed' ? str(o.message) : null };
  }

  /** The show page's monitor switch for the whole series: only `monitored` changes. */
  async setSeriesMonitored(id: number, monitored: boolean): Promise<void> {
    this.sonarrOnly();
    const o = asObj(await this.get(`/api/v3/series/${id}`));
    if (!o) throw new ClientError(this.app, 'invalid JSON');
    await this.write('PUT', `/api/v3/series/${id}?moveFiles=false`, { ...o, monitored });
  }

  /** One season's monitor switch: only that season's `monitored` changes. */
  async setSeasonMonitored(id: number, season: number, monitored: boolean): Promise<void> {
    this.sonarrOnly();
    const o = asObj(await this.get(`/api/v3/series/${id}`));
    if (!o) throw new ClientError(this.app, 'invalid JSON');
    const seasons = (Array.isArray(o.seasons) ? o.seasons : []).map((x) => {
      const s = asObj(x) ?? {};
      return s.seasonNumber === season ? { ...s, monitored } : s;
    });
    await this.write('PUT', `/api/v3/series/${id}?moveFiles=false`, { ...o, seasons });
  }

  async setEpisodesMonitored(episodeIds: number[], monitored: boolean): Promise<void> {
    this.sonarrOnly();
    if (episodeIds.length > MAX_EDIT_IDS) throw new ClientError(this.app, 'too many episodes in one call');
    await this.write('PUT', '/api/v3/episode/monitor', { episodeIds, monitored });
  }

  /** Starts one of the show page's Sonarr commands and returns its id (the page follows it with commandState). */
  async startCommand(body: { name: 'RefreshSeries'; seriesId: number } | { name: 'SeriesSearch'; seriesId: number }
    | { name: 'SeasonSearch'; seriesId: number; seasonNumber: number } | { name: 'EpisodeSearch'; episodeIds: number[] }
    | { name: 'RenameFiles'; seriesId: number; files: number[] }): Promise<number> {
    this.sonarrOnly();
    const o = asObj(await this.write('POST', '/api/v3/command', body));
    if (!o || typeof o.id !== 'number') throw new ClientError(this.app, 'command not accepted');
    return o.id;
  }

  /** What Sonarr would rename for a series, file by file (paths relative to the series folder). */
  async renamePreview(seriesId: number): Promise<RenameItem[]> {
    this.sonarrOnly();
    return (await this.list(`/api/v3/rename?seriesId=${seriesId}`)).flatMap((r) => {
      const o = asObj(r);
      if (!o || typeof o.episodeFileId !== 'number') return [];
      return [{
        fileId: o.episodeFileId, season: typeof o.seasonNumber === 'number' ? o.seasonNumber : 0,
        episodes: Array.isArray(o.episodeNumbers) ? o.episodeNumbers.filter((n): n is number => typeof n === 'number') : [],
        existing: str(o.existingPath) ?? '', renamed: str(o.newPath) ?? '',
      }];
    });
  }

  /** Deletes episode files from disk (Manage Episodes). The caller backs Sonarr up first. */
  async deleteEpisodeFiles(fileIds: number[]): Promise<void> {
    this.sonarrOnly();
    if (fileIds.length > MAX_EDIT_IDS) throw new ClientError(this.app, 'too many files in one call');
    await this.write('DELETE', '/api/v3/episodefile/bulk', { episodeFileIds: fileIds });
  }

  /** The fields the show page's Edit changes, as Sonarr has them now. */
  async seriesEdit(id: number): Promise<ShowEdit> {
    this.sonarrOnly();
    const o = asObj(await this.get(`/api/v3/series/${id}`));
    if (!o) throw new ClientError(this.app, 'invalid JSON');
    const type = str(o.seriesType);
    return {
      monitored: o.monitored === true, monitorNewItems: o.monitorNewItems === 'none' ? 'none' : 'all',
      qualityProfileId: typeof o.qualityProfileId === 'number' ? o.qualityProfileId : 0,
      seriesType: type === 'daily' || type === 'anime' ? type : 'standard', seasonFolder: o.seasonFolder === true,
      tags: Array.isArray(o.tags) ? o.tags.filter((t): t is number => typeof t === 'number') : [],
    };
  }

  /** Edit: only the ShowEdit fields change; the rest of the series is sent back as Sonarr gave it. */
  async editSeries(id: number, edit: ShowEdit): Promise<void> {
    this.sonarrOnly();
    const o = asObj(await this.get(`/api/v3/series/${id}`));
    if (!o) throw new ClientError(this.app, 'invalid JSON');
    await this.write('PUT', `/api/v3/series/${id}?moveFiles=false`, { ...o, ...edit });
  }

  /** Deletes the series from Sonarr, its files too when asked. The caller backs Sonarr up first. */
  async deleteSeries(id: number, deleteFiles: boolean, addImportListExclusion: boolean): Promise<void> {
    this.sonarrOnly();
    await this.write('DELETE', `/api/v3/series/${id}?deleteFiles=${deleteFiles}&addImportListExclusion=${addImportListExclusion}`);
  }

  /**
   * The whole series' history, newest first, each event labelled with its episode (S01E14): from `labels` by episodeId
   * (Sonarr v4 leaves the episode out of this answer), else from an embedded episode.
   */
  async seriesHistory(seriesId: number, labels: ReadonlyMap<number, string> = new Map()): Promise<SeriesHistoryEvent[]> {
    this.sonarrOnly();
    const raw = await this.get(`/api/v3/history/series?seriesId=${seriesId}&includeEpisode=true`);
    const rows = (Array.isArray(raw) ? raw : []).slice();
    rows.sort((a, b) => String(asObj(b)?.date ?? '').localeCompare(String(asObj(a)?.date ?? '')));
    const pad = (n: unknown) => (typeof n === 'number' ? String(n).padStart(2, '0') : null);
    return rows.slice(0, 200).flatMap((r) => {
      const [event] = historyEvents([r]);
      if (!event) return [];
      const o = asObj(r);
      const byId = typeof o?.episodeId === 'number' ? labels.get(o.episodeId) : undefined;
      const e = asObj(o?.episode);
      const s = pad(e?.seasonNumber);
      const n = pad(e?.episodeNumber);
      return [{ ...event, episode: byId ?? (s !== null && n !== null ? `S${s}E${n}` : null) }];
    });
  }

  private radarrOnly(): void {
    if (this.app !== 'radarr') throw new ClientError(this.app, 'movies are a Radarr call');
  }

  /** The movie page header and file; null when Radarr has no such movie (404). */
  async movie(id: number): Promise<MovieFacts | null> {
    this.radarrOnly();
    let raw: unknown;
    try {
      raw = await this.get(`/api/v3/movie/${id}`);
    } catch (e: unknown) {
      if (e instanceof ClientError && e.status === 404) return null;
      throw e;
    }
    const o = asObj(raw);
    if (!o || typeof o.id !== 'number') throw new ClientError(this.app, 'invalid JSON');
    const images = Array.isArray(o.images) ? o.images.map(asObj) : [];
    const f = asObj(o.movieFile);
    return {
      id: o.id, title: str(o.title) ?? '', year: typeof o.year === 'number' && o.year > 0 ? o.year : null, status: str(o.status) ?? '',
      studio: str(o.studio) || null, runtimeMin: typeof o.runtime === 'number' && o.runtime > 0 ? o.runtime : null,
      certification: str(o.certification) || null, overview: str(o.overview) || null, path: str(o.path) ?? '',
      qualityProfileId: typeof o.qualityProfileId === 'number' ? o.qualityProfileId : 0, monitored: o.monitored === true,
      sizeBytes: typeof o.sizeOnDisk === 'number' ? o.sizeOnDisk : 0, isAvailable: o.isAvailable === true,
      posterRemoteUrl: str(images.find((i) => i?.coverType === 'poster')?.remoteUrl) ?? null,
      file: f && typeof f.id === 'number' && typeof f.path === 'string' ? fileView(f, f.path) : null,
    };
  }

  /** Radarr's history for one movie, newest first. */
  async movieHistory(movieId: number): Promise<ShowHistoryEvent[]> {
    this.radarrOnly();
    const raw = await this.get(`/api/v3/history/movie?movieId=${movieId}`);
    const rows = (Array.isArray(raw) ? raw : []).slice();
    rows.sort((a, b) => String(asObj(b)?.date ?? '').localeCompare(String(asObj(a)?.date ?? '')));
    return historyEvents(rows.slice(0, 50));
  }

  /** The movie page's monitor switch: only `monitored` changes. */
  async setMovieMonitored(id: number, monitored: boolean): Promise<void> {
    this.radarrOnly();
    const o = asObj(await this.get(`/api/v3/movie/${id}`));
    if (!o) throw new ClientError(this.app, 'invalid JSON');
    await this.write('PUT', `/api/v3/movie/${id}?moveFiles=false`, { ...o, monitored });
  }

  async startMovieCommand(body: { name: 'RefreshMovie' | 'MoviesSearch'; movieIds: number[] }): Promise<number> {
    this.radarrOnly();
    const o = asObj(await this.write('POST', '/api/v3/command', body));
    if (!o || typeof o.id !== 'number') throw new ClientError(this.app, 'command not accepted');
    return o.id;
  }

  async title(id: number): Promise<TitleFacts> {
    const o = asObj(await this.get(`${this.titlesPath()}/${id}`));
    if (!o) throw new ClientError(this.app, 'invalid JSON');
    return {
      runtimeMin: typeof o.runtime === 'number' ? o.runtime : null,
      originalLanguage: str(asObj(o.originalLanguage)?.name),
    };
  }

  async qualityProfiles(): Promise<QualityProfile[]> {
    return (await this.list('/api/v3/qualityprofile')) as QualityProfile[];
  }

  async qualityProfileSchema(): Promise<QualityProfile> {
    const o = asObj(await this.get('/api/v3/qualityprofile/schema'));
    if (!o) throw new ClientError(this.app, 'invalid JSON');
    return o as QualityProfile;
  }

  async customFormats(): Promise<CustomFormat[]> {
    return (await this.list('/api/v3/customformat')) as CustomFormat[];
  }

  /** The specification templates the app offers for a custom format. */
  async customFormatSchema(): Promise<unknown[]> {
    return this.list('/api/v3/customformat/schema');
  }

  async saveQualityProfile(p: QualityProfile): Promise<QualityProfile> {
    return this.save('/api/v3/qualityprofile', p) as Promise<QualityProfile>;
  }

  async saveCustomFormat(f: CustomFormat): Promise<CustomFormat> {
    return this.save('/api/v3/customformat', f) as Promise<CustomFormat>;
  }

  /** The title's files as the app records them (episode files / movie files). */
  async files(titleId: number): Promise<ArrFile[]> {
    const path = this.app === 'sonarr' ? `/api/v3/episodefile?seriesId=${titleId}` : `/api/v3/moviefile?movieId=${titleId}`;
    const out: ArrFile[] = [];
    for (const r of await this.list(path)) {
      const o = asObj(r);
      if (o && typeof o.id === 'number' && typeof o.path === 'string') out.push({ id: o.id, path: o.path, bytes: typeof o.size === 'number' ? o.size : 0 });
    }
    return out;
  }

  /** Deletes files the app owns, through the app (proof Q2: both apps take a bulk call). The only file delete Brigarr has. */
  async deleteFiles(fileIds: number[]): Promise<void> {
    if (fileIds.length === 0) return;
    if (fileIds.length > MAX_EDIT_IDS) throw new ClientError(this.app, 'too many files in one call');
    if (this.app === 'sonarr') await this.write('DELETE', '/api/v3/episodefile/bulk', { episodeFileIds: fileIds });
    else await this.write('DELETE', '/api/v3/moviefile/bulk', { movieFileIds: fileIds });
  }

  /** Removes the entry and never its files (proof Q1). There is deliberately no way to ask for the files too. */
  async removeTitle(id: number, o: { exclude: boolean }): Promise<void> {
    const flag = this.app === 'sonarr' ? 'addImportListExclusion' : 'addImportExclusion';
    await this.write('DELETE', `${this.titlesPath()}/${id}?deleteFiles=false&${flag}=${o.exclude}`);
  }

  /** Points the entry at another folder without moving anything (proof Q4: the app rewrites its file records to it). */
  async repoint(id: number, path: string): Promise<void> {
    const o = asObj(await this.get(`${this.titlesPath()}/${id}`));
    if (!o) throw new ClientError(this.app, 'invalid JSON');
    await this.write('PUT', `${this.titlesPath()}/${id}?moveFiles=false`, { ...o, path });
  }

  /** Asks the app to rescan one title and waits until it has (proof Q3: missing files drop out). */
  async rescan(id: number, timeoutMs = 300_000): Promise<void> {
    const body = this.app === 'sonarr' ? { name: 'RescanSeries', seriesId: id } : { name: 'RescanMovie', movieId: id };
    const queued = asObj(await this.write('POST', '/api/v3/command', body));
    if (!queued || typeof queued.id !== 'number') throw new ClientError(this.app, 'rescan failed');
    for (let waited = 0; waited <= timeoutMs; waited += this.pollMs) {
      const status = asObj(await this.get(`/api/v3/command/${queued.id}`))?.status;
      if (status === 'completed') return;
      if (status === 'failed' || status === 'aborted') break;
      await this.sleep(this.pollMs);
    }
    throw new ClientError(this.app, 'rescan failed');
  }

  private async save(base: string, item: { id?: number }): Promise<Record<string, unknown>> {
    const hasId = typeof item.id === 'number';
    const o = asObj(await this.write(hasId ? 'PUT' : 'POST', hasId ? `${base}/${item.id}` : base, item));
    if (!o) throw new ClientError(this.app, 'invalid JSON');
    return o;
  }
}
