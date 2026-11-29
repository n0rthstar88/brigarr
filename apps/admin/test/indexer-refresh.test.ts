import type { Indexer, IndexerHealth } from '@brigarr/contracts';
import { describe, expect, it } from 'vitest';
import { createLock } from '../src/server/apply-service';
import { indexersSource } from '../src/server/alerts/problems';
import { openDb } from '../src/server/db';
import { createProblemsService } from '../src/server/problems-service';

/** Final review I3: indexer health is checked every 15 min on its own (not only nightly), and a repeat failure posts again. */
const ix: Indexer = { id: 3, name: 'NzbPlanet', definition: 'Newznab', protocol: 'usenet', enabled: true, fields: [] };
const paused: IndexerHealth = { indexerId: 3, disabledTill: '2026-11-28T20:00:00Z', mostRecentFailure: '2026-11-28T18:20:00Z' };

function world() {
  const db = openDb(':memory:');
  const clock = { t: Date.parse('2026-11-28T18:30:00Z') };
  const svc = createProblemsService({ db, lock: createLock(), snapshot: async () => { throw new Error('the full snapshot is not used here'); }, now: () => new Date(clock.t) });
  const health: { now: IndexerHealth[] } = { now: [paused] };
  const read = async () => ({ list: [ix], health: health.now });
  return { db, svc, clock, health, read };
}

describe('indexer health between nightly runs', () => {
  it('a light refresh opens, clears and reopens only indexer problems', async () => {
    const w = world();
    // An open problem of another kind must be left alone by the light refresh.
    const meta = { kind: 'metadata', subject: 'folder:/x', title: 'x', summary: 's', why: 'w', evidence: {}, fixes: [], deletable: [], manualSteps: [] };
    w.db.prepare("INSERT INTO problems (kind, subject, state, fingerprint, finding_json, first_seen, last_seen) VALUES ('metadata', 'folder:/x', 'open', 'fp', ?, 'a', 'a')").run(JSON.stringify(meta));
    await w.svc.refreshIndexers(w.read);
    expect(w.svc.list('open').map((p) => `${p.kind} ${p.subject}`)).toEqual(['metadata folder:/x', 'indexer-failing indexer:3']);
    w.health.now = [];
    w.clock.t += 15 * 60_000;
    await w.svc.refreshIndexers(w.read);
    expect(w.svc.list('open').map((p) => p.kind)).toEqual(['metadata']);
    w.health.now = [paused];
    w.clock.t += 15 * 60_000;
    await w.svc.refreshIndexers(w.read);
    const again = w.svc.list('open').find((p) => p.kind === 'indexer-failing')!;
    expect(again.firstSeen).toBe('2026-11-28T19:00:00.000Z');
  });

  it('Prowlarr not answering changes nothing', async () => {
    const w = world();
    await w.svc.refreshIndexers(w.read);
    await w.svc.refreshIndexers(async () => { throw new Error('down'); });
    expect(w.svc.list('open').map((p) => p.kind)).toEqual(['indexer-failing']);
  });

  it('a repeat failure of the same indexer posts to Discord again', async () => {
    const w = world();
    const src = indexersSource({ db: w.db, problems: w.svc, adminUrl: 'https://a' });
    src.pending(); // first run: old news
    await w.svc.refreshIndexers(w.read);
    const first = src.pending();
    expect(first).toHaveLength(1);
    for (const a of first) src.mark(a.key);
    w.health.now = [];
    w.clock.t += 15 * 60_000;
    await w.svc.refreshIndexers(w.read);
    w.health.now = [paused];
    w.clock.t += 15 * 60_000;
    await w.svc.refreshIndexers(w.read);
    expect(src.pending()).toHaveLength(1);
  });
});
