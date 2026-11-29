import { describe, expect, it } from 'vitest';
import { LibraryQuery, normalizeForSearch } from '../src/index';

describe('normalizeForSearch', () => {
  it('drops apostrophes so kikis matches Kiki\'s', () => {
    expect(normalizeForSearch("Kiki's Delivery Service")).toContain('kikis');
    expect(normalizeForSearch('Kiki’s')).toBe('kikis');
  });
  it('strips accents and case', () => {
    expect(normalizeForSearch('Pokémon')).toBe('pokemon');
  });
  it('turns punctuation into spaces and collapses them', () => {
    expect(normalizeForSearch('  Dune:  Part   Two ')).toBe('dune part two');
  });
});

describe('LibraryQuery', () => {
  it('applies paging defaults and limits', () => {
    expect(LibraryQuery.parse({})).toEqual({ limit: 60, offset: 0 });
    expect(LibraryQuery.safeParse({ limit: '999' }).success).toBe(false);
    expect(LibraryQuery.parse({ limit: '20', offset: '40' })).toEqual({ limit: 20, offset: 40 });
  });
});
