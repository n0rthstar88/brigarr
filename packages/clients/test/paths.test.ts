import { describe, expect, it } from 'vitest';
import { driveFromPath, sectionFromRoot } from '../src/paths';

describe('driveFromPath', () => {
  it.each([
    ['/data/Media-Server/Movies/Movies/Akira (1988)', 'data'],
    ['/data2/Media-Server/Shows/Shows/3 Body Problem', 'data2'],
    ['/data3/Media-Server/Kids/Movies/Kiki', 'data3'],
    ['/data', 'data'],
    ['/data/', 'data'],
    ['/data//x', 'data'],
    ['/database/x', null],
    ['/data4/x', 'data4'],
    ['/data1/x', null],
    ['/Data/x', null],
    ['relative/data/x', null],
    [null, null],
  ] as const)('%s -> %s', (path, drive) => {
    expect(driveFromPath(path)).toBe(drive);
  });
});

describe('sectionFromRoot', () => {
  it.each([
    ['/data3/Media-Server/Kids/Shows/', 'show', 'kids-shows'],
    ['/data3/Media-Server/Kids/Movies', 'movie', 'kids-movies'],
    ['/data3/Media-Server/Anime Movies', 'movie', 'anime-movies'],
    ['/data3/Media-Server/Anime Shows/', 'show', 'anime-shows'],
    ['/data/Media-Server/Anime', 'movie', 'anime'],
    ['/data/Media-Server/Anime', 'show', 'anime'],
    ['/data2/Media-Server/Movies/Movies', 'movie', 'movies'],
    ['/data2/Media-Server/Shows/Shows', 'show', 'shows'],
    ['/data/SABNZBD/complete', 'movie', 'other'],
    ['/data/Media-Server/anime', 'movie', 'other'],
    ['/elsewhere/Media-Server/Anime', 'movie', 'other'],
    [null, 'show', 'other'],
  ] as const)('%s (%s) -> %s', (root, kind, section) => {
    expect(sectionFromRoot(root, kind)).toBe(section);
  });
});
