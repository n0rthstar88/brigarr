import { z } from 'zod';

/** A data drive: data, data2, data3 ... data99 (never data1). */
export const Drive = z.string().regex(/^data([2-9]|[1-9][0-9])?$/);
export type Drive = z.infer<typeof Drive>;

/** Phase 1: derived from the root folder only; `anime` is today's shared Anime folder; `anime-movies`/`anime-shows` are the new folders. */
export const Section = z.enum(['movies', 'shows', 'anime', 'anime-movies', 'anime-shows', 'kids-movies', 'kids-shows', 'other']);
export type Section = z.infer<typeof Section>;

/** The six sections a title belongs in (spec section 3). */
export const TargetSection = z.enum(['movies', 'shows', 'anime-movies', 'anime-shows', 'kids-movies', 'kids-shows']);
export type TargetSection = z.infer<typeof TargetSection>;

export const LibraryItem = z.object({
  key: z.string(),
  source: z.enum(['sonarr', 'radarr']),
  sourceId: z.number().int(),
  kind: z.enum(['movie', 'show']),
  title: z.string(),
  sortTitle: z.string(),
  year: z.number().int().nullable(),
  tmdbId: z.number().int().nullable(),
  tvdbId: z.number().int().nullable(),
  path: z.string(),
  rootFolder: z.string().nullable(),
  drive: Drive.nullable(),
  section: Section,
  certification: z.string().nullable(),
  genres: z.array(z.string()),
  originalLanguage: z.string().nullable(),
  sizeOnDisk: z.number(),
  hasFiles: z.boolean(),
  posterUrl: z.string().nullable(),
  /** Radarr's TMDB keyword names; [] for shows. */
  keywords: z.array(z.string()),
  seriesType: z.enum(['standard', 'anime', 'daily']).nullable(),
  network: z.string().nullable(),
  /** Minutes. */
  runtime: z.number().int().nullable(),
  episodeCount: z.number().int().nullable(),
  /** The movie file's audio languages; null for shows at refresh time. */
  audioLanguages: z.array(z.string()).nullable(),
});
export type LibraryItem = z.infer<typeof LibraryItem>;
