import { z } from 'zod';

/**
 * What a guest may see about a title on the server: plain states only. Never paths, release names, groups, indexers or
 * why a copy is held ("checking" is all a guest learns).
 */

const Percent = z.number().min(0).max(100).nullable();

export const GuestEpisode = z.object({
  episode: z.number().int(),
  title: z.string().nullable(),
  airDate: z.string().nullable(),
  state: z.enum(['ready', 'missing', 'downloading', 'checking', 'not-aired']),
  percent: Percent,
}).strict();
export type GuestEpisode = z.infer<typeof GuestEpisode>;

export const GuestSeason = z.object({
  season: z.number().int(),
  aired: z.number().int(),
  onDisk: z.number().int(),
  total: z.number().int(),
  episodes: z.array(GuestEpisode),
}).strict();
export type GuestSeason = z.infer<typeof GuestSeason>;

export const GuestProgress = z.union([
  z.object({ kind: z.literal('show'), seasons: z.array(GuestSeason) }).strict(),
  z.object({ kind: z.literal('movie'), state: z.enum(['ready', 'missing', 'downloading', 'checking', 'not-released']), percent: Percent }).strict(),
]);
export type GuestProgress = z.infer<typeof GuestProgress>;

/** The guest asks by the TMDB id it already knows. */
export const ProgressQuery = z.object({
  kind: z.enum(['movie', 'show']),
  tmdbId: z.coerce.number().int().min(1).max(1e9),
});
export type ProgressQuery = z.infer<typeof ProgressQuery>;
