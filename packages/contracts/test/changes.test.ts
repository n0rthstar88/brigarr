import { describe, expect, it } from 'vitest';
import { ApplyBody, MoveRequest, Tag, isBrigarrTag } from '../src';

describe('tags', () => {
  it('accepts any drive tag and rejects section names', () => {
    expect(Tag.safeParse('data7').success).toBe(true);
    expect(Tag.safeParse('anime-movies').success).toBe(false);
    expect(isBrigarrTag('keep')).toBe(false);
    expect(isBrigarrTag('pg13')).toBe(true);
    expect(isBrigarrTag('data3')).toBe(true);
  });
});

describe('ApplyBody', () => {
  it('defaults options', () => {
    expect(ApplyBody.parse({ fingerprint: 'a'.repeat(64) }).options.assignProfile).toBe(false);
    expect(ApplyBody.safeParse({ fingerprint: 'a' }).success).toBe(false);
  });
});

describe('MoveRequest', () => {
  it('needs a destination and 1..200 keys', () => {
    expect(MoveRequest.safeParse({ keys: ['radarr:1'] }).success).toBe(false);
    expect(MoveRequest.parse({ keys: ['radarr:1'], drive: 'data3' }).allowCrossDrive).toBe(false);
    expect(MoveRequest.safeParse({ keys: ['radarr:1'], section: 'movies' }).success).toBe(true);
    const keys = Array.from({ length: 201 }, (_, i) => `radarr:${i}`);
    expect(MoveRequest.safeParse({ keys, drive: 'data' }).success).toBe(false);
    expect(MoveRequest.safeParse({ keys: [], drive: 'data' }).success).toBe(false);
  });
});
