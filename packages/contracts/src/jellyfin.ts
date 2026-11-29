import { z } from 'zod';

export const JellyfinUserAudit = z.object({
  id: z.string(),
  name: z.string(),
  isAdmin: z.boolean(),
  isDisabled: z.boolean(),
  isHidden: z.boolean(),
  allLibraries: z.boolean(),
  /** Library names; ids Jellyfin no longer knows are kept as "unknown:<id>". */
  libraries: z.array(z.string()),
  maxParentalRating: z.number().nullable(),
  lastActivity: z.string().nullable(),
});
export type JellyfinUserAudit = z.infer<typeof JellyfinUserAudit>;

export const WatchHistoryUnmatched = z.enum(['no-provider-id', 'not-in-library', 'no-episode-number']);
export type WatchHistoryUnmatched = z.infer<typeof WatchHistoryUnmatched>;

/** Totals only: no names, ids or titles. */
export const WatchHistoryCount = z.object({
  users: z.number().int(),
  entries: z.number().int(),
  played: z.number().int(),
  resume: z.number().int(),
  favorites: z.number().int(),
  matched: z.number().int(),
  unmatched: z.record(WatchHistoryUnmatched, z.number().int()),
});
export type WatchHistoryCount = z.infer<typeof WatchHistoryCount>;
