import { describe, expect, it } from 'vitest';
import { DEFAULT_REPO, TMDB_NOTICE, licenceUrl, parseBuildInfo, repoUrl, sourceUrl } from '../src/about';

describe('build info', () => {
  it('reads the commit and date the image recorded', () => {
    expect(parseBuildInfo({ commit: 'abc1234', date: '2026-12-04T10:00:00Z' }, { version: '0.19.0', repo: null })).toEqual({
      version: '0.19.0', commit: 'abc1234', buildDate: '2026-12-04T10:00:00Z', repo: 'n0rthstar88/brigarr',
    });
    expect(DEFAULT_REPO).toBe('n0rthstar88/brigarr');
  });
  it('anything empty, missing or of the wrong type is null', () => {
    for (const raw of [{ commit: '', date: '' }, null, 'x', { commit: 5 }, undefined, []]) {
      expect(parseBuildInfo(raw, { version: 'dev', repo: null }), JSON.stringify(raw)).toEqual({ version: 'dev', commit: null, buildDate: null, repo: DEFAULT_REPO });
    }
  });
  it('keeps a configured repo', () => {
    expect(parseBuildInfo(null, { version: '1.0.0', repo: 'me/fork' }).repo).toBe('me/fork');
  });
  it('links', () => {
    expect(repoUrl('me/fork')).toBe('https://github.com/me/fork');
    expect(sourceUrl('me/fork', '0.19.0')).toBe('https://github.com/me/fork/tree/v0.19.0');
    expect(sourceUrl('me/fork', 'dev')).toBe('https://github.com/me/fork');
    expect(sourceUrl('me/fork', '0.19.0-rc1 x')).toBe('https://github.com/me/fork');
    expect(licenceUrl('me/fork')).toBe('https://github.com/me/fork/blob/main/LICENSE');
    expect(TMDB_NOTICE).toBe('This product uses the TMDB API but is not endorsed or certified by TMDB.');
  });
});
