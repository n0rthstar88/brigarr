import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Image URLs carry a signature binding the file to the title (or person) it belongs to, so a page can't pair a hidden
 * title's poster file with an allowed title's id. Made only by the catalog, which only builds them for data it fetched.
 */
export function signImage(key: Buffer, size: string, file: string, k: string, id: number): string {
  return createHmac('sha256', key).update(`${size}\n${file}\n${k}\n${id}`).digest('hex').slice(0, 32);
}

export function imageSignatureOk(key: Buffer, size: string, file: string, k: string, id: number, sig: string): boolean {
  if (!/^[0-9a-f]{32}$/.test(sig)) return false;
  return timingSafeEqual(Buffer.from(signImage(key, size, file, k, id)), Buffer.from(sig));
}
