import { describe, expect, it } from 'vitest';
import { DecideBody, NewRequest, RequestState, STATE_WORDS, Seasons } from '../src';

describe('request contracts', () => {
  it('decline needs a reason; approve does not', () => {
    expect(DecideBody.safeParse({ approve: false, by: { jellyfinId: 'j' } }).success).toBe(false);
    expect(DecideBody.safeParse({ approve: false, reason: '  ', by: { jellyfinId: 'j' } }).success).toBe(false);
    expect(DecideBody.safeParse({ approve: false, reason: 'Not on Usenet', by: { jellyfinId: 'j' } }).success).toBe(true);
    expect(DecideBody.safeParse({ approve: true, by: { jellyfinId: 'j' } }).success).toBe(true);
    expect(DecideBody.safeParse({ approve: false, reason: 'x'.repeat(201), by: { jellyfinId: 'j' } }).success).toBe(false);
  });
  it('seasons are all or a non-empty list', () => {
    expect(Seasons.safeParse([]).success).toBe(false);
    expect(Seasons.safeParse('all').success).toBe(true);
    expect(Seasons.safeParse([1, 2]).success).toBe(true);
    expect(Seasons.safeParse([-1]).success).toBe(false);
  });
  it('a new request has a uuid and seasons only for shows', () => {
    const base = { guestRequestId: '7379aba1-3001-4093-b308-a9d2a561e3ea', requester: { jellyfinId: 'j', name: 'n' }, tmdbId: 1 };
    expect(NewRequest.safeParse({ ...base, kind: 'movie' }).success).toBe(true);
    expect(NewRequest.safeParse({ ...base, kind: 'movie', seasons: 'all' }).success).toBe(false);
    expect(NewRequest.safeParse({ ...base, kind: 'show', seasons: [1] }).success).toBe(true);
    expect(NewRequest.safeParse({ ...base, kind: 'show' }).success).toBe(false);
    expect(NewRequest.safeParse({ ...base, guestRequestId: 'x', kind: 'movie' }).success).toBe(false);
  });
  it('every state has words', () => {
    for (const s of RequestState.options) expect(STATE_WORDS[s]).toBeTruthy();
    expect(STATE_WORDS.review).toBe('Approved — getting it ready');
    expect(STATE_WORDS.finding).toBe('Finding the best version');
  });
});
