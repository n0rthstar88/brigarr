import { describe, expect, it } from 'vitest';
import { DeleteRequest, DismissRequest, FixRequest, ProblemKind } from '../src';

describe('problems contracts', () => {
  it('has exactly the ten problem kinds (8c adds indexer-failing)', () => {
    expect(ProblemKind.options).toEqual([
      'folder-twice', 'wrong-type', 'jellyfin-type', 'duplicate', 'wrong-section',
      'unowned-folder', 'missing-files', 'metadata', 'quality-drift', 'indexer-failing',
    ]);
  });
  it('limits a dismiss note to 500 characters', () => {
    expect(DismissRequest.safeParse({ note: 'a'.repeat(500) }).success).toBe(true);
    expect(DismissRequest.safeParse({ note: 'a'.repeat(501) }).success).toBe(false);
    expect(DismissRequest.safeParse({}).success).toBe(true);
  });
  it('rejects an unknown fix id', () => {
    expect(FixRequest.safeParse({ fix: 'unlink', fingerprint: 'f' }).success).toBe(true);
    expect(FixRequest.safeParse({ fix: 'delete-everything', fingerprint: 'f' }).success).toBe(false);
  });
  it('needs a confirm text to delete', () => {
    expect(DeleteRequest.safeParse({ fingerprint: 'f' }).success).toBe(false);
    expect(DeleteRequest.safeParse({ fingerprint: 'f', confirm: '3 B' }).success).toBe(true);
  });
});
