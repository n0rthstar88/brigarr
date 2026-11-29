import type { Classification, LibraryItem, Tag } from '@brigarr/contracts';
import type { ArrTag } from '@brigarr/clients';
import { describe, expect, it } from 'vitest';
import { planTags, type TagState } from '../src/server/tags-plan';
import { ALL_WRITES_OFF, ALL_WRITES_ON } from '../src/server/writes';

import { cls, empty, item, tagState as base } from './plan-states';

describe('planTags', () => {
  it('creates missing tags then adds them with the right ids', () => {
    const { changes } = planTags(base());
    const creates = changes.filter((c) => c.action === 'create-tag');
    expect(creates.filter((c) => c.target === 'radarr').map((c) => c.detail.label)).toEqual(['g', 'kids', 'movie', 'needs-review', 'r', 'unrated']);
    expect(creates.find((c) => c.id === 'radarr:create-tag:kids')!.summary).toBe('Create the tag kids in Radarr');
    const sets = changes.filter((c) => c.action === 'set-tags');
    expect(sets.some((c) => c.detail.applyTags === 'remove')).toBe(false);
    const kidsR = sets.find((c) => c.target === 'radarr' && c.detail.label === 'kids')!;
    expect(kidsR.detail).toEqual({ label: 'kids', applyTags: 'add', ids: [1] });
    expect(kidsR.summary).toBe('Add kids to 1 movie');
    const movie = sets.find((c) => c.target === 'radarr' && c.detail.label === 'movie')!;
    expect(movie.detail.ids).toEqual([1, 2, 3]);
    expect(movie.summary).toBe('Add movie to 3 movies');
    expect(sets.find((c) => c.target === 'sonarr' && c.detail.label === 'show')!.summary).toBe('Add show to 2 shows');
    expect(changes.every((c) => c.blockedBy === null)).toBe(true);
  });

  it('only touches Brigarr tags: keep stays, stale pg13 goes', () => {
    const s = base();
    s.items = [item('radarr', 1)];
    s.classifications = new Map([['radarr:1', cls('radarr:1', ['movie', 'r'])]]);
    s.apps.radarr = {
      tags: [{ id: 1, label: 'keep' }, { id: 2, label: 'pg13' }, { id: 3, label: 'movie' }, { id: 4, label: 'r' }],
      titleTags: new Map([[1, [1, 2, 3]]]),
    };
    s.apps.sonarr = empty();
    const { changes } = planTags(s);
    const sets = changes.filter((c) => c.action === 'set-tags');
    expect(sets.map((c) => [c.detail.label, c.detail.applyTags, c.detail.ids])).toEqual([
      ['r', 'add', [1]], ['pg13', 'remove', [1]],
    ].sort((a, b) => (a[0] as string).localeCompare(b[0] as string) || (a[1] === 'add' ? -1 : 1)));
    expect(sets.find((c) => c.detail.label === 'pg13')!.summary).toBe('Remove pg13 from 1 movie');
    expect(changes.some((c) => c.action === 'create-tag')).toBe(false);
    expect(JSON.stringify(changes)).not.toContain('keep');
  });

  it('keeps keep on every title through a full push', () => {
    const s = base();
    s.apps.radarr = {
      tags: [{ id: 1, label: 'keep' }],
      titleTags: new Map([[1, [1]], [2, [1]], [3, [1]]]),
    };
    const { changes } = planTags(s);
    expect(changes.some((c) => c.action === 'set-tags' && c.detail.applyTags === 'remove')).toBe(false);
    expect(changes.some((c) => JSON.stringify(c).includes('keep'))).toBe(false);
  });

  it('plans nothing when everything is already right', () => {
    const s = base();
    s.apps.radarr = {
      tags: [{ id: 1, label: 'movie' }, { id: 2, label: 'kids' }, { id: 3, label: 'g' }, { id: 4, label: 'r' }, { id: 5, label: 'needs-review' }, { id: 6, label: 'unrated' }],
      titleTags: new Map([[1, [1, 2, 3]], [2, [1, 4]], [3, [1, 5, 6]]]),
    };
    s.apps.sonarr = {
      tags: [{ id: 1, label: 'show' }, { id: 2, label: 'tv-14' }, { id: 3, label: 'kids' }, { id: 4, label: 'tv-y' }],
      titleTags: new Map([[10, [1, 2]], [11, [1, 3, 4]]]),
    };
    const r = planTags({ ...s, jellyfin: null });
    expect(r.changes).toEqual([]);
    expect(r.notes).toEqual(['No managed Jellyfin is set up, so Jellyfin tags are skipped.']);
  });

  it('leaves unclassified titles alone and says so', () => {
    const s = base();
    s.classifications.delete('radarr:3');
    s.apps.radarr = { tags: [{ id: 1, label: 'needs-review' }], titleTags: new Map([[3, [1]]]) };
    const { changes, notes } = planTags(s);
    expect(notes).toEqual(["1 title isn't classified yet, so its tags are left alone."]);
    expect(changes.some((c) => c.action === 'set-tags' && (c.detail.ids as number[]).includes(3))).toBe(false);
    expect(changes.some((c) => c.id.includes('needs-review'))).toBe(false);
  });

  it('pluralises the unclassified note', () => {
    const s = base();
    s.classifications.clear();
    expect(planTags(s).notes).toEqual(["5 titles aren't classified yet, so their tags are left alone."]);
  });

  it('adds one Jellyfin change with counts, or a note when there is none', () => {
    const on = planTags(base({ jellyfin: { matched: 1401, unmatched: 43 } }));
    const jf = on.changes.filter((c) => c.target === 'jellyfin');
    expect(jf).toHaveLength(1);
    expect(jf[0]!.action).toBe('jellyfin-tags');
    expect(jf[0]!.summary).toBe("Update tags on Jellyfin items for 1,401 titles (only items whose tags differ are written); 43 titles aren't in Jellyfin");
    expect(on.changes[on.changes.length - 1]).toBe(jf[0]);
    const off = planTags(base({ jellyfin: null }));
    expect(off.changes.some((c) => c.target === 'jellyfin')).toBe(false);
    expect(off.notes).toContain('No managed Jellyfin is set up, so Jellyfin tags are skipped.');
  });

  it('audit F11: no Jellyfin change when no title is in Jellyfin yet (it would stay "1 change" forever)', () => {
    const empty = planTags(base({ jellyfin: { matched: 0, unmatched: 0 } }));
    expect(empty.changes.some((c) => c.target === 'jellyfin')).toBe(false);
    expect(empty.notes).toContain('No titles are in Jellyfin yet, so there are no Jellyfin tags to write.');
  });

  it('blocks everything when writes are off', () => {
    const { changes } = planTags(base({ writesOn: ALL_WRITES_OFF, jellyfin: { matched: 5, unmatched: 0 } }));
    expect(changes.length).toBeGreaterThan(0);
    expect(changes.every((c) => c.blockedBy === "Writes are off for this right now (WRITE_HOSTS or WRITES_STAGE).")).toBe(true);
  });

  it('a partial allow-list blocks only the changes for the apps it leaves out', () => {
    const { changes } = planTags(base({ writesOn: { sonarr: true, radarr: true, jellyfin: false, sabnzbd: false }, jellyfin: { matched: 5, unmatched: 0 } }));
    expect(changes.find((c) => c.target === 'jellyfin')!.blockedBy).toBe("Writes are off for this right now (WRITE_HOSTS or WRITES_STAGE).");
    const arr = changes.filter((c) => c.target !== 'jellyfin');
    expect(arr.length).toBeGreaterThan(0);
    expect(arr.every((c) => c.blockedBy === null)).toBe(true);
  });

  it('is deterministic whatever the input order', () => {
    const a = planTags(base());
    const s = base();
    s.items = [...s.items].reverse();
    expect(planTags(s)).toEqual(a);
    expect(planTags(base())).toEqual(a);
  });
});
