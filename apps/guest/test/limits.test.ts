import type { Viewer } from '@brigarr/contracts';
import { describe, expect, it } from 'vitest';
import { allowed, filterCards, roleFor } from '../src/server/limits';

const v = (o: Partial<Viewer> = {}): Viewer => ({ guestId: 1, jellyfinId: 'j', name: 'n', role: 'member', kidsProfile: false, ...o });
const ctx = (visible: string[] = [], ratings: Record<string, string | null> = {}) => ({
  visible: (kind: string, id: number) => visible.includes(`${kind}:${id}`),
  rating: (kind: string, id: number) => ratings[`${kind}:${id}`] ?? null,
});
const hp = { kind: 'movie' as const, tmdbId: 671, adult: false };
const r = { kind: 'movie' as const, tmdbId: 1, adult: false };

describe('allowed', () => {
  it('member sees R, never adult', () => {
    expect(allowed(r, v(), ctx([], { 'movie:1': 'R' }))).toBe(true);
    expect(allowed({ ...r, adult: true }, v({ role: 'owner' }), ctx())).toBe(false);
  });
  it('kid sees a PG-13 title that is visible in Jellyfin (Harry Potter)', () => {
    expect(allowed(hp, v({ role: 'kid' }), ctx(['movie:671'], { 'movie:671': 'PG-13' }))).toBe(true);
  });
  it('kid does not see PG-13 that is not visible', () => {
    expect(allowed(hp, v({ role: 'kid' }), ctx([], { 'movie:671': 'PG-13' }))).toBe(false);
  });
  it('kid does not see unrated or unknown', () => {
    expect(allowed(r, v({ role: 'kid' }), ctx([], { 'movie:1': 'NR' }))).toBe(false);
    expect(allowed(r, v({ role: 'kid' }), ctx())).toBe(false);
  });
  it('kid sees PG and TV-PG', () => {
    expect(allowed(r, v({ role: 'kid' }), ctx([], { 'movie:1': 'PG' }))).toBe(true);
    expect(allowed({ kind: 'show', tmdbId: 2, adult: false }, v({ role: 'kid' }), ctx([], { 'show:2': 'TV-PG' }))).toBe(true);
  });
  it('kids profile follows the kid rule; a visible adult title is still never shown', () => {
    expect(allowed(r, v({ kidsProfile: true }), ctx([], { 'movie:1': 'R' }))).toBe(false);
    expect(allowed({ ...hp, adult: true }, v({ role: 'kid' }), ctx(['movie:671'], { 'movie:671': 'PG' }))).toBe(false);
  });
  it('filterCards keeps order', () => {
    const cards = [r, hp, { kind: 'movie' as const, tmdbId: 3, adult: false }];
    expect(filterCards(cards, v({ role: 'kid' }), ctx(['movie:671'], { 'movie:3': 'G' })).map((c) => c.tmdbId)).toEqual([671, 3]);
  });
});

const libs = [{ id: 'km', name: 'Kids Movies' }, { id: 'ks', name: 'Kids Shows' }, { id: 'mv', name: 'Movies' }];
const cfg = { ownerJellyfinId: 'james', kidsLibraries: ['Kids Movies', 'Kids Shows'] };
const u = (o: Record<string, unknown>) => ({ id: 'x', name: 'x', isAdmin: false, isDisabled: false, allLibraries: true, libraryIds: [], maxParentalRating: null, ...o });

describe('roleFor', () => {
  it('Mia and Leo (only Kids Movies + Kids Shows) is kid', () => {
    expect(roleFor(u({ allLibraries: false, libraryIds: ['km', 'ks'] }), libs, cfg)).toBe('kid');
  });
  it('limited to Kids Movies + Movies is still kid (fails closed)', () => {
    expect(roleFor(u({ allLibraries: false, libraryIds: ['km', 'mv'] }), libs, cfg)).toBe('kid');
  });
  it('limited to Movies only is a member', () => {
    expect(roleFor(u({ allLibraries: false, libraryIds: ['mv'] }), libs, cfg)).toBe('member');
  });
  it('parental rating set is kid', () => {
    expect(roleFor(u({ maxParentalRating: 10 }), libs, cfg)).toBe('kid');
  });
  it('all libraries non-admin is member', () => {
    expect(roleFor(u({}), libs, cfg)).toBe('member');
  });
  it('admin with OWNER id is owner, other admin is admin', () => {
    expect(roleFor(u({ id: 'james', isAdmin: true }), libs, cfg)).toBe('owner');
    expect(roleFor(u({ id: 'johnny', isAdmin: true }), libs, cfg)).toBe('admin');
  });
  it('disabled is disabled, even for an admin', () => {
    expect(roleFor(u({ isDisabled: true, isAdmin: true }), libs, cfg)).toBe('disabled');
  });
  it('kids library names match case-insensitively', () => {
    expect(roleFor(u({ allLibraries: false, libraryIds: ['km'] }), [{ id: 'km', name: 'kids movies' }], cfg)).toBe('kid');
  });
});
