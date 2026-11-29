import { describe, expect, it } from 'vitest';
import { codeAt, newSecret, otpauthUrl, verify } from '../src/server/totp';

// RFC 6238 appendix B, SHA-1 seed "12345678901234567890" in base32.
const RFC = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

describe('authenticator codes (TOTP)', () => {
  it('matches the RFC 6238 SHA-1 test vectors (6 digits)', () => {
    expect(codeAt(RFC, 59)).toBe('287082');
    expect(codeAt(RFC, 1111111109)).toBe('081804');
    expect(codeAt(RFC, 1234567890)).toBe('005924');
  });

  it('accepts one step either side, refuses two', () => {
    const t = 1_800_000_000;
    expect(verify(RFC, codeAt(RFC, t - 30), t)).toBe(true);
    expect(verify(RFC, codeAt(RFC, t + 30), t)).toBe(true);
    expect(verify(RFC, codeAt(RFC, t - 60), t)).toBe(false);
    expect(verify(RFC, 'abcdef', t)).toBe(false);
  });

  it('new secrets are 20 random bytes in base32, and the app link names Brigarr', () => {
    const s = newSecret();
    expect(s).toMatch(/^[A-Z2-7]{32}$/);
    expect(newSecret()).not.toBe(s);
    expect(otpauthUrl(s, 'owner')).toBe(`otpauth://totp/Brigarr:owner?secret=${s}&issuer=Brigarr&algorithm=SHA1&digits=6&period=30`);
  });
});
