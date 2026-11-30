import type { RequestState, Seasons } from '@brigarr/contracts';
import { ClientError, type SeerrRequest } from '@brigarr/clients';
import type { ImportedRequest } from './request-service';

/**
 * Phase 9: Seerr's request history → Brigarr requests. Pure mapping: the caller supplies titles and the live state of
 * anything still in progress, then hands the rows to `importRows` (which groups people asking for the same title).
 */

export interface ImportReport {
  total: number;
  byState: Record<string, number>;
  people: number;
  skipped: { seerrId: number; why: string }[];
  untracked: { seerrId: number; title: string }[];
}

export interface PlanDeps {
  /** False when Jellyfin no longer has this account (deleted since); errors other than "not found" should throw. */
  personExists(jellyfinId: string): Promise<boolean>;
  titleOf(kind: 'movie' | 'tv', tmdbId: number): Promise<{ title: string; year: number | null } | null>;
  libraryTitle(kind: 'movie' | 'show', tmdbId: number, tvdbId: number | null): { title: string; year: number | null } | null;
  /** Where an in-progress request stands now (the tracker's own check); throws when the app no longer has the title. */
  stateOf(kind: 'movie' | 'show', appId: number, seasons: Seasons | null): Promise<RequestState | null>;
}

// Seerr's request status (1 pending, 2 approved, 3 declined, 4 failed, 5 completed) and media status (4 partly, 5 available).
const PENDING = 1;
const DECLINED = 3;
const COMPLETED = 5;
const AVAILABLE = 5;

export async function planImport(reqs: SeerrRequest[], deps: PlanDeps): Promise<{ rows: ImportedRequest[]; report: ImportReport }> {
  const report: ImportReport = { total: reqs.length, byState: {}, people: 0, skipped: [], untracked: [] };
  const rows: ImportedRequest[] = [];
  const titles = new Map<string, { title: string; year: number | null } | null>();
  const known = new Map<string, boolean>();
  for (const r of reqs) {
    const jf = r.requestedBy.jellyfinUserId;
    if (!jf) { report.skipped.push({ seerrId: r.id, why: 'no Jellyfin account' }); continue; }
    if (!known.has(jf)) known.set(jf, await deps.personExists(jf));
    if (!known.get(jf)) { report.skipped.push({ seerrId: r.id, why: 'not in Jellyfin' }); continue; }
    const kind = r.type === 'movie' ? 'movie' : 'show';
    const seasons: Seasons | null = kind === 'show' ? (r.seasons.length ? [...new Set(r.seasons)].sort((a, b) => a - b) : 'all') : null;
    const key = `${r.type}:${r.media.tmdbId}`;
    if (!titles.has(key)) titles.set(key, deps.libraryTitle(kind, r.media.tmdbId, r.media.tvdbId) ?? (await deps.titleOf(r.type, r.media.tmdbId)));
    const t = titles.get(key)!;
    if (!t) { report.skipped.push({ seerrId: r.id, why: 'title not found' }); continue; }

    let state: RequestState;
    let appId = r.media.externalServiceId;
    if (r.status === DECLINED) state = 'declined';
    else if (r.status === PENDING) state = 'requested';
    // Done in Seerr's eyes: ready, without asking the app (a file deleted since must never be searched for again).
    else if (r.status === COMPLETED || r.media.status === AVAILABLE) state = 'ready';
    else {
      let live: RequestState | null = null;
      if (appId !== null) {
        try {
          live = await deps.stateOf(kind, appId, seasons);
        } catch {
          live = null;
        }
      }
      if (live) state = live;
      else {
        // Nothing to follow it by: back to "requested", so an Owner/Admin can approve it again (adopting the title if it's there).
        state = 'requested';
        appId = null;
        report.untracked.push({ seerrId: r.id, title: t.title });
      }
    }
    rows.push({
      seerrId: r.id, kind, tmdbId: r.media.tmdbId, tvdbId: r.media.tvdbId, title: t.title, year: t.year, seasons, state, appId,
      createdAt: r.createdAt, requester: { jellyfinId: jf, name: r.requestedBy.displayName || 'Guest' },
    });
    report.byState[state] = (report.byState[state] ?? 0) + 1;
  }
  report.people = new Set(rows.map((r) => r.requester.jellyfinId)).size;
  return { rows, report };
}

/** PlanDeps.personExists from a Jellyfin user lookup: Jellyfin answers 400 (or 404) for an id it doesn't have. */
export function existsIn(user: (id: string) => Promise<unknown>): (id: string) => Promise<boolean> {
  return async (id) => {
    try {
      await user(id);
      return true;
    } catch (e) {
      if (e instanceof ClientError && (e.status === 400 || e.status === 404)) return false;
      throw e;
    }
  };
}

/** The preview/apply text: counts first, then every row it couldn't bring over or can't follow. */
export function formatReport(report: ImportReport, applied?: { created: number; followed: number; already: number }): string {
  const lines = [
    `Seerr requests: ${report.total} · people: ${report.people}`,
    `By state: ${Object.entries(report.byState).sort(([a], [b]) => a.localeCompare(b)).map(([s, n]) => `${s} ${n}`).join(', ') || 'none'}`,
    `Skipped: ${report.skipped.length}`,
    ...report.skipped.map((s) => `  - Seerr #${s.seerrId}: ${s.why}`),
    `Can't track (state from Seerr): ${report.untracked.length}`,
    ...report.untracked.map((u) => `  - Seerr #${u.seerrId}: ${u.title}`),
  ];
  if (applied) lines.push(`Applied: ${applied.created} new requests, ${applied.followed} followers, ${applied.already} already imported`);
  else lines.push('Preview only: nothing was written.');
  return `${lines.join('\n')}\n`;
}
