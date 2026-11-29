import { z } from 'zod';

/** Phase 6a: the guest side. */

export const GuestRole = z.enum(['owner', 'admin', 'member', 'kid']);
export type GuestRole = z.infer<typeof GuestRole>;

export const Viewer = z.object({
  guestId: z.number().int(),
  jellyfinId: z.string(),
  name: z.string(),
  role: GuestRole,
  /** A shared account switched into kids profile on this browser. */
  kidsProfile: z.boolean(),
});
export type Viewer = z.infer<typeof Viewer>;

/** Kid accounts and kids profiles get the kid limits. */
export const isLimited = (v: Pick<Viewer, 'role' | 'kidsProfile'>): boolean => v.role === 'kid' || v.kidsProfile;

/** US ratings a limited viewer may see when the title isn't already visible to them in Jellyfin (James's option A). */
export const KID_RATINGS: ReadonlySet<string> = new Set(['G', 'PG', 'TV-Y', 'TV-Y7', 'TV-G', 'TV-PG']);

export const MediaKind = z.enum(['movie', 'show']);
export type MediaKind = z.infer<typeof MediaKind>;

export const TitleCard = z.object({
  kind: MediaKind,
  tmdbId: z.number().int(),
  title: z.string(),
  year: z.number().int().nullable(),
  /** Our own /img path, never a TMDB URL. */
  poster: z.string().nullable(),
  available: z.boolean(),
});
export type TitleCard = z.infer<typeof TitleCard>;

export const Row = z.object({ id: z.string(), title: z.string(), items: z.array(TitleCard), error: z.string().nullable() });
export type Row = z.infer<typeof Row>;

export const CastMember = z.object({ personId: z.number().int(), name: z.string(), character: z.string().nullable(), photo: z.string().nullable() });
export type CastMember = z.infer<typeof CastMember>;

export const TitleDetails = TitleCard.extend({
  backdrop: z.string().nullable(),
  overview: z.string(),
  rating: z.string().nullable(),
  runtimeMin: z.number().int().nullable(),
  seasons: z.number().int().nullable(),
  genres: z.array(z.string()),
  cast: z.array(CastMember),
  similar: z.array(TitleCard),
  /** https://www.youtube.com/watch?v=… — a link only, opened when the guest presses Trailer. */
  trailer: z.string().nullable(),
  /** Opens the item in Jellyfin (public address) when it's in the library. */
  watchUrl: z.string().nullable(),
  /** This viewer may request it (6b): not in the library, allowed, and for limited viewers rated up to PG/TV-PG. */
  requestable: z.boolean(),
  /** Shows: the season numbers (specials left out) to choose from when requesting. */
  seasonNumbers: z.array(z.number().int()),
});
export type TitleDetails = z.infer<typeof TitleDetails>;

export const PersonDetails = z.object({
  personId: z.number().int(),
  name: z.string(),
  photo: z.string().nullable(),
  bio: z.string(),
  credits: z.array(TitleCard),
});
export type PersonDetails = z.infer<typeof PersonDetails>;

export type SessionInfo =
  | { signedIn: false; kidsLocked: boolean }
  | { signedIn: true; kidsLocked: boolean; viewer: Viewer; pinSet: boolean; /** Whose PIN guards this browser's kids profile. */ lockOwner?: string | null };

export const SignInBody = z.object({ username: z.string().trim().min(1).max(128), password: z.string().max(256) });
export type SignInBody = z.infer<typeof SignInBody>;

export const PinBody = z.object({ pin: z.string().regex(/^\d{4,6}$/) });
export type PinBody = z.infer<typeof PinBody>;

export const PinResetBody = z.object({ password: z.string().max(256) });
export type PinResetBody = z.infer<typeof PinResetBody>;

export const SearchQuery = z.object({ q: z.string().trim().min(1).max(100) });
export type SearchQuery = z.infer<typeof SearchQuery>;
