import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { backupDir, dirBytes, freeBytes, restoreDir, rotate } from '../src/backup';

const tmp = () => mkdtempSync(join(tmpdir(), 'upd-'));
function tree() {
  const d = tmp();
  writeFileSync(join(d, 'config.xml'), '<x/>');
  mkdirSync(join(d, 'data'));
  writeFileSync(join(d, 'data', 'db.sqlite'), 'db');
  chmodSync(join(d, 'data', 'db.sqlite'), 0o600);
  mkdirSync(join(d, 'metadata'));
  writeFileSync(join(d, 'metadata', 'poster.jpg'), 'big');
  return d;
}

describe('backups', () => {
  it('backup then restore gives the same files and modes', async () => {
    const src = tree();
    const out = tmp();
    const b = await backupDir(src, join(out, 'sonarr-1.tar.gz'), { exclude: [] });
    expect(b.bytes).toBeGreaterThan(0);
    writeFileSync(join(src, 'config.xml'), 'changed');
    await restoreDir(b.file, src);
    expect(readFileSync(join(src, 'config.xml'), 'utf8')).toBe('<x/>');
    expect(statSync(join(src, 'data', 'db.sqlite')).mode & 0o777).toBe(0o600);
  });
  it('jellyfin excludes are left out; restore leaves excluded folders untouched', async () => {
    const src = tree();
    const out = tmp();
    const b = await backupDir(src, join(out, 'jellyfin-1.tar.gz'), { exclude: ['metadata', 'cache'] });
    writeFileSync(join(src, 'metadata', 'poster.jpg'), 'newer art');
    await restoreDir(b.file, src, ['metadata', 'cache']);
    expect(readFileSync(join(src, 'metadata', 'poster.jpg'), 'utf8')).toBe('newer art');
  });
  it('rotate keeps the newest 3', async () => {
    const d = tmp();
    for (let i = 1; i <= 5; i++) { writeFileSync(join(d, `sonarr-2026112${i}-000000.tar.gz`), 'x'); utimesSync(join(d, `sonarr-2026112${i}-000000.tar.gz`), i * 1000, i * 1000); }
    writeFileSync(join(d, 'radarr-20261120-000000.tar.gz'), 'x');
    const removed = await rotate(d, 'sonarr', 3);
    expect(removed.sort()).toEqual(['sonarr-20261121-000000.tar.gz', 'sonarr-20261122-000000.tar.gz']);
    expect(readdirSync(d).sort()).toEqual(['radarr-20261120-000000.tar.gz', 'sonarr-20261123-000000.tar.gz', 'sonarr-20261124-000000.tar.gz', 'sonarr-20261125-000000.tar.gz']);
  });
  it('sizes and free space', async () => {
    const d = tree();
    expect(await dirBytes(d)).toBe(4 + 2 + 3);
    expect(await freeBytes(d)).toBeGreaterThan(0);
  });
});

describe('backup size', () => {
  it('dirBytes leaves out excluded folders', async () => {
    const d = tree();
    expect(await dirBytes(d, ['metadata'])).toBe(4 + 2);
  });
});

describe('restore and rotate edge cases', () => {
  it('restore cleans files the new version made, keeping excluded folders', async () => {
    const src = tree();
    const out = tmp();
    const b = await backupDir(src, join(out, 'jellyfin-1.tar.gz'), { exclude: ['metadata'] });
    writeFileSync(join(src, 'data', 'db.sqlite-wal'), 'newer wal');
    writeFileSync(join(src, 'metadata', 'new.jpg'), 'art');
    await restoreDir(b.file, src, ['metadata']);
    expect(readdirSync(join(src, 'data')).sort()).toEqual(['db.sqlite']);
    expect(readdirSync(join(src, 'metadata')).sort()).toEqual(['new.jpg', 'poster.jpg']);
  });
  it('a failed backup leaves no partial file', async () => {
    const out = tmp();
    await expect(backupDir(join(out, 'nope'), join(out, 'x-1.tar.gz'), { exclude: [] })).rejects.toThrow();
    expect(readdirSync(out)).toEqual([]);
  });
  it('rotate matches only this service', async () => {
    const d = tmp();
    for (const f of ['radarr-20261121-000000.tar.gz', 'radarr-4k-20261121-000000.tar.gz', 'radarr-4k-20261122-000000.tar.gz']) writeFileSync(join(d, f), 'x');
    expect(await rotate(d, 'radarr', 0)).toEqual(['radarr-20261121-000000.tar.gz']);
  });
});
