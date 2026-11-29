import { describe, expect, it } from 'vitest';
import { HookRequest, LANGUAGE_CODES, OVERRIDABLE } from '../src';

const ok = { nzoId: '7379aba1-3001-4093-b308-a9d2a561e3ea', name: 'x', category: 'tv', dir: '/d', ppStatus: 0 };

describe('downloads contracts', () => {
  it('accepts a valid hook request', () => {
    expect(HookRequest.safeParse(ok).success).toBe(true);
  });
  it('rejects an overlong dir', () => {
    expect(HookRequest.safeParse({ ...ok, dir: 'a'.repeat(4097) }).success).toBe(false);
    expect(HookRequest.safeParse({ ...ok, dir: 'a'.repeat(4096) }).success).toBe(true);
  });
  it('rejects malformed nzoIds', () => {
    // SABnzbd 4.x/5.x ids are lowercase UUIDs (Task 1 fixtures); nothing else is a path segment we accept.
    for (const nzoId of [
      'abc', 'SABnzbd_nzo_abc123', '7379aba1-3001-4093-b308-a9d2a561e3e', '7379aba1-3001-4093-b308-a9d2a561e3eaa',
      '7379ABA1-3001-4093-B308-A9D2A561E3EA', '7379aba1/3001-4093-b308-a9d2a561e3ea', '../79aba1-3001-4093-b308-a9d2a561e3ea',
      '7379aba1-3001-4093-b308-a9d2a561e3ea\n', '7379aba130014093b308a9d2a561e3ea',
    ]) {
      expect(HookRequest.safeParse({ ...ok, nzoId }).success).toBe(false);
    }
  });
  it('has exactly the overridable reasons', () => {
    expect([...OVERRIDABLE].sort()).toEqual(['length', 'resolution', 'size']);
  });
  it('maps Japanese to jpn', () => {
    expect(LANGUAGE_CODES.Japanese).toContain('jpn');
  });
});

describe('release contracts', () => {
  it('a Sonarr target needs a season or an episode; a Radarr target has neither', async () => {
    const { ReleaseTarget, GrabBody, HeldDecision } = await import('../src');
    expect(ReleaseTarget.safeParse({ app: 'sonarr', titleId: 1, season: 0 }).success).toBe(true);
    expect(ReleaseTarget.safeParse({ app: 'sonarr', titleId: 1, episodeId: 5 }).success).toBe(true);
    expect(ReleaseTarget.safeParse({ app: 'sonarr', titleId: 1 }).success).toBe(false);
    expect(ReleaseTarget.safeParse({ app: 'sonarr', titleId: 1, season: 1, episodeId: 5 }).success).toBe(false);
    expect(ReleaseTarget.safeParse({ app: 'radarr', titleId: 1 }).success).toBe(true);
    expect(ReleaseTarget.safeParse({ app: 'radarr', titleId: 1, season: 1 }).success).toBe(false);
    expect(ReleaseTarget.safeParse({ app: 'radarr', titleId: 0 }).success).toBe(false);
    expect(GrabBody.safeParse({ target: { app: 'radarr', titleId: 1 }, guid: 'g', indexerId: 3 }).success).toBe(true);
    expect(GrabBody.safeParse({ target: { app: 'radarr', titleId: 1 }, guid: 'x'.repeat(4097), indexerId: 3 }).success).toBe(false);
    expect(HeldDecision.parse({}).pickMyself).toBe(false);
  });
});
