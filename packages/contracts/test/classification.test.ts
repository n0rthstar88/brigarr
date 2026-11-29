import { describe, expect, it } from 'vitest';
import { LibraryQuery, REVIEW_REASON_TEXT, ReviewReason, SAME_PLACE, Tag } from '../src/index';

describe('classification contracts', () => {
  it('knows the spec tags and not section ids', () => {
    expect(Tag.safeParse('subbed').success).toBe(true);
    expect(Tag.safeParse('anime-movies').success).toBe(false);
  });

  it('no longer has the PG-without-Family review reason (rule B)', () => {
    expect(ReviewReason.options).not.toContain('pg-without-family');
  });

  it('has plain text for every review reason', () => {
    expect(Object.keys(REVIEW_REASON_TEXT).sort()).toEqual(ReviewReason.options.slice().sort());
  });

  it('accepts the new library filters', () => {
    expect(LibraryQuery.parse({ review: '1', target: 'anime-shows' })).toMatchObject({ review: '1', target: 'anime-shows' });
    expect(LibraryQuery.safeParse({ target: 'anime' }).success).toBe(false);
  });

  it('treats the shared Anime folder as no target section', () => {
    expect(SAME_PLACE.anime).toBeNull();
    expect(SAME_PLACE.movies).toBe('movies');
  });
});
