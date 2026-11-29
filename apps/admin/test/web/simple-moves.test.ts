import { describe, expect, it } from 'vitest';
import { SIMPLE_NOTE_LABEL, simpleFromTo, simpleMoveSentence } from '../../src/web/simple/moves';
import { movePlan, moveRow } from './fixtures';

const WATCH = 'Watch history is saved first and put back after.';

describe('simpleMoveSentence', () => {
  it('one title on the same drive names it and the section', () => {
    const p = movePlan({ rows: [moveRow({ key: 'radarr:2', title: 'Degrassi', toRoot: '/data/Media-Server/Shows/Shows' })] });
    expect(simpleMoveSentence(p)).toBe('Degrassi moves to Shows on the same drive. Its watch history is saved first and put back after.');
  });

  it('several titles to one section', () => {
    const rows = [moveRow({ key: 'radarr:1' }), moveRow({ key: 'radarr:2' })];
    expect(simpleMoveSentence(movePlan({ rows }))).toBe(`2 titles move to Anime Movies on the same drive. ${WATCH}`);
  });

  it('several titles to different sections', () => {
    const rows = [moveRow({ key: 'radarr:1' }), moveRow({ key: 'sonarr:2', kind: 'show', toRoot: '/data/Media-Server/Anime Shows' })];
    expect(simpleMoveSentence(movePlan({ rows }))).toBe(`2 titles move to their right section on the same drive. ${WATCH}`);
  });

  it('says how many are copied to another drive, with their size', () => {
    const rows = [moveRow({ key: 'radarr:1' }), moveRow({ key: 'radarr:2', crossDrive: true, sizeOnDisk: 2_500_000_000, toRoot: '/data/Media-Server/Anime Movies' })];
    expect(simpleMoveSentence(movePlan({ rows }))).toBe(`2 titles move to Anime Movies. 1 of them is copied to another drive (2.5 GB). ${WATCH}`);
  });

  it('one title copied to another drive', () => {
    const rows = [moveRow({ key: 'radarr:1', title: 'Akira', crossDrive: true, sizeOnDisk: 3_000_000_000 })];
    expect(simpleMoveSentence(movePlan({ rows }))).toBe('Akira is copied to Anime Movies on another drive (3.0 GB). Its watch history is saved first and put back after.');
  });

  it('mentions titles that cannot move', () => {
    const rows = [moveRow({ key: 'radarr:1' }), moveRow({ key: 'radarr:2', blocked: 'Pinned elsewhere' })];
    expect(simpleMoveSentence(movePlan({ rows }))).toBe(`Title radarr:1 moves to Anime Movies on the same drive. Its watch history is saved first and put back after. 1 can't move (see why below).`);
  });

  it('nothing movable', () => {
    const rows = [moveRow({ key: 'radarr:2', blocked: 'Pinned elsewhere' })];
    expect(simpleMoveSentence(movePlan({ rows }))).toBe("Nothing here can move (see why below).");
  });
});

describe('simpleFromTo', () => {
  it('names the sections, no paths', () => {
    expect(simpleFromTo(moveRow({ key: 'radarr:1', fromPath: '/data3/Media-Server/Movies/Movies/Akira (1988)' }))).toBe('Movies → Anime Movies');
  });
  it('the old shared folder', () => {
    expect(simpleFromTo(moveRow({ key: 'radarr:1', fromPath: '/data/Media-Server/Anime/Your Name. (2016)/' }))).toBe('the old Anime folder → Anime Movies');
  });
  it('an unknown folder or target falls back to plain words', () => {
    expect(simpleFromTo(moveRow({ key: 'radarr:1', fromPath: '/somewhere/else', toRoot: null }))).toBe('its current folder → —');
  });
});

it('the note label asks for the backup in plain words', () => {
  expect(SIMPLE_NOTE_LABEL).toBe('Where is your backup of these files? (a snapshot name, or "none")');
});
