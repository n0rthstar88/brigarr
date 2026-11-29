import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** Authenticator-app codes (RFC 6238, SHA-1, 6 digits, 30 s) for the owner's optional second step. */

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function toBase32(buf: Buffer): string {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function fromBase32(s: string): Buffer {
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of s.replace(/=+$/, '').toUpperCase()) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error('not base32');
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

export function newSecret(): string {
  return toBase32(randomBytes(20));
}

/** The code for unix time `t` (seconds). */
export function codeAt(secret: string, t: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(t / 30)));
  const h = createHmac('sha1', fromBase32(secret)).update(counter).digest();
  const off = h[h.length - 1]! & 15;
  const n = (h.readUInt32BE(off) & 0x7fffffff) % 1_000_000;
  return String(n).padStart(6, '0');
}

export function verify(secret: string, code: string, t: number, window = 1): boolean {
  return matchStep(secret, code, t, window) !== null;
}

/** The 30-second step a code belongs to (within the window), or null: lets a caller refuse a code used before. */
export function matchStep(secret: string, code: string, t: number, window = 1): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  let step: number | null = null;
  for (let d = -window; d <= window; d++) {
    if (timingSafeEqual(Buffer.from(codeAt(secret, t + d * 30)), Buffer.from(code))) step = Math.floor((t + d * 30) / 30);
  }
  return step;
}

export function otpauthUrl(secret: string, username: string): string {
  return `otpauth://totp/Brigarr:${encodeURIComponent(username)}?secret=${secret}&issuer=Brigarr&algorithm=SHA1&digits=6&period=30`;
}
