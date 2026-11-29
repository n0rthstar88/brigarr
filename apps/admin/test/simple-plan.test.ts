// Simple wording for change plans, checked against plans made by the real planners over the client fixtures.
import { WRITES_OFF, type Change, type ChangePlan } from '@brigarr/contracts';
import { describe, expect, it } from 'vitest';
import { planFolders } from '../src/server/folders-plan';
import { planQuality } from '../src/server/quality-plan';
import { planTags } from '../src/server/tags-plan';
import { ALL_WRITES_OFF } from '../src/server/writes';
import { simpleCurrentLine, simplePlanLines } from '../src/web/simple/plan';
import { folderState, stock, tagState } from './plan-states';

const asPlan = (kind: ChangePlan['kind'], changes: Change[]): ChangePlan => ({ kind, changes, manualSteps: [], notes: [], fingerprint: 'f'.repeat(64) });
const texts = (p: ChangePlan) => simplePlanLines(p).map((l) => `${l.tone}: ${l.text}`);
function readyFolders() {
  const s = folderState({}, { folders: true });
  s.apps.sonarr.titlesByRoot.clear();
  s.apps.radarr.titlesByRoot.clear();
  return asPlan('folders', planFolders(s).plan.changes);
}
const quality = (assign: boolean) => asPlan('quality', [
  ...planQuality('sonarr', stock('sonarr'), { assignProfile: false }).changes,
  ...planQuality('radarr', stock('radarr'), { assignProfile: false }).changes,
  ...(assign ? [
    ...planQuality('sonarr', { ...stock('sonarr'), titleProfiles: new Map([[4, 139], [6, 20], [1, 1]]), titleIds: new Map(Array.from({ length: 160 }, (_, i) => [i + 1, 4])) }, { assignProfile: true }).changes,
    ...planQuality('radarr', { ...stock('radarr'), titleProfiles: new Map([[4, 1234], [1, 50]]), titleIds: new Map(Array.from({ length: 1284 }, (_, i) => [i + 1, 4])) }, { assignProfile: true }).changes,
  ].filter((c) => c.action === 'assign-profile') : []),
]);
const everyIdOnce = (p: ChangePlan) => {
  const ids = simplePlanLines(p).flatMap((l) => l.changeIds);
  expect(ids.slice().sort()).toEqual(p.changes.map((c) => c.id).sort());
};

describe('simplePlanLines: folders', () => {
  it('Anime on 3 drives, Jellyfin paths and libraries, the old shared folder', () => {
    expect(texts(readyFolders())).toEqual([
      'ok: Anime Movies gets its own folders on 3 drives',
      'ok: Anime Shows gets its own folders on 3 drives',
      'ok: Jellyfin shows Kids Movies from 2 more drives',
      'ok: Jellyfin shows Kids Shows from 2 more drives',
      'ok: Jellyfin shows Movies from 2 more drives',
      'ok: Jellyfin shows Shows from 2 more drives',
      'ok: 2 new Jellyfin libraries: Anime Movies, Anime Shows',
      "ok: The old shared Anime folder on data, data2 and data3 is no longer used (it's empty) and will be removed",
      'ok: Then Jellyfin looks through its libraries once, so everything shows up (a few minutes on a big library)',
    ]);
  });

  it('the old shared folder line names only the drives where it is empty', () => {
    const rm = (app: 'sonarr' | 'radarr', drive: string): Change => ({
      id: `${app}:remove-root:/${drive}/Media-Server/Anime`, target: app, action: 'remove-root',
      summary: 'x', detail: { id: 1, path: `/${drive}/Media-Server/Anime` }, blockedBy: null,
    });
    expect(texts(asPlan('folders', [rm('sonarr', 'data2'), rm('radarr', 'data2'), rm('radarr', 'data3')]))).toEqual([
      "ok: The old shared Anime folder on data2 and data3 is no longer used (it's empty) and will be removed",
    ]);
    expect(texts(asPlan('folders', [rm('sonarr', 'data3')]))).toEqual([
      "ok: The old shared Anime folder on data3 is no longer used (it's empty) and will be removed",
    ]);
  });

  it('blocked changes are grouped by their reason', () => {
    const lines = simplePlanLines(asPlan('folders', planFolders(folderState()).plan.changes)).filter((l) => l.tone === 'blocked');
    expect(lines.map((l) => l.text)).toEqual([
      "6 things can't be done yet: The folder doesn't exist yet. Create it first (see the steps below).",
      expect.stringMatching(/^2 things can't be done yet: /),
    ]);
  });

  it('writes off: one plain line, never the WRITE_HOSTS text', () => {
    const p = asPlan('folders', planFolders(folderState({ writesOn: ALL_WRITES_OFF }, { folders: true })).plan.changes);
    expect(p.changes.every((c) => c.blockedBy === WRITES_OFF)).toBe(true);
    expect(texts(p)).toEqual([`blocked: ${p.changes.length} things can't be done yet: Brigarr isn't allowed to change your apps yet (writes are turned off)`]);
    expect(texts(p).join(' ')).not.toContain('WRITE_HOSTS');
  });

  it('every change id is in exactly one line', () => {
    everyIdOnce(readyFolders());
    everyIdOnce(asPlan('folders', planFolders(folderState()).plan.changes));
  });
});

describe('simplePlanLines: quality', () => {
  it('first run: one set-up line for formats and profiles', () => {
    expect(texts(quality(false))).toEqual(['ok: Set up the Brigarr 1080p quality (max 1080p, English audio first)']);
  });

  it('with every title: shows and movies on one line', () => {
    expect(texts(quality(true))).toEqual([
      'ok: Set up the Brigarr 1080p quality (max 1080p, English audio first)',
      'ok: Use it for 160 shows and 1,284 movies',
    ]);
    everyIdOnce(quality(true));
  });

  it('a single title is singular, a zero part is left out', () => {
    const one = quality(true).changes.filter((c) => c.action === 'assign-profile' && c.target === 'radarr')
      .map((c) => ({ ...c, detail: { ...c.detail, titles: 1 } }));
    expect(texts(asPlan('quality', one))).toEqual(['ok: Use it for 1 movie']);
  });
});

describe('simplePlanLines: tags', () => {
  it('one label line counted from the Jellyfin change', () => {
    const p = asPlan('tags', planTags(tagState()).changes);
    expect(texts(p)).toEqual(['ok: Label every title (5 titles) so your apps agree']);
    everyIdOnce(p);
  });

  it('without Jellyfin the count is every title that gets a label (3 movies + 2 shows)', () => {
    const p = asPlan('tags', planTags({ ...tagState(), jellyfin: null }).changes);
    expect(texts(p)).toEqual(['ok: Label every title (5 titles) so your apps agree']);
  });

  it('with Jellyfin blocked, the count still comes from the titles Sonarr and Radarr label', () => {
    const changes = planTags(tagState()).changes.map((c) => (c.action === 'jellyfin-tags' ? { ...c, blockedBy: 'Jellyfin writes are off.' } : c));
    const lines = texts(asPlan('tags', changes));
    expect(lines[0]).toBe('ok: Label every title (5 titles) so your apps agree');
  });

  it('says when old labels are taken off', () => {
    const removal: Change = { id: 'radarr:set-tags:remove:old', target: 'radarr', action: 'set-tags', summary: 'Remove old from 1 movie', detail: { label: 'old', applyTags: 'remove', ids: [9] }, blockedBy: null };
    const p = asPlan('tags', [...planTags({ ...tagState(), jellyfin: null }).changes, removal]);
    expect(texts(p)).toEqual(['ok: Label every title (6 titles) so your apps agree, and take off old labels']);
  });
});

describe('simplePlanLines: shapes it does not know', () => {
  it('an unknown action falls back to its summary', () => {
    const odd: Change = { id: 'x:new', target: 'sonarr', action: 'something-new' as never, summary: 'Do a new thing', detail: {}, blockedBy: null };
    expect(texts(asPlan('folders', [odd]))).toEqual(['ok: Do a new thing']);
  });

  it('a missing detail field falls back to its summary', () => {
    const odd: Change = { id: 'radarr:add-root:?', target: 'radarr', action: 'add-root', summary: 'Add a root', detail: {}, blockedBy: null };
    expect(texts(asPlan('folders', [odd]))).toEqual(['ok: Add a root']);
  });

  it('a path that is no section falls back to its summary', () => {
    const odd: Change = { id: 'radarr:add-root:/x', target: 'radarr', action: 'add-root', summary: 'Add /x', detail: { path: '/x' }, blockedBy: null };
    expect(texts(asPlan('folders', [odd]))).toEqual(['ok: Add /x']);
  });

  it('the old Anime library line says it is removed too', () => {
    const c: Change = { id: 'jellyfin:remove-library:Anime', target: 'jellyfin', action: 'remove-library', summary: 'Remove the old Anime library', detail: { name: 'Anime', itemId: 'x' }, blockedBy: null };
    expect(texts(asPlan('folders', [c]))).toEqual(["ok: The old Anime library in Jellyfin is no longer used (it's empty) and will be removed"]);
  });

  it('an empty plan has no lines', () => {
    expect(simplePlanLines(asPlan('tags', []))).toEqual([]);
  });
});

describe('simpleCurrentLine', () => {
  it('is the first runnable line with an unfinished change, null when all are done', () => {
    const p = readyFolders();
    expect(simpleCurrentLine(p, [])).toBe('Anime Movies gets its own folders on 3 drives');
    const animeMovies = simplePlanLines(p)[0]!.changeIds;
    expect(simpleCurrentLine(p, animeMovies)).toBe('Anime Shows gets its own folders on 3 drives');
    expect(simpleCurrentLine(p, p.changes.map((c) => c.id))).toBeNull();
  });
});
