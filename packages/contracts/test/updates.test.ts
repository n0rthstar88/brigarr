import { describe, expect, it } from 'vitest';
import { appVersionOf, compareVersions, GITHUB_REPOS, UPDATE_LABELS, versionOfTag } from '../src/updates';

describe('update helpers', () => {
  it('reads the app version from image labels', () => {
    expect(appVersionOf('Linuxserver.io version:- 4.0.16.2944-ls290 Build-date:- 2026-11-01')).toBe('4.0.16.2944');
    expect(appVersionOf('10.11.2ubu2404-ls55')).toBe('10.11.2');
    expect(appVersionOf('v1.5.3')).toBe('1.5.3');
    expect(appVersionOf(null)).toBeNull();
    expect(appVersionOf('latest')).toBeNull();
  });
  it('compares dotted versions numerically', () => {
    expect(compareVersions('4.0.17', '4.0.16.2944')).toBeGreaterThan(0);
    expect(compareVersions('1.5.3', '1.5.3.0')).toBe(0);
    expect(compareVersions('10.9.0', '10.11.2')).toBeLessThan(0);
  });
  it('reads versions from release tags', () => {
    expect(versionOfTag('v1.5.4')).toBe('1.5.4');
    expect(versionOfTag('4.0.17.2952')).toBe('4.0.17.2952');
    expect(versionOfTag('nightly')).toBeNull();
  });
  it('knows the GitHub projects and names', () => {
    expect(GITHUB_REPOS.bazarr).toBe('morpheus65535/bazarr');
    expect(GITHUB_REPOS.jellyseerr).toBe('seerr-team/seerr');
    expect(UPDATE_LABELS.jellyseerr).toBe('Seerr');
    expect(UPDATE_LABELS.sabnzbd).toBe('SABnzbd');
    expect(UPDATE_LABELS.sonarr).toBe('Sonarr');
  });
});
