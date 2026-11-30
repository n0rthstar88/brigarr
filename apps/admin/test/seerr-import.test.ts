import type { RequestState } from '@brigarr/contracts';
import type { SeerrRequest } from '@brigarr/clients';
import { describe, expect, it } from 'vitest';
import { existsIn, planImport } from '../src/server/seerr-import';

const JF_A = 'a'.repeat(32);
const JF_B = 'b'.repeat(32);
const sr = (id: number, o: Partial<Omit<SeerrRequest, 'media' | 'requestedBy'>> & { media?: Partial<SeerrRequest['media']>; by?: Partial<SeerrRequest['requestedBy']> } = {}): SeerrRequest => ({
  id, type: 'movie', status: 2, createdAt: `2026-10-${String(id).padStart(2, '0')}T10:00:00.000Z`, seasons: [],
  ...(({ media: _m, by: _b, ...rest }) => rest)(o),
  media: { tmdbId: 100, tvdbId: null, status: 3, externalServiceId: 7, ...o.media },
  requestedBy: { jellyfinUserId: JF_A, displayName: 'Emily', ...o.by },
});
const deps = (o: { state?: RequestState | 'throw'; title?: boolean; gone?: string[] } = {}) => ({
  personExists: async (jf: string) => !(o.gone ?? []).includes(jf),
  titleOf: async () => (o.title === false ? null : { title: 'From Seerr', year: 2001 }),
  libraryTitle: () => null,
  stateOf: async (): Promise<RequestState | null> => { if (o.state === 'throw') throw new Error('radarr: HTTP 404'); return o.state ?? 'searching'; },
});

describe('planImport', () => {
  it('groups the same title into one request with followers', async () => {
    const { rows, report } = await planImport([sr(1), sr(2, { by: { jellyfinUserId: JF_B, displayName: 'Ben' } })], deps());
    expect(rows.map((r) => [r.seerrId, r.tmdbId, r.requester.jellyfinId])).toEqual([[1, 100, JF_A], [2, 100, JF_B]]);
    expect(report).toMatchObject({ total: 2, people: 2, skipped: [] });
  });

  it('skips requesters without a Jellyfin id', async () => {
    const { rows, report } = await planImport([sr(1, { by: { jellyfinUserId: null } }), sr(2)], deps());
    expect(rows.map((r) => r.seerrId)).toEqual([2]);
    expect(report.skipped).toEqual([{ seerrId: 1, why: 'no Jellyfin account' }]);
  });

  it('maps declined, pending and completed', async () => {
    const { rows, report } = await planImport([sr(1, { status: 3 }), sr(2, { status: 1 }), sr(3, { status: 5, media: { status: 5 } })], deps({ state: 'ready' }));
    expect(rows.map((r) => r.state)).toEqual(['declined', 'requested', 'ready']);
    expect(rows[2]).toMatchObject({ appId: 7, title: 'From Seerr', year: 2001, kind: 'movie', seasons: null });
    expect(report.byState).toEqual({ declined: 1, requested: 1, ready: 1 });
  });

  it('falls back to media status when the app id is gone', async () => {
    const { rows, report } = await planImport([sr(1, { media: { status: 5 } }), sr(2, { media: { status: 4, externalServiceId: null }, type: 'tv' }), sr(3, { media: { status: 3, externalServiceId: null } })], deps({ state: 'throw' }));
    expect(rows.map((r) => [r.state, r.appId])).toEqual([['ready', 7], ['requested', null], ['requested', null]]);
    expect(report.untracked.map((u) => u.seerrId)).toEqual([2, 3]);
  });

  it('show seasons: listed seasons or all', async () => {
    const { rows } = await planImport([sr(1, { type: 'tv', seasons: [2, 1], media: { tvdbId: 55 } }), sr(2, { type: 'tv', seasons: [], media: { tmdbId: 101, tvdbId: 56 } })], deps());
    expect(rows.map((r) => [r.kind, r.tvdbId, r.seasons])).toEqual([['show', 55, [1, 2]], ['show', 56, 'all']]);
  });

  it('uses the library title first and skips titles nobody knows', async () => {
    const lib = { ...deps({ title: false }), libraryTitle: (_k: string, tmdb: number) => (tmdb === 100 ? { title: 'In Library', year: 1999 } : null) };
    const { rows, report } = await planImport([sr(1), sr(2, { media: { tmdbId: 999 } })], lib);
    expect(rows.map((r) => r.title)).toEqual(['In Library']);
    expect(report.skipped).toEqual([{ seerrId: 2, why: 'title not found' }]);
  });
});

describe('planImport review fixes', () => {
  it('Seerr completed or available is ready without asking the app (deleted media never comes back)', async () => {
    let asked = 0;
    const d = { ...deps(), stateOf: async (): Promise<RequestState | null> => { asked++; return 'searching'; } };
    const { rows } = await planImport([sr(1, { status: 5, media: { status: 3 } }), sr(2, { status: 2, media: { status: 5 } })], d);
    expect(rows.map((r) => [r.state, r.appId])).toEqual([['ready', 7], ['ready', 7]]);
    expect(asked).toBe(0);
  });

  it('an untrackable request still in progress comes in as requested, so it can be approved again', async () => {
    const { rows } = await planImport([sr(1, { status: 4, media: { status: 3 } })], deps({ state: 'throw' }));
    expect(rows[0]).toMatchObject({ state: 'requested', appId: null });
  });

  it('skips requesters no longer in Jellyfin', async () => {
    const { rows, report } = await planImport([sr(1, { by: { jellyfinUserId: JF_B } }), sr(2)], deps({ gone: [JF_B] }));
    expect(rows.map((r) => r.seerrId)).toEqual([2]);
    expect(report.skipped).toEqual([{ seerrId: 1, why: 'not in Jellyfin' }]);
  });
});

describe('existsIn (Jellyfin answers 400 for an unknown user id)', () => {
  it('missing user (400 or 404) is false, a found user true, other errors throw', async () => {
    const { ClientError } = await import('@brigarr/clients');
    const user = (status: number | null) => async () => { if (status === null) return {}; throw new ClientError('jellyfin', `HTTP ${status}`, status); };
    expect(await existsIn(user(null))('x')).toBe(true);
    expect(await existsIn(user(400))('x')).toBe(false);
    expect(await existsIn(user(404))('x')).toBe(false);
    await expect(existsIn(user(503))('x')).rejects.toThrow('HTTP 503');
  });
});
