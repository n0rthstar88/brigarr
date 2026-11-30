import { z } from 'zod';
import { MediaKind } from './guest';

/** Phase 6b: requests. The admin piece is the only source of truth for a request's state. */

export const RequestState = z.enum([
  'requested', 'approved', 'review', 'searching', 'downloading', 'checking', 'finding', 'partly', 'ready', 'waiting-release', 'declined',
]);
export type RequestState = z.infer<typeof RequestState>;

/** Guest-facing words for each state. */
export const STATE_WORDS: Record<RequestState, string> = {
  requested: 'Requested',
  approved: 'Approved',
  review: 'Approved — getting it ready',
  searching: 'Searching',
  downloading: 'Downloading',
  checking: 'Checking quality',
  finding: 'Finding the best version',
  partly: 'Partly ready',
  ready: 'Ready to watch',
  'waiting-release': 'Waiting for release',
  declined: 'Declined',
};

/** A show's seasons: all (incl. future ones) or chosen season numbers. */
export const Seasons = z.union([z.literal('all'), z.array(z.number().int().min(0).max(200)).min(1).max(100)]);
export type Seasons = z.infer<typeof Seasons>;

const Person = z.object({ jellyfinId: z.string().min(1).max(64), name: z.string().min(1).max(128) });
/** The guest may only tighten: `limited` (kids profile) makes the admin apply kid rules; the admin derives the rest itself. */
const Requester = Person.extend({ limited: z.boolean().optional() });
const UUID = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

export const NewRequest = z
  .object({ guestRequestId: UUID, requester: Requester, kind: MediaKind, tmdbId: z.number().int().min(1).max(1e9), seasons: Seasons.optional() })
  .refine((r) => (r.kind === 'show') === (r.seasons !== undefined), { message: 'seasons only for shows', path: ['seasons'] });
export type NewRequest = z.infer<typeof NewRequest>;

export const DecideBody = z
  .object({ approve: z.boolean(), reason: z.string().trim().max(200).optional(), by: z.object({ jellyfinId: z.string().min(1).max(64) }) })
  .refine((b) => b.approve || (b.reason !== undefined && b.reason.length > 0), { message: 'a decline needs a reason', path: ['reason'] });
export type DecideBody = z.infer<typeof DecideBody>;

export type NewRequestAnswer = { adminId: number; state: RequestState } | { refused: string };

export interface RequestChange {
  adminId: number;
  guestRequestId: string;
  kind: MediaKind;
  tmdbId: number;
  title: string;
  seasons: Seasons | null;
  requester: { jellyfinId: string; name: string };
  state: RequestState;
  progress: number | null;
  etaSec: number | null;
  reason: string | null;
  followers: { jellyfinId: string; name: string; guestRequestId: string }[];
  /** When it was first asked for (Seerr's time for imported history). */
  createdAt: string;
  /** Phase 9: brought over from Seerr; the guest creates the row if it has never seen it, and never emails for it. */
  imported: boolean;
}
export interface ChangesAnswer { changes: RequestChange[]; cursor: number }

/** A row on the admin Requests page. */
export interface AdminRequest {
  id: number;
  kind: MediaKind;
  tmdbId: number;
  title: string;
  year: number | null;
  poster: string | null;
  seasons: Seasons | null;
  requester: string;
  followers: string[];
  state: RequestState;
  reason: string | null;
  progress: number | null;
  etaSec: number | null;
  createdAt: string;
  decidedBy: string | null;
}

const Limit = z.object({ count: z.number().int().min(1).max(1000), days: z.number().int().min(1).max(365) }).nullable();
export const PersonSettings = z.object({
  jellyfinId: z.string().min(1).max(64),
  name: z.string().max(128),
  autoApprove: z.boolean(),
  movieLimit: Limit,
  seasonLimit: Limit,
});
export type PersonSettings = z.infer<typeof PersonSettings>;

/** A row on the guest's My requests page (only their own). */
export interface GuestRequest {
  id: string;
  kind: MediaKind;
  tmdbId: number;
  title: string;
  poster: string | null;
  seasons: Seasons | null;
  state: RequestState;
  progress: number | null;
  etaSec: number | null;
  reason: string | null;
  watchUrl: string | null;
  createdAt: string;
}

export const GuestRequestBody = z
  .object({ kind: MediaKind, tmdbId: z.number().int().min(1).max(1e9), seasons: Seasons.optional() })
  .refine((r) => (r.kind === 'show') === (r.seasons !== undefined), { message: 'seasons only for shows', path: ['seasons'] });
export type GuestRequestBody = z.infer<typeof GuestRequestBody>;
