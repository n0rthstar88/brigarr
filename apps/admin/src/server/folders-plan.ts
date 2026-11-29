import {
  DEFAULT_LAYOUT, JELLYFIN_LIBRARIES, LEGACY_ANIME_LIBRARY, Layout, SECTION_APP, TargetSection, legacyAnimeRoot, rootPath,
  type Change, type ChangePlan, type Drive,
} from '@brigarr/contracts';
import type { JfLibrary, RootFolder, SeerrServer } from '@brigarr/clients';
import type { AdminSession } from './auth-types';
import { BadRequestError } from './classification-service';
import type { Database } from './db';
import { WRITES_OFF, type WritesOn } from './writes';

type App = 'sonarr' | 'radarr';

export interface FolderState {
  layout: Layout;
  /** drive -> /<drive>/Media-Server is visible to the apps */
  mounted: Record<string, boolean>;
  apps: Record<App, { roots: RootFolder[]; existing: Set<string>; titlesByRoot: Map<string, number> }>;
  jellyfin: { libraries: JfLibrary[]; legacyItems: number } | null;
  /** Phase 8b: Seerr's Sonarr/Radarr servers; null = no Seerr set up. */
  seerr?: { sonarr: SeerrServer[]; radarr: SeerrServer[] } | 'unreachable' | null;
  writesOn: WritesOn;
}

export interface FolderCell {
  section: TargetSection;
  drive: Drive;
  folder: boolean;
  root: boolean;
  /** null = no managed Jellyfin */
  jellyfin: boolean | null;
}

export interface FoldersView {
  layout: Layout;
  cells: FolderCell[];
  legacy: { sonarr: number; radarr: number; jellyfin: number | null };
  plan: Omit<ChangePlan, 'fingerprint'>;
}

const APP_NAME: Record<App, string> = { sonarr: 'Sonarr', radarr: 'Radarr' };
const SECTIONS = TargetSection.options;

interface Draft { change: Change; drive: Drive | null; missingFolder: boolean }

const byId = (a: Draft, b: Draft) => (a.change.id < b.change.id ? -1 : a.change.id > b.change.id ? 1 : 0);

export function planFolders(state: FolderState): FoldersView {
  const { layout } = state;
  const manualSteps: string[] = [];
  const notes: string[] = [];
  const isMounted = (d: Drive) => state.mounted[d] !== false;

  const rootAt = (app: App, path: string) => state.apps[app].roots.find((r) => r.path === path);
  const folderExists = (app: App, path: string) => state.apps[app].existing.has(path) || rootAt(app, path) !== undefined;

  const roots: Draft[] = [];
  const jelly: Draft[] = [];
  const legacy: Draft[] = [];
  const createSteps = new Set<string>();

  // Rule 1: section roots
  for (const drive of layout.drives) {
    for (const section of SECTIONS) {
      const app = SECTION_APP[section];
      const path = rootPath(drive, section);
      if (rootAt(app, path)) continue;
      const exists = folderExists(app, path);
      roots.push({
        drive,
        missingFolder: !exists,
        change: {
          id: `${app}:add-root:${path}`, target: app, action: 'add-root',
          summary: `Add ${path} as a root folder in ${APP_NAME[app]}`,
          detail: { path }, blockedBy: null,
        },
      });
      if (!exists && isMounted(drive)) createSteps.add(`Create the folder ${path} on the media share (owner 1000:1000).`);
    }
  }

  // Rule 2: Jellyfin
  if (!state.jellyfin) {
    notes.push('No managed Jellyfin is set up, so Jellyfin libraries are skipped.');
  } else {
    for (const section of SECTIONS) {
      const app = SECTION_APP[section];
      const { name, collectionType } = JELLYFIN_LIBRARIES[section];
      const lib = state.jellyfin.libraries.find((l) => l.name === name);
      if (lib && lib.collectionType !== collectionType) {
        notes.push(`Jellyfin library ${name} is type ${lib.collectionType ?? 'unknown'}; Brigarr expects ${collectionType}. Change it in Jellyfin by hand.`);
        continue;
      }
      if (!lib) {
        const paths = layout.drives.map((d) => rootPath(d, section)).filter((p) => folderExists(app, p));
        jelly.push({
          drive: null, missingFolder: paths.length === 0,
          change: {
            id: `jellyfin:add-library:${name}`, target: 'jellyfin', action: 'add-library',
            summary: `Add the Jellyfin library ${name} (${collectionType}) with ${paths.length} ${paths.length === 1 ? 'folder' : 'folders'}`,
            detail: { name, collectionType, paths },
            blockedBy: paths.length === 0 ? 'No folders exist yet for this library.' : null,
          },
        });
      } else {
        for (const drive of layout.drives) {
          const path = rootPath(drive, section);
          if (lib.paths.includes(path)) continue;
          const exists = folderExists(app, path);
          jelly.push({
            drive, missingFolder: !exists,
            change: {
              id: `jellyfin:add-library-path:${name}:${path}`, target: 'jellyfin', action: 'add-library-path',
              summary: `Add ${path} to the Jellyfin library ${name}`,
              detail: { name, path }, blockedBy: null,
            },
          });
        }
      }
    }
  }

  // Rule 3: old shared Anime roots and library
  const legacyTotals: Record<App, number> = { sonarr: 0, radarr: 0 };
  for (const app of ['sonarr', 'radarr'] as const) {
    for (const drive of layout.drives) {
      const path = legacyAnimeRoot(drive);
      const root = rootAt(app, path);
      if (!root) continue;
      const titles = state.apps[app].titlesByRoot.get(path) ?? 0;
      legacyTotals[app] += titles;
      if (titles === 0) {
        legacy.push({
          drive, missingFolder: false,
          change: {
            id: `${app}:remove-root:${path}`, target: app, action: 'remove-root',
            summary: `Remove the old shared Anime root ${path} from ${APP_NAME[app]} (no titles left in it)`,
            detail: { id: root.id, path }, blockedBy: null,
          },
        });
      }
    }
  }
  if (legacyTotals.sonarr + legacyTotals.radarr > 0) {
    notes.push(`Old shared Anime folder: ${legacyTotals.sonarr} shows, ${legacyTotals.radarr} movies still there. It's removed once empty.`);
  }
  let jellyfinLegacy: number | null = null;
  if (state.jellyfin) {
    const lib = state.jellyfin.libraries.find((l) => l.name === LEGACY_ANIME_LIBRARY);
    jellyfinLegacy = lib ? state.jellyfin.legacyItems : 0;
    if (lib && state.jellyfin.legacyItems === 0) {
      legacy.push({
        drive: null, missingFolder: false,
        change: {
          id: `jellyfin:remove-library:${LEGACY_ANIME_LIBRARY}`, target: 'jellyfin', action: 'remove-library',
          summary: 'Remove the old Anime library from Jellyfin (no items left in it)',
          detail: { name: lib.name, itemId: lib.itemId }, blockedBy: null,
        },
      });
    }
  }

  // Rule 7 (phase 8b): Seerr's default folders follow the section roots, on the drive Seerr uses now. Last, so a
  // Seerr failure never stops a root or library change.
  const seerr: Draft[] = [];
  if (!state.seerr) notes.push('No Seerr is set up, so its default folders are skipped.');
  else if (state.seerr === 'unreachable') notes.push("Seerr couldn't be reached, so its default folders are skipped this time.");
  else {
    const fields: Array<{ app: App; field: 'activeDirectory' | 'activeAnimeDirectory'; section: TargetSection; label: string }> = [
      { app: 'sonarr', field: 'activeDirectory', section: 'shows', label: 'Sonarr folder' },
      { app: 'sonarr', field: 'activeAnimeDirectory', section: 'anime-shows', label: 'Sonarr anime folder' },
      { app: 'radarr', field: 'activeDirectory', section: 'movies', label: 'Radarr folder' },
    ];
    const rootComing = (app: App, path: string) => rootAt(app, path) !== undefined
      || roots.some((r) => r.change.target === app && r.change.detail.path === path && !r.missingFolder && isMounted(r.drive!));
    for (const f of fields) {
      for (const server of state.seerr[f.app]) {
        if (server.is4k) continue;
        const from = f.field === 'activeDirectory' ? server.activeDirectory : server.activeAnimeDirectory ?? null;
        const driveOf = (p: string | null) => {
          const d = p?.split('/')[1];
          return layout.drives.find((x) => x === d) ?? null;
        };
        const drive = driveOf(from) ?? driveOf(server.activeDirectory);
        if (!drive) {
          notes.push(`Seerr's ${f.label} (${from ?? 'not set'}) isn't on a Brigarr drive, so it's left alone.`);
          continue;
        }
        const to = rootPath(drive, f.section);
        if (from === to) continue;
        seerr.push({
          drive, missingFolder: false,
          change: {
            id: `seerr:folders:${f.app}:${server.id}:${f.field}`, target: 'seerr', action: 'seerr-folders',
            summary: `Set Seerr's ${f.label} to ${to} (was ${from ?? 'not set'})`,
            detail: { app: f.app, serverId: server.id, field: f.field, from, to },
            blockedBy: rootComing(f.app, to) ? null : `Waits for ${to} to be a root folder in ${APP_NAME[f.app]}.`,
          },
        });
      }
    }
  }

  // Rules 4 and 6: blocked reasons; the earlier, more specific one wins.
  const changes: Change[] = [];
  // Audit F2: one scan after the library changes, so Jellyfin knows the folders (and what is already in them).
  const scan: Draft[] = [...jelly, ...legacy].some((d) => d.change.target === 'jellyfin') ? [{
    drive: null, missingFolder: false,
    change: {
      id: 'jellyfin:scan-libraries', target: 'jellyfin', action: 'scan-libraries',
      summary: 'Scan the Jellyfin libraries once, so the new folders and what is in them show up', detail: {}, blockedBy: null,
    },
  }] : [];
  for (const d of [...roots.sort(byId), ...jelly.sort(byId), ...legacy.sort(byId), ...scan, ...seerr.sort(byId)]) {
    let blockedBy = d.change.blockedBy;
    if (!blockedBy && d.drive && !isMounted(d.drive)) blockedBy = `The drive ${d.drive} isn't mounted in the apps yet.`;
    else if (!blockedBy && d.missingFolder) blockedBy = "The folder doesn't exist yet. Create it first (see the steps below).";
    if (!blockedBy && state.writesOn[d.change.target] !== true) blockedBy = WRITES_OFF;
    changes.push({ ...d.change, blockedBy });
  }
  const scanAt = changes.findIndex((c) => c.action === 'scan-libraries');
  if (scanAt >= 0 && changes[scanAt]!.blockedBy === null
    && !changes.some((c) => c.target === 'jellyfin' && c.action !== 'scan-libraries' && c.blockedBy === null)) {
    changes[scanAt] = { ...changes[scanAt]!, blockedBy: 'Waits for a Jellyfin library change above.' };
  }

  manualSteps.push(...[...createSteps].sort());
  for (const drive of layout.drives) {
    if (isMounted(drive)) continue;
    manualSteps.push(
      `Add the drive for ${drive} on the media server and mount it on the machine that runs your apps.`,
      `Mount it at /${drive} in sonarr, radarr, jellyfin and sabnzbd in the compose file, then recreate those containers.`,
      'Come back here and preview again.',
    );
  }

  // Rule 5
  notes.push('SABnzbd category folders are set up in phase 4.');

  const cells: FolderCell[] = [];
  for (const drive of layout.drives) {
    for (const section of SECTIONS) {
      const app = SECTION_APP[section];
      const path = rootPath(drive, section);
      const lib = state.jellyfin?.libraries.find((l) => l.name === JELLYFIN_LIBRARIES[section].name);
      cells.push({
        section, drive,
        folder: folderExists(app, path),
        root: rootAt(app, path) !== undefined,
        jellyfin: state.jellyfin ? (lib?.paths.includes(path) ?? false) : null,
      });
    }
  }

  return {
    layout, cells,
    legacy: { sonarr: legacyTotals.sonarr, radarr: legacyTotals.radarr, jellyfin: jellyfinLegacy },
    plan: { kind: 'folders', changes, manualSteps, notes },
  };
}

export function loadLayout(db: Database): Layout {
  const row = db.prepare("SELECT json FROM settings WHERE key = 'layout'").get() as { json: string } | undefined;
  if (!row) return DEFAULT_LAYOUT;
  const parsed = Layout.safeParse(JSON.parse(row.json));
  return parsed.success ? parsed.data : DEFAULT_LAYOUT;
}

export function saveLayout(db: Database, next: Layout, who: AdminSession, opts: { replaceDefault?: boolean } = {}): Layout {
  const valid = Layout.parse(next);
  const before = loadLayout(db);
  // Setup wizard only: a layout never saved before may replace the built-in default (nothing was made for it yet).
  const firstSave = opts.replaceDefault === true && !db.prepare("SELECT 1 FROM settings WHERE key = 'layout'").get();
  if (!firstSave && before.drives.some((d) => !valid.drives.includes(d))) throw new BadRequestError("Removing a drive isn't supported yet.");
  db.transaction(() => {
    db.prepare("INSERT INTO settings (key, json) VALUES ('layout', ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json").run(JSON.stringify(valid));
    db.prepare(
      'INSERT INTO change_log (at, who_sub, who_name, action, target, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(new Date().toISOString(), who.sub, who.name, 'layout', 'layout', JSON.stringify(before), JSON.stringify(valid));
  })();
  return valid;
}
