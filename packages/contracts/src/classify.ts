import type { Classification, ClassifyFacts, RatingTag, ReviewReason, Tag } from './classification';
import type { LibraryItem, TargetSection } from './library';

/** Section names as people read them. */
export const TARGET_NAMES: Record<TargetSection, string> = {
  movies: 'Movies',
  shows: 'Shows',
  'anime-movies': 'Anime Movies',
  'anime-shows': 'Anime Shows',
  'kids-movies': 'Kids Movies',
  'kids-shows': 'Kids Shows',
};

const FILM_RATINGS: Record<string, RatingTag> = { G: 'g', PG: 'pg', 'PG-13': 'pg13', R: 'r', 'NC-17': 'nc17' };
const TV_RATINGS: Record<string, RatingTag> = {
  'TV-Y': 'tv-y', 'TV-Y7': 'tv-y7', 'TV-Y7-FV': 'tv-y7', 'TV-G': 'tv-g', 'TV-PG': 'tv-pg', 'TV-14': 'tv-14', 'TV-MA': 'tv-ma',
};

function usRating(cert: string | null, kind: 'movie' | 'show'): RatingTag | null {
  const c = cert?.trim().toUpperCase();
  if (!c) return null;
  // Sonarr's ratings come from TVDB; only TV-* values on a show are US ones (a bare "PG" there is foreign).
  return TV_RATINGS[c] ?? (kind === 'movie' ? FILM_RATINGS[c] ?? null : null);
}

/** The US rating tag: the app's value if it's a US rating, else TMDB's US rating, else unrated. */
export function ratingTag(cert: string | null, kind: 'movie' | 'show', tmdbUs: string | null): RatingTag {
  return usRating(cert, kind) ?? usRating(tmdbUs, kind) ?? 'unrated';
}

/** An id that survives rebuilding Sonarr/Radarr (their own ids change; TMDB/TVDB ids don't). */
export function stableId(item: LibraryItem): string {
  if (item.kind === 'movie') return item.tmdbId !== null ? `tmdb:movie:${item.tmdbId}` : item.key;
  if (item.tvdbId !== null) return `tvdb:${item.tvdbId}`;
  return item.tmdbId !== null ? `tmdb:tv:${item.tmdbId}` : item.key;
}

export function audioTag(languages: string[] | null): 'en-dub' | 'dual-audio' | null {
  if (!languages || !languages.includes('English')) return null;
  return languages.some((l) => l !== 'English') ? 'dual-audio' : 'en-dub';
}

const KIDS_RATINGS = new Set<RatingTag>(['g', 'tv-y', 'tv-y7', 'tv-g']);
const PG_RATINGS = new Set<RatingTag>(['pg', 'tv-pg']);
const ANIME_KEYWORD_ID = 210024;

const RATING_NAMES: Record<RatingTag, string> = {
  g: 'G', pg: 'PG', pg13: 'PG-13', r: 'R', nc17: 'NC-17', 'tv-y': 'TV-Y', 'tv-y7': 'TV-Y7', 'tv-g': 'TV-G',
  'tv-pg': 'TV-PG', 'tv-14': 'TV-14', 'tv-ma': 'TV-MA', unrated: 'unrated',
};

/** Proposed section, tags and review reasons for one title (spec section 3, "Classification rules"). */
export function classify(item: LibraryItem, facts: ClassifyFacts, pin: TargetSection | null): Classification {
  const genres = new Set([...item.genres, ...(facts.tmdb?.genres ?? [])].map((g) => g.trim().toLowerCase()));
  const has = (g: string) => genres.has(g);
  const why: string[] = [];
  const review: ReviewReason[] = [];
  const isMovie = item.kind === 'movie';

  const animated = has('animation') || has('anime');
  const japanese = item.originalLanguage === 'Japanese' || (facts.tmdb?.originCountries ?? []).includes('JP');
  const animeKeyword =
    item.keywords.some((k) => k.trim().toLowerCase() === 'anime') ||
    (facts.tmdb?.keywords ?? []).some((k) => k.id === ANIME_KEYWORD_ID || k.name.trim().toLowerCase() === 'anime');
  const isAnime = animated && (japanese || animeKeyword);
  if (isAnime) why.push(japanese ? 'Japanese animation, so Anime' : 'Animation with the anime keyword, so Anime');

  // Kid genres come from Sonarr/Radarr only. TMDB tags adult sitcoms like The Simpsons "Family",
  // which would skip the review the spec asks for (TV-PG without a Family/Children genre).
  const appGenres = new Set(item.genres.map((g) => g.trim().toLowerCase()));
  const kidGenre = appGenres.has('family') || appGenres.has('children') || appGenres.has('kids');
  const kidish = kidGenre || animated;
  const rating = ratingTag(item.certification, item.kind, facts.tmdb?.usCertification ?? null);
  const ratingName = RATING_NAMES[rating];

  let kids = false;
  if (KIDS_RATINGS.has(rating)) {
    if (has('horror')) {
      review.push('kids-rating-adult-genre');
      why.push(`Rated ${ratingName} but has a Horror genre`);
    } else {
      kids = true;
      why.push(`Rated ${ratingName}, so Kids`);
    }
  } else if (PG_RATINGS.has(rating)) {
    if (kidGenre) {
      kids = true;
      why.push(`Rated ${ratingName} with a Family or Children genre, so Kids`);
    } else {
      // James's rule B (2026-11-22): not Kids and no review; he pins any he wants in Kids.
      why.push(`Rated ${ratingName} without a Family or Children genre, so not Kids`);
    }
  } else if (rating === 'unrated') {
    if (kidish) {
      review.push('unrated-kidish');
      why.push('No US rating, and it may be for kids');
    } else {
      why.push('No US rating, so never Kids');
    }
  } else {
    why.push(`Rated ${ratingName}, which is never Kids`);
  }

  if (!isMovie && !isAnime && (item.seriesType === 'anime' || has('anime'))) {
    review.push('anime-conflict');
    why.push('Sonarr marks it as anime, but it is not Japanese animation');
  }
  // Sonarr counts monitored episodes; 0 means unknown (e.g. an unmonitored show), not a one-off.
  if (!isMovie && item.episodeCount === 1) {
    review.push('looks-like-movie');
    why.push('Only one episode');
  }
  if (isMovie ? item.tmdbId === null : item.tvdbId === null && item.tmdbId === null) {
    review.push('no-match');
    why.push('No TMDB or TVDB id');
  }

  const suggested: TargetSection = kids
    ? isMovie ? 'kids-movies' : 'kids-shows'
    : isAnime ? isMovie ? 'anime-movies' : 'anime-shows'
    : isMovie ? 'movies' : 'shows';
  const section = pin ?? (review.length === 0 ? suggested : null);
  if (pin) why.push(`Pinned to ${TARGET_NAMES[pin]}`);

  const tags: Tag[] = [isMovie ? 'movie' : 'show'];
  if (isAnime || pin?.startsWith('anime-')) tags.push('anime');
  if (section?.startsWith('kids-')) tags.push('kids');
  tags.push(rating);
  const audio = audioTag(facts.audioLanguages ?? item.audioLanguages);
  if (audio) tags.push(audio);
  if (item.drive) tags.push(item.drive);
  if (review.length > 0 && !pin) tags.push('needs-review');
  if (pin) tags.push('pinned');

  return {
    key: item.key,
    stableId: stableId(item),
    current: item.section,
    suggested,
    section,
    rating,
    tags,
    review,
    pinned: pin,
    why,
  };
}
