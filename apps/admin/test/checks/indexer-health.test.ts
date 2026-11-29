import type { Indexer } from '@brigarr/contracts';
import { ProwlarrClient } from '@brigarr/clients';
import { describe, expect, it } from 'vitest';
import { runChecks } from '../../src/server/checks';
import { takeSnapshot, type Snapshot, type SnapshotDeps } from '../../src/server/snapshot';

const ix = (id: number, name: string, enabled = true): Indexer => ({ id, name, definition: 'Newznab', protocol: 'usenet', enabled, fields: [] });

function snap(o: Partial<Snapshot>): Snapshot {
  return {
    takenAt: '2026-11-28T04:00:00.000Z', items: [], disk: [], jellyfin: [], classifications: new Map(),
    quality: { sonarr: { differences: [] }, radarr: { differences: [] } }, roots: [], unreadable: [], failed: [], indexers: null, ...o,
  };
}

const deps = (prowlarr: SnapshotDeps['prowlarr']): SnapshotDeps => ({
  items: async () => ({ items: [], failed: [] }),
  classifications: () => new Map(),
  quality: async () => ({ sonarr: { differences: [] }, radarr: { differences: [] } }),
  jellyfin: null,
  scan: async () => ({ folders: [], errors: [] }),
  roots: () => [],
  prowlarr,
});

describe('indexer-failing check', () => {
  it('a disabled indexer becomes a problem', () => {
    const s = snap({ indexers: {
      list: [ix(1, 'NZBgeek'), ix(3, 'NzbPlanet')],
      health: [{ indexerId: 3, disabledTill: '2026-11-28T20:00:00Z', mostRecentFailure: '2026-11-28T18:20:00Z' }],
    } });
    const found = runChecks(s, 'indexer-failing').findings;
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      kind: 'indexer-failing', subject: 'indexer:3', title: 'NzbPlanet', summary: 'Prowlarr has stopped using this indexer',
      link: { href: '#/settings/indexers' }, fixes: [], deletable: [],
    });
  });

  it('a healthy indexer clears it (the check ran and found nothing)', () => {
    const r = runChecks(snap({ indexers: { list: [ix(3, 'NzbPlanet')], health: [] } }), 'indexer-failing');
    expect(r.findings).toEqual([]);
    expect(r.ran).toContain('indexer-failing');
  });

  it('an indexer James turned off himself is not a problem', () => {
    const r = runChecks(snap({ indexers: { list: [ix(3, 'NzbPlanet', false)], health: [{ indexerId: 3, disabledTill: '2026-11-28T20:00:00Z', mostRecentFailure: null }] } }), 'indexer-failing');
    expect(r.findings).toEqual([]);
  });

  it('no Prowlarr configured: check skipped with a reason', async () => {
    const s = await takeSnapshot(deps(null));
    expect(s.indexers).toBeNull();
    const r = runChecks(s, 'indexer-failing');
    expect(r.ran).not.toContain('indexer-failing');
    expect(r.skipped).toEqual([{ check: 'indexer-failing', why: 'No Prowlarr is set up' }]);
  });

  it('Prowlarr not answering: check skipped, never run on nothing', async () => {
    const s = await takeSnapshot(deps({ indexers: async () => { throw new Error('down'); }, health: async () => [] }));
    expect(runChecks(s, 'indexer-failing').skipped).toEqual([{ check: 'indexer-failing', why: "Prowlarr couldn't be read" }]);
  });

  it('the check never calls a test endpoint (only GETs)', async () => {
    const calls: { method: string; path: string }[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      calls.push({ method: init?.method ?? 'GET', path: u.pathname });
      if (u.pathname === '/api/v1/indexer') return new Response(JSON.stringify([{ id: 3, name: 'NzbPlanet', definitionName: 'Newznab', protocol: 'usenet', enable: true, fields: [] }]));
      if (u.pathname === '/api/v1/indexerstatus') return new Response(JSON.stringify([{ indexerId: 3, disabledTill: '2026-11-28T20:00:00Z' }]));
      return new Response('{}', { status: 404 });
    }) as typeof fetch;
    const client = new ProwlarrClient({ baseUrl: 'http://192.0.2.55:9696', apiKey: 'k', allowedHosts: new Set(), fetchImpl });
    const s = await takeSnapshot(deps(client));
    expect(runChecks(s, 'indexer-failing').findings.map((f) => f.subject)).toEqual(['indexer:3']);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => c.method === 'GET')).toBe(true);
    expect(calls.some((c) => c.path.includes('/test'))).toBe(false);
  });
});
