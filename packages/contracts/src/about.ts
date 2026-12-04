import { z } from 'zod';

/** What build is running: shown in the footer of every page and on the About pages (2026-12-04). */
export const BuildInfo = z.object({
  version: z.string(),
  commit: z.string().nullable(),
  buildDate: z.string().nullable(),
  /** GitHub owner/name of the source. */
  repo: z.string(),
});
export type BuildInfo = z.infer<typeof BuildInfo>;

export const DEFAULT_REPO = 'n0rthstar88/brigarr';

/** TMDB's terms ask for this sentence in the app itself. */
export const TMDB_NOTICE = 'This product uses the TMDB API but is not endorsed or certified by TMDB.';

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

/** `raw` is the image's build-info.json ({ commit, date }), or anything else when it is missing or broken. */
export function parseBuildInfo(raw: unknown, o: { version: string; repo: string | null }): BuildInfo {
  const r = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return { version: o.version, commit: text(r.commit), buildDate: text(r.date), repo: o.repo ?? DEFAULT_REPO };
}

export const repoUrl = (repo: string): string => `https://github.com/${repo}`;

/** The running version's own source (its release tag); the repo itself for dev and other non-release builds. */
export const sourceUrl = (repo: string, version: string): string =>
  (/^\d+\.\d+\.\d+$/.test(version) ? `${repoUrl(repo)}/tree/v${version}` : repoUrl(repo));

export const licenceUrl = (repo: string): string => `${repoUrl(repo)}/blob/main/LICENSE`;
