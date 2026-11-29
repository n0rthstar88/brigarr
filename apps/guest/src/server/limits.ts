import { KID_RATINGS, isLimited, type Viewer } from '@brigarr/contracts';

/** The guest side's limit rules (spec 6.2, James's option A). Pure: no I/O. */

export interface LimitContext {
  /** In the library and visible to this viewer in Jellyfin (kid account: its own view; kids profile: the Kids libraries). */
  visible: (kind: 'movie' | 'show', tmdbId: number) => boolean;
  /** The title's US rating, or null when unknown. */
  rating: (kind: 'movie' | 'show', tmdbId: number) => string | null;
}

export interface Limitable { kind: 'movie' | 'show'; tmdbId: number; adult: boolean }

export function allowed(card: Limitable, viewer: Pick<Viewer, 'role' | 'kidsProfile'>, ctx: LimitContext): boolean {
  if (card.adult) return false;
  if (!isLimited(viewer)) return true;
  if (ctx.visible(card.kind, card.tmdbId)) return true;
  const rating = ctx.rating(card.kind, card.tmdbId);
  return rating !== null && KID_RATINGS.has(rating);
}

export function filterCards<T extends Limitable>(cards: T[], viewer: Pick<Viewer, 'role' | 'kidsProfile'>, ctx: LimitContext): T[] {
  return cards.filter((c) => allowed(c, viewer, ctx));
}

/** Role from the Jellyfin account (shared with the admin piece, which re-derives requesters' roles). */
export { guestRole as roleFor } from '@brigarr/clients';

/** The Kids libraries' Jellyfin ids (for a kids profile's "visible"). */
export function kidsLibraryIds(libraries: { id: string; name: string }[], kidsLibraries: string[]): string[] {
  const names = new Set(kidsLibraries.map((n) => n.toLowerCase()));
  return libraries.filter((l) => names.has(l.name.toLowerCase())).map((l) => l.id);
}
