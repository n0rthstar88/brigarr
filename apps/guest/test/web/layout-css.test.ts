import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('guest layout', () => {
  it('on wide screens the footer spans the page, not the 180 px tab column (final review I1)', () => {
    const css = readFileSync(join(__dirname, '../../src/web/guest.css'), 'utf8');
    const wide = /@media \(min-width: 720px\) \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
    expect(wide).toMatch(/\.g-shell > \.hm-footer \{[^}]*grid-column: 1 \/ -1/);
  });
});
