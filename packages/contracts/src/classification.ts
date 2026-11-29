import { z } from 'zod';
import { Drive, Section, TargetSection } from './library';

export const RatingTag = z.enum([
  'g', 'pg', 'pg13', 'r', 'nc17', 'tv-y', 'tv-y7', 'tv-g', 'tv-pg', 'tv-14', 'tv-ma', 'unrated',
]);
export type RatingTag = z.infer<typeof RatingTag>;

export const BaseTag = z.enum([
  'movie', 'show', 'anime', 'kids',
  ...RatingTag.options,
  'en-dub', 'dual-audio', 'subbed',
  'needs-review', 'held', 'pinned',
]);
export type BaseTag = z.infer<typeof BaseTag>;

/** A Brigarr-owned tag: a base tag or a drive name. */
export const Tag = z.union([BaseTag, Drive]);
export type Tag = z.infer<typeof Tag>;

export function isBrigarrTag(label: string): boolean {
  return Tag.safeParse(label).success;
}

export const ReviewReason = z.enum([
  'unrated-kidish', 'kids-rating-adult-genre', 'anime-conflict', 'looks-like-movie', 'no-match',
]);
export type ReviewReason = z.infer<typeof ReviewReason>;

export const REVIEW_REASON_TEXT: Record<ReviewReason, string> = {
  'unrated-kidish': 'No US rating, and it looks like it could be for kids (Family, Children or Animation genre).',
  'kids-rating-adult-genre': "Has a kids' rating but also a Horror genre.",
  'anime-conflict': "Sonarr marks this as anime, but it isn't Japanese animation and has no anime keyword.",
  'looks-like-movie': 'Sonarr has this as a series, but it has only one episode.',
  'no-match': "No TMDB or TVDB id, so its details can't be checked.",
};

export const TmdbFacts = z.object({
  usCertification: z.string().nullable(),
  originCountries: z.array(z.string()),
  keywords: z.array(z.object({ id: z.number().int(), name: z.string() })),
  genres: z.array(z.string()),
});
export type TmdbFacts = z.infer<typeof TmdbFacts>;

export interface ClassifyFacts {
  tmdb: TmdbFacts | null;
  /** Overrides the item's audio languages when not null (used for shows). */
  audioLanguages: string[] | null;
}

export const Classification = z.object({
  key: z.string(),
  stableId: z.string(),
  current: Section,
  suggested: TargetSection,
  /** pinned ?? (no review ? suggested : null) */
  section: TargetSection.nullable(),
  rating: RatingTag,
  tags: z.array(Tag),
  /** The automatic reasons, kept even when pinned. */
  review: z.array(ReviewReason),
  pinned: TargetSection.nullable(),
  why: z.array(z.string()),
});
export type Classification = z.infer<typeof Classification>;

export const ClassificationReport = z.object({
  ranAt: z.string().nullable(),
  total: z.number().int(),
  noReview: z.number().int(),
  needsReview: z.number().int(),
  pinned: z.number().int(),
  skipped: z.number().int(),
  noReviewShare: z.number(),
  meetsTarget: z.boolean(),
  bySection: z.record(TargetSection, z.number().int()),
  byReason: z.record(ReviewReason, z.number().int()),
  moves: z.array(z.object({ from: Section, to: TargetSection, count: z.number().int() })),
  corrections: z.number().int(),
  orphanPins: z.array(z.object({ stableId: z.string(), section: TargetSection })),
  tmdb: z.object({ enabled: z.boolean(), ok: z.boolean(), message: z.string().nullable() }),
});
export type ClassificationReport = z.infer<typeof ClassificationReport>;

export interface ChangeLogEntry {
  at: string;
  who: string;
  /** 'pin' | 'unpin' | `apply:${ChangeAction}` | 'batch:<step>' | 'batch:ack' */
  action: string;
  /** Stable id. */
  target: string;
  /** The title's current library key, or null when it is no longer in the library. */
  key: string | null;
  before: unknown;
  after: unknown;
}

/** Where a title already is, as a target section. The shared Anime folder and unknown folders map to none. */
export const SAME_PLACE: Record<Section, TargetSection | null> = {
  movies: 'movies',
  shows: 'shows',
  'kids-movies': 'kids-movies',
  'kids-shows': 'kids-shows',
  anime: null,
  'anime-movies': 'anime-movies',
  'anime-shows': 'anime-shows',
  other: null,
};
