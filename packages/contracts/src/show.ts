import { z } from 'zod';

/** The show page (Sonarr's series page inside Brigarr): what the admin server sends and accepts. */

const Id = z.number().int().min(1).max(1e9);
const Season = z.number().int().min(0).max(1000);
const EpisodeIds = z.array(Id).min(1).max(500);

export const EpisodeFileView = z.object({
  id: z.number().int(),
  relativePath: z.string(),
  path: z.string(),
  sizeBytes: z.number(),
  quality: z.string(),
  resolution: z.string().nullable(),
  videoCodec: z.string().nullable(),
  audio: z.array(z.string()),
  subtitles: z.array(z.string()),
  releaseGroup: z.string().nullable(),
  /** Every episode this file holds (a multi-episode file holds several). */
  episodeIds: z.array(z.number().int()),
});
export type EpisodeFileView = z.infer<typeof EpisodeFileView>;

/** What Brigarr knows about an episode that Sonarr's own page doesn't show. */
export const EpisodeStatus = z.union([
  z.object({ kind: z.literal('downloading'), percent: z.number().nullable(), etaSec: z.number().nullable() }),
  z.object({ kind: z.literal('held'), heldJobId: z.number().int() }),
  z.object({ kind: z.literal('importing') }),
  z.null(),
]);
export type EpisodeStatus = z.infer<typeof EpisodeStatus>;

export const EpisodeView = z.object({
  id: z.number().int(),
  season: z.number().int(),
  episode: z.number().int(),
  title: z.string().nullable(),
  airDate: z.string().nullable(),
  aired: z.boolean(),
  monitored: z.boolean(),
  overview: z.string().nullable(),
  fileId: z.number().int().nullable(),
  status: EpisodeStatus,
});
export type EpisodeView = z.infer<typeof EpisodeView>;

export const SeasonView = z.object({
  season: z.number().int(),
  monitored: z.boolean(),
  aired: z.number().int(),
  onDisk: z.number().int(),
  total: z.number().int(),
  sizeBytes: z.number(),
  episodes: z.array(EpisodeView),
});
export type SeasonView = z.infer<typeof SeasonView>;

export const ShowDetails = z.object({
  id: z.number().int(),
  title: z.string(),
  year: z.number().int().nullable(),
  status: z.string(),
  network: z.string().nullable(),
  runtimeMin: z.number().nullable(),
  certification: z.string().nullable(),
  overview: z.string().nullable(),
  path: z.string(),
  qualityProfile: z.string().nullable(),
  monitored: z.boolean(),
  /** Every season but specials. */
  sizeBytes: z.number(),
  posterUrl: z.string().nullable(),
  /** Brigarr's section label (Kids Shows…), null when not sorted yet. */
  section: z.string().nullable(),
  seasons: z.array(SeasonView),
  files: z.array(EpisodeFileView),
  /** Sonarr writes are on: the page's buttons work. */
  writes: z.boolean(),
});
export type ShowDetails = z.infer<typeof ShowDetails>;

export const ShowHistoryEvent = z.object({
  at: z.string(),
  kind: z.enum(['grabbed', 'imported', 'failed', 'deleted', 'renamed', 'ignored', 'other']),
  sourceTitle: z.string().nullable(),
  quality: z.string().nullable(),
  message: z.string().nullable(),
});
export type ShowHistoryEvent = z.infer<typeof ShowHistoryEvent>;

export const MonitorBody = z.discriminatedUnion('scope', [
  z.object({ scope: z.literal('series'), monitored: z.boolean() }).strict(),
  z.object({ scope: z.literal('season'), season: Season, monitored: z.boolean() }).strict(),
  z.object({ scope: z.literal('episodes'), episodeIds: EpisodeIds, monitored: z.boolean() }).strict(),
]);
export type MonitorBody = z.infer<typeof MonitorBody>;

export const ShowSearchBody = z.discriminatedUnion('scope', [
  z.object({ scope: z.literal('series') }).strict(),
  z.object({ scope: z.literal('season'), season: Season }).strict(),
  z.object({ scope: z.literal('episodes'), episodeIds: EpisodeIds }).strict(),
]);
export type ShowSearchBody = z.infer<typeof ShowSearchBody>;

export const CommandState = z.object({
  id: z.number().int(),
  state: z.enum(['queued', 'running', 'done', 'failed']),
  message: z.string().nullable(),
});
export type CommandState = z.infer<typeof CommandState>;
