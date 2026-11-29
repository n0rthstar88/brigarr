import { describe, expect, it } from 'vitest';
import { checkService } from '../src/names';

describe('service names', () => {
  const list = ['sonarr', 'bazarr', 'jellyseerr'];
  it('only exact listed names', () => {
    expect(checkService('sonarr', list)).toBe('sonarr');
    for (const bad of ['../x', 'sonarr; rm -rf /', 'Sonarr', 'tdarr', '', 'sonarr ', '-x']) expect(() => checkService(bad, list)).toThrow();
  });
});
