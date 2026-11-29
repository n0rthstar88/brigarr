/** The one quality profile and the language formats Brigarr manages in Sonarr and Radarr. Nothing else is ever touched. */
export const BRIGARR_PROFILE_NAME = 'Brigarr 1080p';

/** Lowest first. */
export const ALLOWED_720 = ['HDTV-720p', 'WEBRip-720p', 'WEBDL-720p', 'Bluray-720p'] as const;

/** One group, so any 1080p meets the cutoff and 1080p sources don't keep upgrading each other. */
export const CUTOFF_GROUP = {
  name: 'Brigarr 1080p',
  qualities: ['HDTV-1080p', 'WEBRip-1080p', 'WEBDL-1080p', 'Bluray-1080p'],
} as const;

/** Both apps give a new quality group an id from 1000 up; Brigarr's flattened profile has just this one. */
export const CUTOFF_GROUP_ID = 1000;

export const BRIGARR_PROFILE_SETTINGS = {
  upgradeAllowed: true,
  minFormatScore: 0,
  cutoffFormatScore: 10,
  minUpgradeFormatScore: 1,
} as const;

/** Radarr only: language is handled by the formats. */
export const BRIGARR_RADARR_LANGUAGE = { id: -1, name: 'Any' } as const;

/** Case-insensitive in the apps. */
export const DUAL_AUDIO_REGEX = '\\b(dual[ ._-]?audio|multi)\\b';

export interface FormatSpec {
  kind: 'language' | 'title';
  value: number | string;
  negate: boolean;
  required: boolean;
}
export interface BrigarrFormat { name: string; score: number; specs: FormatSpec[] }

const LANG_ENGLISH = 1;
const LANG_ORIGINAL = -2;

/**
 * 1 English -> 100; 2 dual/multi -> 90 (the English track is confirmed by the after-download check);
 * 3 original language with subs -> 10 (allowed, held for approval); 4 anything else -> rejected.
 */
export const BRIGARR_FORMATS: readonly BrigarrFormat[] = [
  { name: 'Brigarr: English audio', score: 100, specs: [{ kind: 'language', value: LANG_ENGLISH, negate: false, required: false }] },
  { name: 'Brigarr: Dual audio', score: 90, specs: [{ kind: 'title', value: DUAL_AUDIO_REGEX, negate: false, required: false }] },
  { name: 'Brigarr: Original language', score: 10, specs: [{ kind: 'language', value: LANG_ORIGINAL, negate: false, required: false }] },
  {
    name: 'Brigarr: Other language', score: -10000,
    specs: [
      { kind: 'language', value: LANG_ENGLISH, negate: true, required: true },
      { kind: 'language', value: LANG_ORIGINAL, negate: true, required: true },
      { kind: 'title', value: DUAL_AUDIO_REGEX, negate: true, required: true },
    ],
  },
];
