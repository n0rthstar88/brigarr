import { existsSync, mkdtempSync, readdirSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createImageCache } from '../src/server/images';

const tmdb = (calls: string[]) => ({
  image: async (size: string, file: string) => { calls.push(`${size}${file}`); return { contentType: 'image/jpeg', body: new Uint8Array(400).fill(1) }; },
});

describe('image cache', () => {
  it('image proxy refuses anything but tmdb files', async () => {
    const calls: string[] = [];
    const cache = createImageCache({ dir: mkdtempSync(join(tmpdir(), 'img-')), maxBytes: 10_000, tmdb: tmdb(calls) });
    for (const [size, file] of [['w342', '/../../etc/passwd'], ['original', '/abcdefghij.jpg'], ['w342', '/notafile'], ['w342', 'abcdefghij.jpg'], ['w342', '/abcdefghij.jpg/../x.jpg']]) {
      await expect(cache.get(size!, file!)).rejects.toThrow('not allowed');
    }
    expect(calls).toEqual([]);
  });

  it('serves from disk the second time', async () => {
    const calls: string[] = [];
    const dir = mkdtempSync(join(tmpdir(), 'img-'));
    const cache = createImageCache({ dir, maxBytes: 10_000, tmdb: tmdb(calls) });
    expect((await cache.get('w342', '/abcdefghij.jpg')).body.length).toBe(400);
    expect((await cache.get('w342', '/abcdefghij.jpg')).contentType).toBe('image/jpeg');
    expect(calls).toEqual(['w342/abcdefghij.jpg']);
    expect(existsSync(join(dir, 'w342', 'abcdefghij.jpg'))).toBe(true);
  });

  it('two requests for the same new image share one fetch and never see a half-written file', async () => {
    const calls: string[] = [];
    const dir = mkdtempSync(join(tmpdir(), 'img-'));
    const slow = { image: async (size: string, file: string) => { calls.push(`${size}${file}`); await new Promise((r) => setTimeout(r, 10)); return { contentType: 'image/jpeg', body: new Uint8Array(400).fill(2) }; } };
    const cache = createImageCache({ dir, maxBytes: 10_000, tmdb: slow });
    const [a, b] = await Promise.all([cache.get('w342', '/dddddddddd.jpg'), cache.get('w342', '/dddddddddd.jpg')]);
    expect(calls).toHaveLength(1);
    expect(a.body.length).toBe(400);
    expect(b.body.length).toBe(400);
    expect(readdirSync(join(dir, 'w342'))).toEqual(['dddddddddd.jpg']);
  });

  it('image cache evicts oldest past the cap', async () => {
    const calls: string[] = [];
    const dir = mkdtempSync(join(tmpdir(), 'img-'));
    const cache = createImageCache({ dir, maxBytes: 1_000, tmdb: tmdb(calls) });
    await cache.get('w342', '/aaaaaaaaaa.jpg');
    utimesSync(join(dir, 'w342', 'aaaaaaaaaa.jpg'), new Date(1_000_000), new Date(1_000_000));
    await cache.get('w342', '/bbbbbbbbbb.jpg');
    await cache.get('w342', '/cccccccccc.jpg');
    const left = readdirSync(join(dir, 'w342')).sort();
    expect(left).toEqual(['bbbbbbbbbb.jpg', 'cccccccccc.jpg']);
  });
});
