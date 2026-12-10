import { describe, expect, it } from 'vitest';
import { hashFor, routeFromHash } from '../../src/web/App';

describe('admin page in the address (a refresh stays on the page)', () => {
  it('every page round-trips through its hash', () => {
    for (const page of ['users', 'review', 'folders', 'quality', 'moves', 'held-copies', 'import', 'problems', 'requests', 'downloads', 'invites', 'updates'] as const) {
      const hash = hashFor({ page, tab: 'requests' });
      expect(hash).toBe(`#/${page}`);
      expect(routeFromHash(hash)).toEqual({ page, tab: 'requests' });
    }
  });

  it('the library keeps a bare address, and a bare address is no route', () => {
    expect(hashFor({ page: 'library', tab: 'requests' })).toBe('');
    expect(routeFromHash('')).toBeNull();
    expect(routeFromHash('#/library')).toEqual({ page: 'library', tab: 'requests' });
  });

  it('settings keeps its tab; an unknown tab opens Requests (old Problems/Discord links still work)', () => {
    expect(hashFor({ page: 'settings', tab: 'indexers' })).toBe('#/settings/indexers');
    expect(routeFromHash('#/settings/indexers')).toEqual({ page: 'settings', tab: 'indexers' });
    expect(routeFromHash('#/settings')).toEqual({ page: 'settings', tab: 'requests' });
    expect(routeFromHash('#/settings/nope')).toEqual({ page: 'settings', tab: 'requests' });
    expect(routeFromHash('#/settings/about')).toEqual({ page: 'settings', tab: 'about' });
  });

  it('a move batch is kept in the address', () => {
    expect(hashFor({ page: 'moves', tab: 'requests', batchId: 12 })).toBe('#/moves/12');
    expect(routeFromHash('#/moves/12')).toEqual({ page: 'moves', tab: 'requests', batchId: 12 });
    expect(routeFromHash('#/moves/abc')).toEqual({ page: 'moves', tab: 'requests' });
  });

  it("the wizard's #/setup and unknown pages are left alone", () => {
    expect(routeFromHash('#/setup/apps')).toBeNull();
    expect(routeFromHash('#/nowhere')).toBeNull();
    expect(routeFromHash('#held-copies')).toBeNull();
  });

  it('a show page keeps its Sonarr id in the address', () => {
    expect(hashFor({ page: 'show', tab: 'requests', showId: 243 })).toBe('#/show/243');
    expect(routeFromHash('#/show/243')).toEqual({ page: 'show', tab: 'requests', showId: 243 });
    expect(routeFromHash('#/show/abc')).toBeNull();
    expect(routeFromHash('#/show')).toBeNull();
  });

  it('a movie page keeps its Radarr id in the address', () => {
    expect(hashFor({ page: 'movie', tab: 'requests', movieId: 5 })).toBe('#/movie/5');
    expect(routeFromHash('#/movie/5')).toEqual({ page: 'movie', tab: 'requests', movieId: 5 });
    expect(routeFromHash('#/movie/x')).toBeNull();
  });
});

