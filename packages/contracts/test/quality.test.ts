import { describe, expect, it } from 'vitest';
import { ALLOWED_720, BRIGARR_FORMATS, BRIGARR_PROFILE_NAME, CUTOFF_GROUP, DUAL_AUDIO_REGEX } from '../src';

describe('Brigarr quality rules', () => {
  it('names the profile', () => {
    expect(BRIGARR_PROFILE_NAME).toBe('Brigarr 1080p');
    expect(CUTOFF_GROUP.name).toBe('Brigarr 1080p');
  });

  it('allows no quality twice', () => {
    for (const q of ALLOWED_720) expect(CUTOFF_GROUP.qualities).not.toContain(q);
  });

  it('allows nothing above 1080p, no remux, no cam', () => {
    for (const q of [...ALLOWED_720, ...CUTOFF_GROUP.qualities]) {
      expect(q).not.toMatch(/2160|Remux|CAM|TELESYNC/);
    }
  });

  it('matches dual audio and multi releases only', () => {
    const re = new RegExp(DUAL_AUDIO_REGEX, 'i');
    for (const t of ['Movie.2020.1080p.DUAL.AUDIO.WEB', 'Show.S01E01.MULTi.1080p', 'Dual-Audio']) expect(re.test(t)).toBe(true);
    for (const t of ['Multiverse.2021.1080p', 'Individual.2019']) expect(re.test(t)).toBe(false);
  });

  it('scores the four formats', () => {
    expect(BRIGARR_FORMATS.map((f) => [f.name, f.score])).toEqual([
      ['Brigarr: English audio', 100], ['Brigarr: Dual audio', 90], ['Brigarr: Original language', 10], ['Brigarr: Other language', -10000],
    ]);
    expect(BRIGARR_FORMATS[3]!.specs.every((s) => s.negate && s.required)).toBe(true);
  });
});
