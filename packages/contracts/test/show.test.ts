import { describe, expect, it } from 'vitest';
import { GrabBody, MonitorBody, ShowSearchBody } from '../src/index';

describe('show contracts', () => {
  it('MonitorBody parses each scope', () => {
    expect(MonitorBody.parse({ scope: 'series', monitored: true })).toEqual({ scope: 'series', monitored: true });
    expect(MonitorBody.parse({ scope: 'season', season: 0, monitored: false })).toEqual({ scope: 'season', season: 0, monitored: false });
    expect(MonitorBody.parse({ scope: 'episodes', episodeIds: [1, 2], monitored: true })).toEqual({ scope: 'episodes', episodeIds: [1, 2], monitored: true });
  });
  it('MonitorBody refuses empty, too many and unknown keys', () => {
    expect(MonitorBody.safeParse({ scope: 'episodes', episodeIds: [], monitored: true }).success).toBe(false);
    expect(MonitorBody.safeParse({ scope: 'episodes', episodeIds: Array.from({ length: 501 }, (_, i) => i + 1), monitored: true }).success).toBe(false);
    expect(MonitorBody.safeParse({ scope: 'series', monitored: true, extra: 1 }).success).toBe(false);
    expect(MonitorBody.safeParse({ scope: 'season', monitored: true }).success).toBe(false);
  });
  it('ShowSearchBody parses each scope and refuses bad ones', () => {
    expect(ShowSearchBody.parse({ scope: 'series' })).toEqual({ scope: 'series' });
    expect(ShowSearchBody.parse({ scope: 'season', season: 3 })).toEqual({ scope: 'season', season: 3 });
    expect(ShowSearchBody.parse({ scope: 'episodes', episodeIds: [9] })).toEqual({ scope: 'episodes', episodeIds: [9] });
    expect(ShowSearchBody.safeParse({ scope: 'episodes', episodeIds: [] }).success).toBe(false);
    expect(ShowSearchBody.safeParse({ scope: 'series', x: 1 }).success).toBe(false);
  });
  it('GrabBody anyway defaults to false', () => {
    const b = GrabBody.parse({ target: { app: 'sonarr', titleId: 1, season: 1 }, guid: 'g', indexerId: 2 });
    expect(b.anyway).toBe(false);
    expect(GrabBody.parse({ target: { app: 'sonarr', titleId: 1, season: 1 }, guid: 'g', indexerId: 2, anyway: true }).anyway).toBe(true);
  });
});
