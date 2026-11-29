import { describe, expect, it } from 'vitest';
import { openDb } from '../src/server/db';
import { createRequestAlerts } from '../src/server/alerts/requests';
import { createDiscordNotifier, escapeMd, parseWebhookUrl, type Alert, type AlertSource } from '../src/server/discord';
import { fakeTransport } from '../src/server/discord-bot';
import { migrateRequests } from '../src/server/requests-db';

const HOOK = 'https://discord.com/api/webhooks/123/abc';
const URL0 = 'https://192.0.2.216:8790';

function world(extra: AlertSource[] = []) {
  const db = openDb(':memory:');
  migrateRequests(db);
  let n = 0;
  const add = (o: { title: string; state: string; kind?: string; year?: number | null; reason?: string | null; seasons?: string | null }) => {
    n++;
    db.prepare(`INSERT INTO requests (guest_request_id, requester_id, requester_name, kind, tmdb_id, title, year, seasons_json, state, reason, created_at, updated_at, seq)
      VALUES (?, 'u', 'James', ?, ?, ?, ?, ?, ?, ?, '', '', ?)`).run(`g${n}`, o.kind ?? 'movie', n, o.title, o.year === undefined ? 2026 : o.year, o.seasons ?? null, o.state, o.reason ?? null, n);
    return n;
  };
  const set = (id: number, state: string, reason: string | null = null) => db.prepare('UPDATE requests SET state = ?, reason = ? WHERE id = ?').run(state, reason, id);
  const transport = fakeTransport();
  const recorded: { about: unknown; buttons: string[] }[] = [];
  const actions = {
    reserve: (about: unknown, buttons: string[]) => { recorded.push({ about, buttons }); return recorded.length; },
    attach: () => {}, drop: () => {},
    buttonsFor: (row: number, buttons: string[]) => [buttons.map((b) => ({ id: `brigarr:${row}:${b}`, label: b, style: 'primary' as const }))],
    handle: async () => {}, expireOld: async () => {},
  };
  const notifier = createDiscordNotifier({ db, transport, adminUrl: URL0, sources: [createRequestAlerts(db, URL0), ...extra], actions: actions as never });
  const posts = transport.sent;
  return { db, add, set, posts, notifier, transport, recorded };
}

/** A simple source over a map, for grouping / switch tests. */
function mapSource(kind: Alert['kind'], items: Alert[], groupText?: (a: Alert[]) => string): AlertSource & { left: Map<string, Alert> } {
  const left = new Map(items.map((a) => [a.key, a]));
  return { kind, left, pending: () => [...left.values()], mark: (k) => { left.delete(k); }, ...(groupText ? { groupText } : {}) };
}

describe('discord alerts', () => {
  it('accepts only Discord webhook URLs', () => {
    expect(parseWebhookUrl(HOOK)).toBe(HOOK);
    expect(parseWebhookUrl('https://discordapp.com/api/webhooks/1/x')).toBeTruthy();
    expect(() => parseWebhookUrl('http://discord.com/api/webhooks/1/x')).toThrow();
    expect(() => parseWebhookUrl('https://evil.example/api/webhooks/1/x')).toThrow();
    expect(() => parseWebhookUrl('https://discord.com/other')).toThrow();
  });

  it('escapes formatting so a title cannot format, link or ping', () => {
    expect(escapeMd('*Hi* [x](y) `z` @everyone')).toBe('\\*Hi\\* \\[x\\]\\(y\\) \\`z\\` @​everyone');
  });

  it('first run posts nothing old; then new waiting, declined and ready post once each', async () => {
    const w = world();
    w.add({ title: 'Old', state: 'requested' });
    await w.notifier.notifyOnce();
    expect(w.posts).toHaveLength(0);

    const a = w.add({ title: 'Hexed', state: 'requested' });
    const b = w.add({ title: 'The Blue Road', state: 'review', kind: 'show', seasons: '"all"', year: null });
    await w.notifier.notifyOnce();
    await w.notifier.notifyOnce();
    expect(w.posts).toHaveLength(2);
    expect(w.posts[0]!.pingOwner ?? false).toBe(false);
    expect(w.posts[0]!.content).toContain('New request');
    expect(w.posts[0]!.content).toContain('Hexed (2026)');
    expect(w.posts[0]!.content).toContain('James');
    expect(w.posts[0]!.content).toContain('https://192.0.2.216:8790/requests');
    expect(w.posts[1]!.content).toContain('The Blue Road');
    expect(w.posts[1]!.content).toContain('all seasons');

    w.set(a, 'searching');
    await w.notifier.notifyOnce();
    expect(w.posts).toHaveLength(2);
    w.set(a, 'ready');
    w.set(b, 'declined', 'Not on our list');
    await w.notifier.notifyOnce();
    expect(w.posts.map((p) => p.content.split('\n')[0])).toEqual([
      expect.stringContaining('New request'), expect.stringContaining('New request'),
      expect.stringContaining('Ready'), expect.stringContaining('Declined'),
    ]);
    expect(w.posts[3]!.content).toContain('Not on our list');
  });

  it('send failure leaves the alert pending, in order', async () => {
    const w = world();
    await w.notifier.notifyOnce();
    w.add({ title: 'A', state: 'requested' });
    w.add({ title: 'B', state: 'requested' });
    w.transport.failNext = 1;
    await w.notifier.notifyOnce();
    expect(w.posts).toHaveLength(0); // A refused: the round stops
    await w.notifier.notifyOnce();
    expect(w.posts.map((p) => (p.content.includes('A (2026)') ? 'A' : 'B'))).toEqual(['A', 'B']);
    await w.notifier.notifyOnce();
    expect(w.posts).toHaveLength(2);
  });

  it('rounds never overlap', async () => {
    const w = world();
    await w.notifier.notifyOnce();
    w.add({ title: 'A', state: 'requested' });
    await Promise.all([w.notifier.notifyOnce(), w.notifier.notifyOnce()]);
    expect(w.posts).toHaveLength(1);
  });
});

describe('alert sources (phase 7b)', () => {
  const alert = (k: string, kind: Alert['kind'] = 'invites', extra: Partial<Alert> = {}): Alert => ({ key: k, kind, content: `alert ${k}`, ...extra });

  it('other sources post once and wait on failure', async () => {
    const src = mapSource('invites', [alert('account:1'), alert('account:2')]);
    const w = world([src]);
    w.transport.failNext = 1;
    await w.notifier.notifyOnce();
    expect(w.posts).toHaveLength(0);
    await w.notifier.notifyOnce();
    expect(w.posts.map((p) => p.content)).toEqual(['alert account:1', 'alert account:2']);
    await w.notifier.notifyOnce();
    expect(w.posts).toHaveLength(2);
  });

  it('switched-off kind is marked, not sent, and never replayed', async () => {
    const src = mapSource('review', [alert('r1', 'review')]);
    const w = world([src]);
    expect(w.notifier.switches().review).toBe(true);
    w.notifier.setSwitch('review', false, { sub: 's', name: 'James' });
    await w.notifier.notifyOnce();
    expect(w.posts).toHaveLength(0);
    expect(src.left.size).toBe(0);
    w.notifier.setSwitch('review', true, { sub: 's', name: 'James' });
    await w.notifier.notifyOnce();
    expect(w.posts).toHaveLength(0);
    const log = w.db.prepare("SELECT action, after_json FROM change_log WHERE action = 'alerts.switch'").all() as { after_json: string }[];
    expect(log).toHaveLength(2);
  });

  it('more than 5 alerts of one group in a round become one message', async () => {
    const items = Array.from({ length: 40 }, (_, i) => alert(`held:${i}`, 'held', { group: 'held', actions: { about: { type: 'held', id: i, fingerprint: 'f' }, buttons: ['held.approve'] } }));
    const src = mapSource('held', items, (a) => `${a.length} copies held — ${URL0}/held`);
    const w = world([src]);
    await w.notifier.notifyOnce();
    expect(w.posts).toHaveLength(1);
    expect(w.posts[0]!.content).toBe(`40 copies held — ${URL0}/held`);
    expect(w.posts[0]!.buttons ?? []).toEqual([]);
    expect(src.left.size).toBe(0);
    expect(w.recorded).toHaveLength(0);
  });

  it('5 or fewer of a group post one by one', async () => {
    const items = Array.from({ length: 5 }, (_, i) => alert(`held:${i}`, 'held', { group: 'held' }));
    const w = world([mapSource('held', items, (a) => `${a.length} held`)]);
    await w.notifier.notifyOnce();
    expect(w.posts).toHaveLength(5);
  });

  it('alert with actions is stored with the sent message id and gets buttons', async () => {
    const about = { type: 'held' as const, id: 7, fingerprint: 'f' };
    const w = world([mapSource('held', [alert('held:7', 'held', { actions: { about, buttons: ['held.approve', 'held.reject'] } })])]);
    await w.notifier.notifyOnce();
    expect(w.recorded).toEqual([{ about, buttons: ['held.approve', 'held.reject'] }]);
    expect(w.posts[0]!.buttons).toEqual([[{ id: 'brigarr:1:held.approve', label: 'held.approve', style: 'primary' }, { id: 'brigarr:1:held.reject', label: 'held.reject', style: 'primary' }]]);
  });

  it('pingOwner is passed on', async () => {
    const w = world([mapSource('apps-down', [alert('down:sonarr', 'apps-down', { pingOwner: true })])]);
    await w.notifier.notifyOnce();
    expect(w.posts[0]!.pingOwner).toBe(true);
  });
});
