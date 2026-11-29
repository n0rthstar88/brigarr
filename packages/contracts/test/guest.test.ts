import { describe, expect, it } from 'vitest';
import { KID_RATINGS, PinBody, SignInBody, isLimited, type Viewer } from '../src';

const v = (o: Partial<Viewer>): Viewer => ({ guestId: 1, jellyfinId: 'j', name: 'n', role: 'member', kidsProfile: false, ...o });

describe('guest contracts', () => {
  it('PIN is 4 to 6 digits', () => {
    for (const bad of ['123', '1234567', '12a4', '']) expect(PinBody.safeParse({ pin: bad }).success).toBe(false);
    for (const ok of ['1234', '123456']) expect(PinBody.safeParse({ pin: ok }).success).toBe(true);
  });
  it('username is at most 128 characters', () => {
    expect(SignInBody.safeParse({ username: 'a'.repeat(129), password: 'x' }).success).toBe(false);
    expect(SignInBody.safeParse({ username: 'a', password: '' }).success).toBe(true);
    expect(SignInBody.safeParse({ username: '', password: 'x' }).success).toBe(false);
  });
  it('kid ratings are exactly the six', () => {
    expect([...KID_RATINGS].sort()).toEqual(['G', 'PG', 'TV-G', 'TV-PG', 'TV-Y', 'TV-Y7']);
  });
  it('kid or kids profile is limited', () => {
    expect(isLimited(v({ role: 'kid' }))).toBe(true);
    expect(isLimited(v({ kidsProfile: true }))).toBe(true);
    expect(isLimited(v({ role: 'owner' }))).toBe(false);
  });
});
