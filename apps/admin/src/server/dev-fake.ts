/** DEV_FAKE_DATA=1 only (refused in production by loadConfig): fixture data, no sign-in. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { toRadarrItem, toSonarrItem } from '@brigarr/clients';
import type { ArrTag, CustomFormat, EditBody, JfLibrary, QualityProfile, RootFolder } from '@brigarr/clients';
import type { JellyfinUserAudit } from '@brigarr/contracts';
import type { ArrWritePort, JellyfinWritePort } from './apply-service';
import type { BatchArrPort, BatchJellyfinPort } from './batch-service';
import type { ArrReadPort, JellyfinReadPort } from './state-service';
import type { AuthPlugin } from './auth-types';

const FIXTURES = join(process.cwd(), '../../packages/clients/test/fixtures');
const read = (f: string) => JSON.parse(readFileSync(join(FIXTURES, f), 'utf8'));

const COLORS = ['#4f8f78', '#b0663a', '#3f5fa8', '#a8486a', '#6f7640', '#7e55a0'];
/** A small solid PNG (SVG posters are refused by the poster route). */
function png(hex: string): Uint8Array {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
  const w = 20;
  const h = 30;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const shade = 1 - (y / h) * 0.7;
    for (let x = 0; x < w; x++) raw.set([r * shade, g * shade, b * shade].map(Math.round), y * (w * 3 + 1) + 1 + x * 3);
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

function poster(id: number) {
  return Promise.resolve({ contentType: 'image/png', body: png(COLORS[id % COLORS.length]!) });
}

type FakeArr = ArrReadPort & ArrWritePort & BatchArrPort;

/** In-memory stand-in for Sonarr/Radarr writes, so `pnpm dev` can preview and apply without touching anything. */
function fakeArr(rootFile: string, schemaFile: string, formatSchemaFile: string, titles: Array<{ id: number; path: string }>): FakeArr {
  let nextId = 1000;
  const roots: RootFolder[] = read(rootFile).map((r: RootFolder) => ({ id: r.id, path: r.path, freeSpace: r.freeSpace, accessible: r.accessible }));
  let tags: ArrTag[] = [];
  let profiles: QualityProfile[] = [];
  let formats: CustomFormat[] = [];
  const titleTags = new Map<number, number[]>(titles.map((t) => [t.id, []]));
  const titleProfile = new Map<number, number>(titles.map((t) => [t.id, 1]));
  const paths = new Map<number, string>(titles.map((t) => [t.id, t.path]));
  return {
    rootFolders: async () => roots.map((r) => ({ ...r })),
    // Every folder is there in dev, so root-folder changes can be tried.
    folderExists: async () => true,
    addRootFolder: async (path) => { const r = { id: nextId++, path, freeSpace: 1e12, accessible: true }; roots.push(r); return r; },
    removeRootFolder: async (id) => { roots.splice(roots.findIndex((r) => r.id === id), 1); },
    titlePaths: async () => new Map(paths),
    titleTags: async () => new Map(titleTags),
    titleProfiles: async () => new Map(titleProfile),
    tags: async () => [...tags],
    createTag: async (label) => { const t = { id: nextId++, label }; tags = [...tags, t]; return t; },
    edit: async (b: EditBody) => {
      for (const id of b.ids) {
        const old = paths.get(id);
        if (b.rootFolderPath !== undefined && b.moveFiles && old !== undefined) paths.set(id, `${b.rootFolderPath}/${old.split('/').pop()}`);
        if (b.qualityProfileId !== undefined) titleProfile.set(id, b.qualityProfileId);
        if (b.tags && b.applyTags) {
          const have = new Set(titleTags.get(id) ?? []);
          for (const t of b.tags) if (b.applyTags === 'add') have.add(t); else have.delete(t);
          titleTags.set(id, [...have]);
        }
      }
    },
    backup: async () => ({ name: 'dev-fake-backup.zip' }),
    waitForMoves: async () => {},
    titlePath: async (id) => paths.get(id) ?? '',
    qualityProfiles: async () => [...profiles],
    qualityProfileSchema: async () => read(schemaFile),
    customFormats: async () => [...formats],
    customFormatSchema: async () => read(formatSchemaFile),
    saveCustomFormat: async (f) => { const saved = { ...f, id: f.id ?? nextId++ }; formats = [...formats.filter((x) => x.id !== saved.id), saved]; return saved; },
    saveQualityProfile: async (p) => { const saved = { ...p, id: p.id ?? nextId++ }; profiles = [...profiles.filter((x) => x.id !== saved.id), saved]; return saved; },
  };
}

function fakeJellyfin(): JellyfinReadPort & JellyfinWritePort & BatchJellyfinPort {
  const libraries: JfLibrary[] = [];
  return {
    libraries: async () => libraries.map((l) => ({ ...l })),
    itemCount: async () => 0,
    itemsByProvider: async () => ({ movies: new Map(), series: new Map() }),
    addLibrary: async (name, collectionType, paths) => { libraries.push({ name, itemId: `fake-${name}`, collectionType, paths }); },
    addLibraryPath: async (name, path) => { libraries.find((l) => l.name === name)?.paths.push(path); },
    removeLibrary: async (name) => { libraries.splice(libraries.findIndex((l) => l.name === name), 1); },
    setTags: async () => false,
    // No users in dev, so a batch has no watch history to carry over.
    users: async () => [],
    watchEntries: async () => [],
    findItems: async () => [],
    scan: async () => {},
    setUserData: async () => {},
  };
}

export function fakeDeps() {
  const sonarrItems = read('sonarr-series.json').map(toSonarrItem);
  const radarrItems = read('radarr-movies.json').map(toRadarrItem);
  const writers = {
    sonarr: fakeArr('sonarr-rootfolder.json', 'sonarr-qualityprofile-schema.json', 'sonarr-customformat-schema.json',
      sonarrItems.map((i: { sourceId: number; path: string }) => ({ id: i.sourceId, path: i.path }))),
    radarr: fakeArr('radarr-rootfolder.json', 'radarr-qualityprofile-schema.json', 'radarr-customformat-schema.json',
      radarrItems.map((i: { sourceId: number; path: string }) => ({ id: i.sourceId, path: i.path }))),
    jellyfin: fakeJellyfin(),
  };
  const auth: AuthPlugin = {
    async register() {},
    async requireAdmin() {},
    currentAdmin: () => ({ sub: 'dev', name: 'Dev', groups: [], expiresAt: Number.MAX_SAFE_INTEGER }),
  };
  const users: JellyfinUserAudit[] = read('jellyfin-users.json').map((u: { Id: string; Name: string; Policy: { IsAdministrator: boolean } }) => ({
    id: u.Id, name: u.Name, isAdmin: u.Policy.IsAdministrator, isDisabled: false, isHidden: true,
    allLibraries: u.Policy.IsAdministrator, libraries: u.Policy.IsAdministrator ? [] : ['Movies'], maxParentalRating: null, lastActivity: null,
  }));
  return {
    sonarr: { getSeries: async () => ({ items: read('sonarr-series.json').map(toSonarrItem), skipped: 0 }),
    getEpisodeFileLanguages: async () => [['English']], getPoster: poster },
    radarr: { getMovies: async () => ({ items: read('radarr-movies.json').map(toRadarrItem), skipped: 0 }), getPoster: poster },
    jellyfin: {
      auditUsers: async () => users,
      countWatchHistory: async () => ({
        users: users.length, entries: 0, played: 0, resume: 0, favorites: 0, matched: 0,
        unmatched: { 'no-provider-id': 0, 'not-in-library': 0, 'no-episode-number': 0 },
      }),
    },
    auth,
    writers,
    settings: fakeSettings(),
  };
}

/** Phase 8c: an in-memory Prowlarr and SABnzbd server list so the Settings tabs work in dev-fake mode. */
function fakeSettings() {
  type Field = import('@brigarr/clients').IndexerField;
  const fields = (url: string): Field[] => [
    { name: 'baseUrl', label: 'URL', type: 'text', value: url, advanced: false },
    { name: 'apiPath', label: 'API Path', type: 'text', value: '/api', advanced: true },
    { name: 'apiKey', label: 'API Key', type: 'password', value: { set: true }, advanced: false },
  ];
  const indexers: import('@brigarr/clients').Indexer[] = [
    { id: 1, name: 'NZBgeek', definition: 'Newznab', protocol: 'usenet', enabled: true, fields: fields('https://api.nzbgeek.info') },
    { id: 2, name: 'NZBFinder', definition: 'Newznab', protocol: 'usenet', enabled: true, fields: fields('https://nzbfinder.ws') },
    { id: 3, name: 'NzbPlanet', definition: 'Newznab', protocol: 'usenet', enabled: true, fields: fields('https://api.nzbplanet.net') },
  ];
  const servers: import('@brigarr/clients').UsenetServer[] = [
    { name: 'news.example-main.com', host: 'news.example-main.com', port: 563, ssl: true, username: 'demo', password: { set: true }, connections: 30, priority: 1, enabled: true },
    { name: 'news.example-backup.com', host: 'news.example-backup.com', port: 563, ssl: true, username: 'demo', password: { set: true }, connections: 100, priority: 2, enabled: true },
  ];
  let nextId = 4;
  const ok = async () => ({ ok: true as const });
  const prowlarr = {
    indexers: async () => structuredClone(indexers),
    health: async () => [{ indexerId: 3, disabledTill: new Date(Date.now() + 3_600_000).toISOString(), mostRecentFailure: new Date().toISOString() }],
    definitions: async () => [
      { definition: 'Newznab', name: 'Newznab', protocol: 'usenet' as const, fields: fields('') },
      { definition: 'Newznab#NZBgeek', name: 'NZBgeek', protocol: 'usenet' as const, fields: fields('https://api.nzbgeek.info') },
      { definition: '1337x', name: '1337x', protocol: 'torrent' as const, fields: [] },
    ],
    test: ok,
    add: async (i: import('@brigarr/clients').IndexerInput) => { const id = nextId++; indexers.push({ id, name: i.name, definition: i.definition, protocol: 'usenet', enabled: i.enabled, fields: fields(String(i.values.baseUrl ?? '')) }); return { id }; },
    update: async (id: number, i: import('@brigarr/clients').IndexerInput) => { const x = indexers.find((y) => y.id === id); if (x) { x.name = i.name; x.enabled = i.enabled; } },
    remove: async (id: number) => { const n = indexers.findIndex((y) => y.id === id); if (n >= 0) indexers.splice(n, 1); },
    setEnabled: async (id: number, on: boolean) => { const x = indexers.find((y) => y.id === id); if (x) x.enabled = on; },
    backup: async () => ({ name: 'prowlarr_backup_dev.zip' }),
  };
  const sab = {
    servers: async () => structuredClone(servers),
    testServer: ok,
    saveServer: async (i: import('@brigarr/clients').ServerInput) => {
      const name = i.name ?? i.host;
      const x = servers.find((y) => y.name === name);
      const next = { name, host: i.host, port: i.port, ssl: i.ssl, username: i.username, password: { set: Boolean(i.password) || Boolean(x?.password.set) }, connections: i.connections, priority: i.priority, enabled: i.enabled };
      if (x) Object.assign(x, next); else servers.push(next);
    },
    deleteServer: async (name: string) => { const n = servers.findIndex((y) => y.name === name); if (n >= 0) servers.splice(n, 1); },
    backupConfig: async () => ({ name: 'sabnzbd_config_dev.zip' }),
  };
  return { prowlarr, sab };
}
