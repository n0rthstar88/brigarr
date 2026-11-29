import { describe, expect, it } from 'vitest';
import { checkPassword, checkUsername, INVALID_INVITE, NewInviteBody } from '../src/invites';

describe('invite contracts', () => {
  it('usernames: 3–32 letters, digits, . _ -', () => {
    expect(checkUsername('brigarr-test-regular')).toBeNull();
    expect(checkUsername('ab')).not.toBeNull();
    expect(checkUsername('a b')).not.toBeNull();
    expect(checkUsername('x'.repeat(33))).not.toBeNull();
  });
  it('passwords: 8 or more, not the username', () => {
    expect(checkPassword('1234567', 'sam')).not.toBeNull();
    expect(checkPassword('Brigarr-Test-1', 'brigarr-test-1')).not.toBeNull();
    expect(checkPassword('long enough pw', 'sam')).toBeNull();
  });
  it('new invite defaults and allowed values', () => {
    expect(NewInviteBody.parse({ kind: 'regular' })).toEqual({ kind: 'regular', note: '', days: 7, uses: 1 });
    expect(NewInviteBody.safeParse({ kind: 'kid', days: 5 }).success).toBe(false);
    expect(NewInviteBody.safeParse({ kind: 'admin' }).success).toBe(false);
    expect(NewInviteBody.safeParse({ kind: 'kid', note: 'x'.repeat(61) }).success).toBe(false);
  });
  it('one plain message for unusable invites', () => {
    expect(INVALID_INVITE).toBe("This invite isn't valid anymore. Ask the person who sent it for a new one.");
  });
});
