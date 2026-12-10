export const SESSION_KEY = Buffer.alloc(32, 7).toString('base64');

export function goodEnv(): NodeJS.ProcessEnv {
  return {
    SONARR_URL: 'http://sonarr-copy:8989',
    SONARR_API_KEY: 'sonarr-secret-1',
    RADARR_URL: 'http://radarr-copy:7878',
    RADARR_API_KEY: 'radarr-secret-2',
    JELLYFIN_URL: 'http://192.0.2.55:8096',
    JELLYFIN_API_KEY: 'jellyfin-secret-3',
    OIDC_ISSUER: 'https://auth.example.test/application/o/brigarr-admin/',
    OIDC_CLIENT_ID: 'hm-admin',
    OIDC_CLIENT_SECRET: 'oidc-secret-4',
    OIDC_REDIRECT_URL: 'https://hm-test:8790/auth/callback',
    SESSION_KEY,
  };
}

import type { LibraryItem } from '@brigarr/contracts';
import type { AdminSession, AuthPlugin } from '../src/server/auth-types';

export const james: AdminSession = { sub: 'u1', name: 'James', groups: ['brigarr-admins'], expiresAt: Number.MAX_SAFE_INTEGER };

/** A LibraryItem with neutral defaults; `kind` decides movie/show shape. */
export function makeItem(over: Partial<LibraryItem>): LibraryItem {
  const kind = over.kind ?? 'movie';
  const source = kind === 'movie' ? 'radarr' : 'sonarr';
  const sourceId = over.sourceId ?? 1;
  return {
    key: `${source}:${sourceId}`, source, sourceId, kind, title: 'Title', sortTitle: (over.title ?? 'title').toLowerCase(),
    year: 2000, tmdbId: 100, tvdbId: kind === 'show' ? 200 : null, path: '/data/Media-Server/x', rootFolder: null,
    drive: 'data', section: kind === 'movie' ? 'movies' : 'shows', certification: null, genres: [], originalLanguage: 'English',
    sizeOnDisk: 1, hasFiles: true, posterUrl: null, keywords: [], seriesType: kind === 'show' ? 'standard' : null,
    network: null, runtime: null, episodeCount: kind === 'show' ? 20 : null, audioLanguages: null,
    ...over,
  };
}

/** Six titles used across the classification tests. */
export function sixTitles(offset = 0): LibraryItem[] {
  const s = (id: number, o: Partial<LibraryItem>) => makeItem({ kind: 'show', sourceId: id + offset, ...o });
  const m = (id: number, o: Partial<LibraryItem>) => makeItem({ kind: 'movie', sourceId: id + offset, ...o });
  return [
    s(1, { title: "Bob's Burgers", tvdbId: 194031, certification: 'TV-14', genres: ['Animation', 'Comedy'], section: 'shows' }),
    // Unrated + Animation: the review example (rule B sends TV-PG without Family to Shows without review).
    s(2, { title: 'The Simpsons', tvdbId: 71663, certification: null, genres: ['Animation', 'Comedy'], section: 'shows' }),
    s(3, { title: 'Bluey', tvdbId: 353546, certification: 'TV-Y', genres: ['Animation', 'Children'], section: 'kids-shows' }),
    m(1, { title: 'Spirited Away', tmdbId: 129, certification: 'PG', genres: ['Animation', 'Family'], originalLanguage: 'Japanese', section: 'anime' }),
    m(2, { title: 'Ghost in the Shell', tmdbId: 9323, certification: 'R', genres: ['Animation'], originalLanguage: 'Japanese', section: 'anime' }),
    m(3, { title: 'Kung Fu Panda', tmdbId: 9502, certification: 'PG', genres: ['Animation', 'Family'], section: 'kids-movies' }),
  ];
}

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ArrTag, CustomFormat, EditBody, QualityProfile, RootFolder } from '@brigarr/clients';

const FIXTURES = join(__dirname, '../../../packages/clients/test/fixtures');

/** A Sonarr/Radarr stand-in with nothing in it that records writes; `failWith` makes every write throw. */
export function stubArr(app: 'sonarr' | 'radarr', opts: { failWith?: Error } = {}) {
  const writes: string[] = [];
  const roots: RootFolder[] = [];
  const guard = (what: string) => {
    if (opts.failWith) throw opts.failWith;
    writes.push(what);
  };
  return {
    writes, roots,
    rootFolders: async () => roots,
    folderExists: async () => true,
    addRootFolder: async (path: string) => { guard(`add-root:${path}`); const r = { id: roots.length + 1, path, freeSpace: 1, accessible: true }; roots.push(r); return r; },
    removeRootFolder: async (id: number) => { guard(`remove-root:${id}`); },
    titlePaths: async () => new Map<number, string>(),
    titleTags: async () => new Map<number, number[]>(),
    titleProfiles: async () => new Map<number, number>(),
    tags: async (): Promise<ArrTag[]> => [],
    createTag: async (label: string) => { guard(`tag:${label}`); return { id: 1, label }; },
    edit: async (b: EditBody) => { guard(`edit:${b.ids.length}`); },
    backup: async () => ({ name: `${app}-backup.zip` }),
    qualityProfiles: async (): Promise<QualityProfile[]> => [],
    qualityProfileSchema: async () => JSON.parse(readFileSync(join(FIXTURES, `${app}-qualityprofile-schema.json`), 'utf8')) as QualityProfile,
    customFormats: async (): Promise<CustomFormat[]> => [],
    customFormatSchema: async () => JSON.parse(readFileSync(join(FIXTURES, `${app}-customformat-schema.json`), 'utf8')) as unknown[],
    saveCustomFormat: async (f: CustomFormat) => ({ ...f, id: 1 }),
    saveQualityProfile: async (p: QualityProfile) => ({ ...p, id: 1 }),
  };
}

/** Route tests: an auth plugin that lets James in (allow) or answers 401. */
export function stubAuth(allow: boolean): AuthPlugin {
  return {
    async register() {},
    async requireAdmin(_req, reply) {
      if (!allow) await reply.code(401).send({ error: 'sign-in required' });
    },
    currentAdmin: () => (allow ? { sub: 'u1', name: 'James', groups: ['brigarr-admins'], expiresAt: Number.MAX_SAFE_INTEGER } : null),
  };
}

