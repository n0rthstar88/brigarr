import type { ArrRelease, ArrWriter } from '@brigarr/clients';
import type { Release, ReleaseTarget } from '@brigarr/contracts';
import { ConflictError, type Lock } from './apply-service';
import type { AdminSession } from './auth-types';
import { BadRequestError } from './classification-service';
import type { Database } from './db';
import { APP_NAME, errText, type App } from './held-files';
import { WRITES_OFF, type WritesOn } from './writes';

/**
 * Pick another release (spec 6.8): the apps' interactive search, and a grab through the app so the download goes
 * through SABnzbd, the hook and the check like every other. A grab changes no app settings or library files, so it
 * makes no app backup; it is still an app write (writes on, the lock, change_log).
 */

export type ReleaseArr = Pick<ArrWriter, 'releases' | 'grab'>;

export interface ReleaseServiceDeps {
  arr: Record<App, ReleaseArr>;
  lock: Lock;
  writesOn: () => WritesOn;
  db: Database;
  now?: () => Date;
}

export interface ReleaseService {
  list(t: ReleaseTarget): Promise<Release[]>;
  /** `anyway`: a release the app rejected may be grabbed too (never a blocklisted one); the show page's Grab anyway. */
  grab(t: ReleaseTarget, r: { guid: string; indexerId: number; anyway?: boolean }, who: AdminSession): Promise<void>;
}

const LABEL = 'Picking a release';
const CANT_PICK = "This release can't be picked";
const BLOCKLISTED = "Blocklisted releases can't be grabbed here.";

/** Used when the app sends no quality weight: higher is better. */
function fixedRank(quality: string): number {
  if (/2160p/i.test(quality)) return 4;
  if (/1080p/i.test(quality)) return 3;
  if (/720p/i.test(quality)) return 2;
  if (/480p|576p|SDTV|DVD/i.test(quality)) return 1;
  return 0;
}

/** Like the apps: allowed first, then score, then quality (the app's own weight when it sends one for all), then newest. */
function sortReleases(list: ArrRelease[]): ArrRelease[] {
  const byWeight = list.length > 0 && list.every((r) => r.qualityWeight !== null);
  const rank = (r: ArrRelease): number => (byWeight ? r.qualityWeight! : fixedRank(r.quality));
  return [...list].sort((a, b) =>
    Number(b.allowed) - Number(a.allowed) || b.score - a.score || rank(b) - rank(a) || a.ageDays - b.ageDays);
}

const toRelease = ({ qualityWeight: _w, seriesId: _s, episodeIds: _e, ...r }: ArrRelease): Release => r;

/** How long a listed result stays good for a grab without searching again (the apps keep theirs about 30 min). */
const CACHE_MS = 15 * 60_000;
/** Every part of the target: a guid allowed for one target is never grabbed under another. */
const cacheKey = (t: ReleaseTarget): string => `${t.app}:${t.titleId}:${t.season ?? ''}:${t.episodeId ?? ''}`;

export function createReleaseService(deps: ReleaseServiceDeps): ReleaseService {
  const now = deps.now ?? (() => new Date());
  const insertLog = deps.db.prepare(
    'INSERT INTO change_log (at, who_sub, who_name, action, target, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  const cache = new Map<string, { at: number; releases: ArrRelease[] }>();

  function titleName(app: App, id: number): string | null {
    const row = deps.db.prepare('SELECT json FROM library_items WHERE key = ?').get(`${app}:${id}`) as { json: string } | undefined;
    if (!row) return null;
    try {
      const title = (JSON.parse(row.json) as { title?: unknown }).title;
      return typeof title === 'string' ? title : null;
    } catch {
      return null;
    }
  }

  function query(t: ReleaseTarget): { titleId: number; season?: number; episodeId?: number } {
    if (t.app === 'radarr') return { titleId: t.titleId };
    if (t.season === undefined && t.episodeId === undefined) throw new BadRequestError('Pick a season or an episode to search.');
    if (t.season !== undefined && t.episodeId !== undefined) throw new BadRequestError('Pick a season or an episode, not both.');
    return t.episodeId !== undefined ? { titleId: t.titleId, episodeId: t.episodeId } : { titleId: t.titleId, season: t.season! };
  }

  /** Searches (never under the lock) and keeps the answer for a later grab of the same target. */
  async function search(t: ReleaseTarget): Promise<ArrRelease[]> {
    const q = query(t);
    let found: ArrRelease[];
    try {
      found = await deps.arr[t.app].releases(q);
    } catch {
      // Searches are slow and indexers flaky; the page offers Try again. Upstream text never reaches the browser.
      throw new ConflictError(`${APP_NAME[t.app]} could not search for releases. Try again.`);
    }
    // Sonarr searches an episode by its id alone: an episode of another show would name the wrong show everywhere.
    if (t.app === 'sonarr' && found.some((r) => r.seriesId !== null && r.seriesId !== t.titleId)) {
      throw new BadRequestError('That episode is not part of this show.');
    }
    const sorted = sortReleases(found);
    cache.set(cacheKey(t), { at: now().getTime(), releases: sorted });
    return sorted;
  }

  async function recent(t: ReleaseTarget): Promise<ArrRelease[]> {
    const hit = cache.get(cacheKey(t));
    const age = hit ? now().getTime() - hit.at : Infinity;
    return hit && age >= 0 && age <= CACHE_MS ? hit.releases : search(t);
  }

  async function list(t: ReleaseTarget): Promise<Release[]> {
    return (await search(t)).map(toRelease);
  }

  async function grab(t: ReleaseTarget, r: { guid: string; indexerId: number; anyway?: boolean }, who: AdminSession): Promise<void> {
    query(t);
    if (!deps.writesOn()[t.app]) throw new BadRequestError(WRITES_OFF);
    // Only what the app offered for this target lately, and would download: a stale or rejected pick is refused.
    const found = (await recent(t)).find((x) => x.guid === r.guid && x.indexerId === r.indexerId);
    if (!found || (!found.allowed && !r.anyway)) throw new BadRequestError(CANT_PICK);
    if (!found.allowed && found.rejections.some((x) => /blocklist/i.test(x))) throw new BadRequestError(BLOCKLISTED);
    const anyway = !found.allowed ? { anyway: true, rejections: found.rejections } : {};
    // The lock covers the write only (the search above can take two minutes).
    const release = deps.lock.tryAcquire({ kind: 'downloads', planKind: null, label: LABEL });
    if (!release) throw new ConflictError('Another change is still running.', deps.lock.holder());
    try {
      const target = `${t.app}:${t.titleId}`;
      const after = {
        app: t.app, title: titleName(t.app, t.titleId),
        ...(t.season !== undefined ? { season: t.season } : {}), ...(t.episodeId !== undefined ? { episodeId: t.episodeId } : {}),
        release: found.title, indexer: found.indexer, ...anyway,
      };
      const log = (a: unknown) => insertLog.run(now().toISOString(), who.sub, who.name, 'downloads.grab', target, null, JSON.stringify(a));
      try {
        await deps.arr[t.app].grab({ guid: found.guid, indexerId: found.indexerId });
      } catch (e: unknown) {
        log({ ...after, failed: errText(e) });
        throw new ConflictError(`${APP_NAME[t.app]} did not take the release. Try again.`);
      }
      log(after);
    } finally {
      release();
    }
  }

  return { list, grab };
}
