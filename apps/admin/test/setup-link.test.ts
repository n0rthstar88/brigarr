import { describe, expect, it } from 'vitest';
import { openDb } from '../src/server/db';
import { issueSetupCode, useSetupCode } from '../src/server/setup-link';

describe('one-time setup link', () => {
  const t0 = Date.parse('2026-11-28T12:00:00Z');

  it('code works once, second use refused', () => {
    const db = openDb(':memory:');
    const code = issueSetupCode(db, t0);
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(useSetupCode(db, code, t0 + 1000)).toBe(true);
    expect(useSetupCode(db, code, t0 + 2000)).toBe(false);
  });

  it('expired code refused (24 h)', () => {
    const db = openDb(':memory:');
    const code = issueSetupCode(db, t0);
    expect(useSetupCode(db, code, t0 + 24 * 3600_000 + 1)).toBe(false);
  });

  it('a new code replaces the old one; wrong codes refused', () => {
    const db = openDb(':memory:');
    const a = issueSetupCode(db, t0);
    const b = issueSetupCode(db, t0);
    expect(useSetupCode(db, a, t0)).toBe(false);
    expect(useSetupCode(db, 'x'.repeat(43), t0)).toBe(false);
    expect(useSetupCode(db, b, t0)).toBe(true);
  });

  it('only a hash is stored', () => {
    const db = openDb(':memory:');
    const code = issueSetupCode(db, t0);
    expect(JSON.stringify(db.prepare('SELECT * FROM setup_codes').all())).not.toContain(code);
  });
});
