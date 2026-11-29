import { describe, expect, it } from 'vitest';
import { setupAlerts } from '../src/server/alerts/setup';
import { openDb } from '../src/server/db';
import { fakeTransport } from '../src/server/discord-bot';
import { migrateRequests } from '../src/server/requests-db';
import { ALL_WRITES_ON } from '../src/server/writes';

const URL0 = 'https://192.0.2.216:8790';

function deps(over: Record<string, unknown> = {}) {
  const db = openDb(':memory:');
  migrateRequests(db);
  const transport = fakeTransport();
  return {
    transport,
    d: {
      db, transport, mode: 'bot' as const, ownerId: '123456789012345678', adminUrl: URL0, tz: 'America/Los_Angeles',
      held: { list: () => [], decide: async () => ({}) as never, autoDelete: () => false },
      requests: { decide: async () => ({}) as never },
      problems: { list: () => [], get: () => { throw new Error('x'); }, dismiss: () => ({}) as never },
      updates: { pendingAlerts: () => [], markAlerted: () => {}, view: () => ({ rows: [] }) as never, updateAndWait: async () => ({}) as never },
      invites: { pendingAlerts: () => [], markAlerted: () => {} },
      reviewCount: () => 0,
      readDisks: async () => [],
      probes: [],
      writesFor: () => ALL_WRITES_ON,
      ...over,
    },
  };
}

describe('alert setup', () => {
  it('status shows mode, connection and switches; a switch is saved', () => {
    const { d } = deps();
    const a = setupAlerts(d);
    expect(a.status()).toMatchObject({ mode: 'bot', connected: true, lastError: null });
    expect(a.status().switches.held).toBe(true);
    expect(a.setSwitch('held', false, { sub: 's', name: 'James' }).switches.held).toBe(false);
  });

  it('a tap on a held alert reaches the held handler (bot mode wires taps)', async () => {
    const { d, transport } = deps();
    const a = setupAlerts(d);
    const { tag } = d.db.prepare('SELECT tag FROM discord_instance').get() as { tag: string };
    const r = await transport.tap({ customId: `brigarr:${tag}:99:held.approve`, userId: '123456789012345678' });
    expect(r.private).toEqual(['This alert is no longer known — open Brigarr.']);
    await a.close();
  });

  it('every action a source can attach has a handler', () => {
    const { d } = deps();
    expect(Object.keys(setupAlerts(d).handlers).sort()).toEqual(['held.anyway', 'held.approve', 'held.reject', 'problem.fine', 'request.approve', 'request.decline', 'update.one']);
  });
});
