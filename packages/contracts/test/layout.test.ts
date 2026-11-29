import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LAYOUT, Drive, JELLYFIN_LIBRARIES, Layout, SECTION_APP, SECTION_FOLDERS, TargetSection,
  legacyAnimeRoot, rootPath,
} from '../src';

describe('layout', () => {
  it('builds root paths', () => {
    expect(rootPath('data2', 'anime-shows')).toBe('/data2/Media-Server/Anime Shows');
    expect(rootPath('data', 'movies')).toBe('/data/Media-Server/Movies/Movies');
    expect(rootPath('data3', 'kids-shows')).toBe('/data3/Media-Server/Kids/Shows');
    expect(legacyAnimeRoot('data3')).toBe('/data3/Media-Server/Anime');
  });

  it('validates drive names', () => {
    expect(Drive.safeParse('data1').success).toBe(false);
    expect(Drive.safeParse('data').success).toBe(true);
    expect(Drive.safeParse('data4').success).toBe(true);
    expect(Drive.safeParse('data10').success).toBe(true);
    expect(Drive.safeParse('Data').success).toBe(false);
  });

  it('validates the layout', () => {
    expect(Layout.safeParse({ drives: ['data'], defaultDrive: 'data3' }).success).toBe(false);
    expect(Layout.safeParse({ drives: ['data', 'data'], defaultDrive: 'data' }).success).toBe(false);
    expect(Layout.safeParse({ drives: [], defaultDrive: 'data' }).success).toBe(false);
    expect(Layout.safeParse(DEFAULT_LAYOUT).success).toBe(true);
    expect(DEFAULT_LAYOUT.defaultDrive).toBe('data3');
  });

  it('covers every target section', () => {
    for (const s of TargetSection.options) {
      expect(SECTION_FOLDERS[s]).toBeTruthy();
      expect(SECTION_APP[s]).toMatch(/^(sonarr|radarr)$/);
      expect(JELLYFIN_LIBRARIES[s].name).toBeTruthy();
    }
    expect(SECTION_APP['anime-movies']).toBe('radarr');
    expect(SECTION_APP['kids-shows']).toBe('sonarr');
    expect(JELLYFIN_LIBRARIES['kids-movies']).toEqual({ name: 'Kids Movies', collectionType: 'movies' });
  });
});
