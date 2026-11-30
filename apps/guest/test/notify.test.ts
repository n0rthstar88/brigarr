import type { RequestChange, Viewer } from '@brigarr/contracts';
import { describe, expect, it } from 'vitest';
import { openGuestDb } from '../src/server/db';
import { createNotifier } from '../src/server/notify';
import { createGuestRequests } from '../src/server/requests';

const emily: Viewer = { guestId: 1, jellyfinId: 'u-emily', name: 'Emily', role: 'member', kidsProfile: false };
const ben: Viewer = { guestId: 2, jellyfinId: 'u-ben', name: 'Ben', role: 'member', kidsProfile: false };

function world() {
  const db = openGuestDb(':memory:');
  const feed: RequestChange[] = [];
  let n = 0;
  const reqs = createGuestRequests({
    db, uuid: () => `7379aba1-3001-4093-b308-${String(++n).padStart(12, '0')}`,
    admin: { create: async () => ({ adminId: 101, state: 'requested' }), decide: async () => {}, changes: async (s) => ({ changes: feed.slice(s), cursor: feed.length }) },
    catalog: { requestInfo: async () => ({ title: 'Toy Story', poster: null, available: false, rating: 'G' }), watchUrl: async () => null },
  });
  const sent: { to: string; subject: string; text: string }[] = [];
  const mailer = { fail: 0, send: async (m: { to: string; subject: string; text: string; html: string }) => { if (mailer.fail > 0) { mailer.fail--; throw new Error('mail: the server refused (535)'); } sent.push(m); } };
  const notifier = createNotifier({ db, requests: reqs, mailer, siteUrl: 'https://192.0.2.216:8792' });
  const change = (o: Partial<RequestChange>): RequestChange => ({
    adminId: 101, guestRequestId: '7379aba1-3001-4093-b308-000000000001', kind: 'movie', tmdbId: 2, title: 'Toy Story', seasons: null,
    requester: { jellyfinId: 'u-emily', name: 'Emily' }, state: 'ready', progress: null, etaSec: null, reason: null,
    followers: [{ jellyfinId: 'u-ben', name: 'Ben', guestRequestId: '7379aba1-3001-4093-b308-000000000002' }], createdAt: '2026-11-26T12:00:00.000Z', imported: false, ...o,
  });
  return { db, reqs, notifier, sent, mailer, feed, change };
}

describe('notifier', () => {
  it('ready email once per request, followers too', async () => {
    const w = world();
    w.notifier.saveSettings(emily, { address: 'emily@example.com', onReady: true, onDeclined: true });
    w.notifier.saveSettings(ben, { address: 'ben@example.com', onReady: true, onDeclined: false });
    await w.reqs.create(emily, { kind: 'movie', tmdbId: 2 });
    await w.reqs.create(ben, { kind: 'movie', tmdbId: 2 });
    w.feed.push(w.change({}));
    await w.reqs.pollChanges();
    await w.notifier.notifyChanges();
    await w.notifier.notifyChanges();
    expect(w.sent.map((m) => `${m.to} ${m.subject}`).sort()).toEqual(['ben@example.com Ready to watch: Toy Story', 'emily@example.com Ready to watch: Toy Story']);
    expect(w.sent[0]!.text).toContain('https://192.0.2.216:8792/requests');
    expect(w.sent[0]!.text).not.toMatch(/Ben|Emily/);
  });

  it('declined email carries the reason; email off sends nothing', async () => {
    const w = world();
    w.notifier.saveSettings(emily, { address: 'emily@example.com', onReady: true, onDeclined: true });
    w.notifier.saveSettings(ben, { address: 'ben@example.com', onReady: true, onDeclined: false });
    await w.reqs.create(emily, { kind: 'movie', tmdbId: 2 });
    await w.reqs.create(ben, { kind: 'movie', tmdbId: 2 });
    w.feed.push(w.change({ state: 'declined', reason: 'Not on Usenet yet' }));
    await w.reqs.pollChanges();
    await w.notifier.notifyChanges();
    expect(w.sent.map((m) => m.to)).toEqual(['emily@example.com']);
    expect(w.sent[0]).toMatchObject({ subject: 'Request declined: Toy Story' });
    expect(w.sent[0]!.text).toContain('Not on Usenet yet');
  });

  it('a failed send is tried again, three times at most', async () => {
    const w = world();
    w.notifier.saveSettings(emily, { address: 'emily@example.com', onReady: true, onDeclined: true });
    await w.reqs.create(emily, { kind: 'movie', tmdbId: 2 });
    w.feed.push(w.change({ followers: [] }));
    await w.reqs.pollChanges();
    w.mailer.fail = 1;
    await w.notifier.notifyChanges();
    expect(w.sent).toHaveLength(0);
    await w.notifier.notifyChanges();
    expect(w.sent).toHaveLength(1);
    const v = world();
    v.notifier.saveSettings(emily, { address: 'emily@example.com', onReady: true, onDeclined: true });
    await v.reqs.create(emily, { kind: 'movie', tmdbId: 2 });
    v.feed.push(v.change({ followers: [] }));
    await v.reqs.pollChanges();
    v.mailer.fail = 10;
    for (let i = 0; i < 5; i++) await v.notifier.notifyChanges();
    expect(v.mailer.fail).toBe(7);
  });

  it('two overlapping rounds send one email', async () => {
    const w = world();
    w.notifier.saveSettings(emily, { address: 'emily@example.com', onReady: true, onDeclined: true });
    await w.reqs.create(emily, { kind: 'movie', tmdbId: 2 });
    w.feed.push(w.change({ followers: [] }));
    await w.reqs.pollChanges();
    const slow = w.mailer.send;
    w.mailer.send = async (m) => { await new Promise((r) => setTimeout(r, 20)); return slow(m); };
    await Promise.all([w.notifier.notifyChanges(), w.notifier.notifyChanges()]);
    expect(w.sent).toHaveLength(1);
  });

  it('test emails are limited to 3 an hour per guest', async () => {
    const w = world();
    w.notifier.saveSettings(emily, { address: 'emily@example.com', onReady: true, onDeclined: true });
    for (let i = 0; i < 3; i++) await w.notifier.sendTest(emily);
    await expect(w.notifier.sendTest(emily)).rejects.toThrow('a few test emails');
    expect(w.sent).toHaveLength(3);
  });

  it('settings need a real address; switches stay off without one', () => {
    const w = world();
    expect(() => w.notifier.saveSettings(emily, { address: 'not an address', onReady: true, onDeclined: true })).toThrow('address');
    expect(w.notifier.settings(emily)).toEqual({ address: null, onReady: false, onDeclined: false });
    w.notifier.saveSettings(emily, { address: null, onReady: true, onDeclined: true });
    expect(w.notifier.settings(emily)).toEqual({ address: null, onReady: false, onDeclined: false });
  });
});
