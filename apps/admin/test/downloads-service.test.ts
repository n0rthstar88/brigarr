import { describe, expect, it } from 'vitest';
import { createDownloadsService } from '../src/server/downloads-service';

describe('downloads view', () => {
  it('maps the three sources and says which one failed', async () => {
    const d = createDownloadsService({
      sab: { queue: async () => [{ nzoId: 'n', name: 'Lo', category: 'movies', percent: 40, etaSec: 60, sizeMb: 100, status: 'Downloading' }] },
      arr: { sonarr: { queue: async () => { throw new Error('down'); } }, radarr: { queue: async () => [] } },
      heldWaiting: () => 2, stuck: async () => 1,
    });
    const v = await d.view();
    expect(v.sab).toHaveLength(1);
    expect(v.sonarr).toBeNull();
    expect(v.radarr).toEqual([]);
    expect(v).toMatchObject({ held: 2, stuck: 1, errors: ["Sonarr didn't answer."] });
  });
  it('no SABnzbd configured is not an error', async () => {
    const d = createDownloadsService({ sab: null, arr: { sonarr: { queue: async () => [] }, radarr: { queue: async () => [] } }, heldWaiting: () => 0, stuck: async () => 0 });
    expect((await d.view()).errors).toEqual([]);
  });
});
