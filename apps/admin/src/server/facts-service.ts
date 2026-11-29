import { ClientError, type SonarrClient, type TmdbClient } from '@brigarr/clients';
import type { ClassificationReport, ClassifyFacts, LibraryItem, TmdbFacts } from '@brigarr/contracts';
import type { Database } from './db';

type TmdbStatus = ClassificationReport['tmdb'];

export interface FactsDeps {
  db: Database;
  tmdb: Pick<TmdbClient, 'getMovieFacts' | 'getShowFacts'> | null;
  sonarr: Pick<SonarrClient, 'getEpisodeFileLanguages'>;
  now?: () => Date;
  concurrency?: number;
  ttlDays?: number;
}

/** After this many network failures in a row, stop asking TMDB for this run (each can take the 15 s timeout). */
const MAX_NETWORK_FAILURES = 8;

/** Runs at most `n` tasks at a time. */
function limiter(n: number) {
  let active = 0;
  const queue: Array<() => void> = [];
  const next = () => {
    if (active >= n) return;
    const start = queue.shift();
    if (start) start();
  };
  return function run<T>(task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      queue.push(() => {
        active++;
        task().then(resolve, reject).finally(() => {
          active--;
          next();
        });
      });
      next();
    });
  };
}

/** Languages present in every file, in the first file's order; null when there are no files. */
function sharedLanguages(files: string[][]): string[] | null {
  if (files.length === 0) return null;
  return files[0]!.filter((lang) => files.every((f) => f.includes(lang)));
}

export function createFactsService(deps: FactsDeps) {
  const now = deps.now ?? (() => new Date());
  const ttlMs = (deps.ttlDays ?? 30) * 86_400_000;
  const getTmdb = deps.db.prepare('SELECT json, fetched_at FROM tmdb_cache WHERE kind = ? AND tmdb_id = ?');
  const putTmdb = deps.db.prepare(
    `INSERT INTO tmdb_cache (kind, tmdb_id, json, fetched_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(kind, tmdb_id) DO UPDATE SET json = excluded.json, fetched_at = excluded.fetched_at`,
  );
  const getAudio = deps.db.prepare('SELECT marker, json FROM audio_cache WHERE series_key = ?');
  const putAudio = deps.db.prepare(
    `INSERT INTO audio_cache (series_key, marker, json) VALUES (?, ?, ?)
     ON CONFLICT(series_key) DO UPDATE SET marker = excluded.marker, json = excluded.json`,
  );

  async function gather(items: LibraryItem[]): Promise<{ facts: Map<string, ClassifyFacts>; tmdb: TmdbStatus }> {
    const run = limiter(deps.concurrency ?? 4);
    let stop: 'auth' | 'rate' | 'down' | null = null;
    let attempted = 0;
    let networkFailed = 0;
    let inARow = 0;

    async function tmdbFacts(item: LibraryItem): Promise<TmdbFacts | null> {
      if (item.tmdbId === null) return null;
      const kind = item.kind === 'movie' ? 'movie' : 'tv';
      const id = item.tmdbId;
      const row = getTmdb.get(kind, id) as { json: string; fetched_at: string } | undefined;
      const cached = row ? (JSON.parse(row.json) as TmdbFacts) : null;
      const fresh = row !== undefined && now().getTime() - Date.parse(row.fetched_at) < ttlMs;
      if (fresh || !deps.tmdb) return cached;
      const tmdb = deps.tmdb;
      return run(async () => {
        if (stop) return cached;
        attempted++;
        try {
          const facts = kind === 'movie' ? await tmdb.getMovieFacts(id) : await tmdb.getShowFacts(id);
          putTmdb.run(kind, id, JSON.stringify(facts), now().toISOString());
          inARow = 0;
          return facts;
        } catch (e) {
          const status = e instanceof ClientError ? e.status : null;
          if (status === 404) {
            // TMDB no longer has this id: remember that (as null) so it isn't asked again every refresh.
            putTmdb.run(kind, id, 'null', now().toISOString());
            inARow = 0;
            return null;
          }
          if (status === 401) stop = 'auth';
          else if (status === 429) stop ??= 'rate';
          else if (status === null || status >= 500) {
            networkFailed++;
            if (++inARow >= MAX_NETWORK_FAILURES) stop ??= 'down';
          }
          return cached;
        }
      });
    }

    async function audio(item: LibraryItem): Promise<string[] | null> {
      if (item.kind !== 'show' || !item.hasFiles) return null;
      const marker = String(item.sizeOnDisk);
      const row = getAudio.get(item.key) as { marker: string; json: string } | undefined;
      if (row && row.marker === marker) return JSON.parse(row.json) as string[] | null;
      return run(async () => {
        try {
          const langs = sharedLanguages(await deps.sonarr.getEpisodeFileLanguages(item.sourceId));
          putAudio.run(item.key, marker, JSON.stringify(langs));
          return langs;
        } catch {
          return null;
        }
      });
    }

    const entries = await Promise.all(
      items.map(async (item) => {
        const [tmdb, audioLanguages] = await Promise.all([tmdbFacts(item), audio(item)]);
        return [item.key, { tmdb, audioLanguages }] as const;
      }),
    );

    let status: TmdbStatus;
    if (!deps.tmdb) status = { enabled: false, ok: true, message: null };
    else if (stop === 'auth') status = { enabled: true, ok: false, message: 'TMDB refused the token' };
    else if (stop === 'rate') status = { enabled: true, ok: false, message: 'TMDB rate limit, trying again next refresh' };
    else if (stop === 'down' || (attempted > 0 && networkFailed === attempted)) {
      status = { enabled: true, ok: false, message: 'TMDB unreachable' };
    }
    else status = { enabled: true, ok: true, message: null };
    return { facts: new Map(entries), tmdb: status };
  }

  return { gather };
}

export type FactsService = ReturnType<typeof createFactsService>;
