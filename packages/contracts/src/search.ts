import { z } from 'zod';
import { Classification, Tag } from './classification';
import { Drive, LibraryItem, Section, TargetSection } from './library';

/**
 * Lowercase, accent-free text for matching. Apostrophes and periods are dropped
 * ("Kiki's" -> "kikis", "S.H.I.E.L.D." -> "shield"); other punctuation becomes a space.
 */
export function normalizeForSearch(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/['’‘`.]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export const LibraryQuery = z.object({
  search: z.string().max(200).optional(),
  section: Section.optional(),
  drive: Drive.optional(),
  kind: z.enum(['movie', 'show']).optional(),
  target: TargetSection.optional(),
  tag: Tag.optional(),
  review: z.literal('1').optional(),
  limit: z.coerce.number().int().min(1).max(200).default(60),
  offset: z.coerce.number().int().min(0).default(0),
});
export type LibraryQuery = z.infer<typeof LibraryQuery>;

export interface SourceStatus {
  app: 'sonarr' | 'radarr';
  ok: boolean;
  message: string | null;
  refreshedAt: string | null;
  skipped: number;
}

export type LibraryRow = LibraryItem & { classification: Classification | null };

export interface LibraryPage {
  items: LibraryRow[];
  total: number;
  sources: SourceStatus[];
}
