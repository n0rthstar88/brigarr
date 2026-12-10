import { z } from 'zod';
import { EpisodeFileView, EpisodeStatus } from './show';

/** The movie page (Radarr's movie page inside Brigarr): what the admin server sends and accepts. */

export const MovieFileView = EpisodeFileView.omit({ episodeIds: true });
export type MovieFileView = z.infer<typeof MovieFileView>;

export const MovieDetails = z.object({
  id: z.number().int(),
  title: z.string(),
  year: z.number().int().nullable(),
  /** Radarr's own status: announced, inCinemas, released, deleted. */
  status: z.string(),
  studio: z.string().nullable(),
  runtimeMin: z.number().nullable(),
  certification: z.string().nullable(),
  overview: z.string().nullable(),
  path: z.string(),
  qualityProfile: z.string().nullable(),
  monitored: z.boolean(),
  sizeBytes: z.number(),
  posterUrl: z.string().nullable(),
  section: z.string().nullable(),
  file: MovieFileView.nullable(),
  /** What Brigarr knows that Radarr's page doesn't: downloading, importing, held. */
  download: EpisodeStatus,
  writes: z.boolean(),
});
export type MovieDetails = z.infer<typeof MovieDetails>;

export const MovieMonitorBody = z.object({ monitored: z.boolean() }).strict();
export type MovieMonitorBody = z.infer<typeof MovieMonitorBody>;
