import type { LibraryItem, RequestState, Seasons } from '@brigarr/contracts';
import { ArrWriter, JellyfinGuest, SeerrWriter, type QueueItem } from '@brigarr/clients';
import { startup } from './boot';
import { createDownloadsDb } from './downloads-db';
import { createRequestService } from './request-service';
import { currentState } from './request-tracker';
import { createLock } from './apply-service';
import { ALL_WRITES_OFF } from './writes';
import { existsIn, formatReport, planImport } from './seerr-import';

/**
 * Phase 9: `node dist/server/seerr-import.js --preview|--apply`, inside the admin container. Preview writes nothing;
 * apply writes only Brigarr's own tables (admin.db) and is safe to run again.
 */

async function main(): Promise<number> {
  const mode = process.argv[2];
  if (mode !== '--preview' && mode !== '--apply') {
    process.stderr.write('usage: seerr-import.js --preview | --apply\n');
    return 2;
  }
  const boot = startup();
  if (!('config' in boot)) {
    process.stderr.write('Brigarr is not set up (locked store or setup not finished).\n');
    return 1;
  }
  const { config, db } = boot;
  if (!config.seerr) {
    process.stderr.write('Seerr is not configured (SEERR_URL / seerr_api_key).\n');
    return 1;
  }
  const seerr = new SeerrWriter({ baseUrl: config.seerr.url, apiKey: config.seerr.apiKey, allowedHosts: new Set() });
  const arr = {
    sonarr: new ArrWriter('sonarr', { baseUrl: config.sonarr.url, apiKey: config.sonarr.apiKey, allowedHosts: new Set() }),
    radarr: new ArrWriter('radarr', { baseUrl: config.radarr.url, apiKey: config.radarr.apiKey, allowedHosts: new Set() }),
  };
  const items = (db.prepare('SELECT json FROM library_items').all() as { json: string }[]).map((r) => JSON.parse(r.json) as LibraryItem);
  const held = new Set(createDownloadsDb(db).listHeld('waiting').map((j) => j.downloadId).filter((x): x is string => x !== null));
  const queues = new Map<'sonarr' | 'radarr', Promise<QueueItem[]>>();
  const queueOf = (app: 'sonarr' | 'radarr') => {
    if (!queues.has(app)) queues.set(app, arr[app].queue());
    return queues.get(app)!;
  };

  const people = new JellyfinGuest({ baseUrl: config.jellyfin.url, apiKey: config.jellyfin.apiKey });
  const { rows, report } = await planImport(await seerr.requests(), {
    personExists: existsIn((id) => people.user(id)),
    titleOf: (kind, tmdbId) => seerr.titleOf(kind, tmdbId),
    libraryTitle: (kind, tmdbId, tvdbId) => {
      const i = items.find((x) => (kind === 'movie' ? x.source === 'radarr' && x.tmdbId === tmdbId : x.source === 'sonarr' && tvdbId !== null && x.tvdbId === tvdbId));
      return i ? { title: i.title, year: i.year ?? null } : null;
    },
    stateOf: async (kind, appId, seasons: Seasons | null) => {
      const app = kind === 'movie' ? 'radarr' : 'sonarr';
      const f = await currentState({ kind, app_id: appId, seasons_json: seasons === null ? null : JSON.stringify(seasons) }, await queueOf(app), held, arr);
      return (f.state as RequestState | undefined) ?? null;
    },
  });

  if (mode === '--preview') {
    process.stdout.write(formatReport(report));
    return 0;
  }
  // The import never talks to the apps: writes off, no people/tmdb lookups needed for importRows.
  const svc = createRequestService({
    db, lock: createLock(), writesOn: () => ALL_WRITES_OFF, arr: arr as never, library: { allItems: () => ({ items }) },
    people: { roleOf: async () => 'disabled' }, tmdb: { rating: async () => null, tvdbFor: async () => null },
    classifyNew: async () => null, defaultRoot: () => '',
  });
  process.stdout.write(formatReport(report, svc.importRows(rows)));
  return 0;
}

main().then((code) => process.exit(code), (e: unknown) => {
  process.stderr.write(`seerr import failed: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
