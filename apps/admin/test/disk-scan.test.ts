import { chmodSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { normPath, scanRoots } from '../src/server/disk-scan';

function tree(files: Record<string, string>): string {
  const base = mkdtempSync(join(tmpdir(), 'scan-'));
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(join(base, rel, '..'), { recursive: true });
    writeFileSync(join(base, rel), body);
  }
  return base;
}

describe('normPath', () => {
  it('normalises case and slashes', () => {
    expect(normPath('/data/Media-Server/Anime/Akira (1988)/')).toBe('/data/media-server/anime/akira (1988)');
    expect(normPath('/data//media-server/anime/akira (1988)')).toBe('/data/media-server/anime/akira (1988)');
    expect(normPath('/data/Media-Server/Anime/Akira (1988)')).toBe(normPath('/data/media-server/anime/akira (1988)//'));
  });
});

describe('scanRoots', () => {
  it('scan lists child folders with files and never follows symlinks', async () => {
    const base = tree({
      'Anime/Akira (1988)/Akira.mkv': 'xx',
      'Anime/Akira (1988)/extras/NCED.mkv': 'x',
      'Anime/Show/Season 1/Show - S01E01.mkv': 'x',
      'outside/secret.mkv': 'xxxx',
    });
    symlinkSync(join(base, 'outside'), join(base, 'Anime', 'Linked'));
    symlinkSync(join(base, 'outside', 'secret.mkv'), join(base, 'Anime', 'Show', 'link.mkv'));
    const r = await scanRoots([join(base, 'Anime')]);
    expect(r.errors).toEqual([]);
    const byName = Object.fromEntries(r.folders.map((f) => [f.path.slice(base.length), f]));
    expect(Object.keys(byName).sort()).toEqual(['/Anime/Akira (1988)', '/Anime/Show']);
    expect(byName['/Anime/Akira (1988)']!.files).toEqual([{ rel: 'Akira.mkv', bytes: 2 }, { rel: 'extras/NCED.mkv', bytes: 1 }]);
    expect(byName['/Anime/Show']!.files).toEqual([{ rel: 'Season 1/Show - S01E01.mkv', bytes: 1 }]);
    expect(byName['/Anime/Show']!.root).toBe(join(base, 'Anime'));
  });

  it('scan error on one root lands in errors, other roots still scanned', async () => {
    const base = tree({ 'Movies/Movies/Lo (2009)/lo.mkv': 'x' });
    const r = await scanRoots([join(base, 'missing'), join(base, 'Movies/Movies')]);
    expect(r.errors).toEqual([`cannot read ${join(base, 'missing')}`]);
    expect(r.folders.map((f) => f.path)).toEqual([join(base, 'Movies/Movies/Lo (2009)')]);
  });

  // chmod 000 doesn't stop root (the Docker build runs the suite as root), so this runs only as a normal user.
  it.skipIf(process.getuid?.() === 0)('an unreadable title folder is listed in unreadable, not errors; the root still counts', async () => {
    const base = tree({ 'Movies/Movies/Lo (2009)/lo.mkv': 'x', 'Movies/Movies/Locked (2001)/x.mkv': 'x' });
    chmodSync(join(base, 'Movies/Movies/Locked (2001)'), 0o000);
    try {
      const r = await scanRoots([join(base, 'Movies/Movies')]);
      expect(r.errors).toEqual([]);
      expect(r.unreadable).toEqual([join(base, 'Movies/Movies/Locked (2001)')]);
      expect(r.folders.map((f) => f.path)).toEqual([join(base, 'Movies/Movies/Lo (2009)')]);
    } finally {
      chmodSync(join(base, 'Movies/Movies/Locked (2001)'), 0o755);
    }
  });

  it('stops at depth 4', async () => {
    const base = tree({ 'Shows/A/1/2/3/deep.mkv': 'x', 'Shows/A/1/2/ok.mkv': 'x' });
    const r = await scanRoots([join(base, 'Shows')]);
    expect(r.folders[0]!.files.map((f) => f.rel)).toEqual(['1/2/ok.mkv']);
  });
});
