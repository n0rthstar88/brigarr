import type { RequestState, Seasons } from '@brigarr/contracts';
import type { ArrWriter, QueueItem } from '@brigarr/clients';
import type { RequestRow } from './request-service';
import type { WritesOn } from './writes';

/**
 * Moves approved requests along from what the apps say: queue (downloading, checking), held copies (finding the best
 * version), files (ready / partly ready), release state (waiting for release). Re-searches every 6 hours while searching.
 */

type App = 'sonarr' | 'radarr';
export interface TrackerDeps {
  requests: { tracked(): RequestRow[]; update(id: number, f: Partial<RequestRow>): RequestRow };
  arr: Record<App, Pick<ArrWriter, 'queue' | 'files' | 'seasonsOf' | 'released' | 'searchTitle'>>;
  /** Download ids of held copies waiting for a decision. */
  heldDownloadIds(): Set<string>;
  writesOn: () => WritesOn;
  now?: () => Date;
}

const RESEARCH_MS = 6 * 3_600_000;
const IMPORTING = new Set(['importPending', 'importBlocked', 'importing']);
/** A failed download leaves the queue soon; it is a search, not a download. */
const FAILED = new Set(['failedPending', 'failed']);
const round = (n: number) => Math.round(n * 100) / 100;

/** Where an approved request stands right now, from what the apps say (phase 9: the Seerr import asks the same question). */
export async function currentState(r: Pick<RequestRow, 'kind' | 'app_id' | 'seasons_json'>, queue: QueueItem[], held: Set<string>, arr: TrackerDeps['arr']): Promise<Partial<RequestRow>> {
  const app: App = r.kind === 'movie' ? 'radarr' : 'sonarr';
  const mine = queue.filter((x) => x.titleId === r.app_id && !FAILED.has(x.state));
  if (mine.some((x) => x.downloadId !== null && held.has(x.downloadId))) return { state: 'finding', progress: null, eta_sec: null };
  if (mine.some((x) => IMPORTING.has(x.state))) return { state: 'checking', progress: null, eta_sec: null };
  if (mine.length) {
    const size = mine.reduce((n, x) => n + (x.sizeBytes ?? 0), 0);
    const left = mine.reduce((n, x) => n + (x.leftBytes ?? 0), 0);
    const etas = mine.map((x) => x.etaSec ?? null).filter((x): x is number => x !== null);
    return { state: 'downloading', progress: size > 0 ? round(1 - left / size) : null, eta_sec: etas.length ? Math.max(...etas) : null };
  }
  if (app === 'radarr') {
    if ((await arr.radarr.files(r.app_id!)).length > 0) return { state: 'ready', progress: null, eta_sec: null };
    if (!(await arr.radarr.released(r.app_id!))) return { state: 'waiting-release', progress: null, eta_sec: null };
  } else {
    const wanted = (r.seasons_json ? JSON.parse(r.seasons_json) : 'all') as Seasons;
    const seasons = (await arr.sonarr.seasonsOf(r.app_id!)).filter((s) => (wanted === 'all' ? s.season > 0 : wanted.includes(s.season)));
    const aired = seasons.filter((s) => s.aired > 0);
    if (aired.length && aired.every((s) => s.onDisk >= s.aired)) return { state: 'ready', progress: null, eta_sec: null };
    if (seasons.some((s) => s.onDisk > 0)) return { state: 'partly', progress: null, eta_sec: null };
    if (seasons.length && aired.length === 0) return { state: 'waiting-release', progress: null, eta_sec: null };
  }
  return { state: 'searching', progress: null, eta_sec: null };
}

export function createRequestTracker(deps: TrackerDeps) {
  const now = deps.now ?? (() => new Date());

  let running: Promise<void> | null = null;
  /** One round at a time (a slow app must not start a second, overlapping round). */
  function trackOnce(): Promise<void> {
    if (!running) running = runRound().finally(() => { running = null; });
    return running;
  }

  async function runRound(): Promise<void> {
    const rows = deps.requests.tracked().filter((r) => r.app_id !== null);
    if (!rows.length) return;
    const held = deps.heldDownloadIds();
    const queues = new Map<App, QueueItem[] | null>();
    for (const app of ['sonarr', 'radarr'] as const) {
      if (!rows.some((r) => (r.kind === 'movie') === (app === 'radarr'))) continue;
      queues.set(app, await deps.arr[app].queue().catch(() => null));
    }
    for (const r of rows) {
      const app: App = r.kind === 'movie' ? 'radarr' : 'sonarr';
      const queue = queues.get(app);
      if (!queue) continue;
      let f: Partial<RequestRow> | null;
      try {
        f = await currentState(r, queue, held, deps.arr);
      } catch {
        continue; // That app didn't answer for this title: leave it for the next round.
      }
      if (!f) continue;
      const state = f.state as RequestState;
      if (state === 'searching' && r.state === 'searching') {
        const last = r.searched_at ? Date.parse(r.searched_at) : 0;
        if (now().getTime() - last >= RESEARCH_MS && deps.writesOn()[app]) {
          const wanted = (r.seasons_json ? JSON.parse(r.seasons_json) : null) as Seasons | null;
          await deps.arr[app].searchTitle(r.app_id!, Array.isArray(wanted) ? wanted : undefined).catch(() => undefined);
          deps.requests.update(r.id, { searched_at: now().toISOString() });
        }
        continue;
      }
      if (state === r.state && (f.progress ?? null) === r.progress && (f.eta_sec ?? null) === r.eta_sec) continue;
      deps.requests.update(r.id, f);
    }
  }

  return { trackOnce };
}
