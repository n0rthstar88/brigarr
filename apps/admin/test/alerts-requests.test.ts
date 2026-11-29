import { describe, expect, it } from 'vitest';
import { createRequestAlerts, requestHandlers } from '../src/server/alerts/requests';
import { openDb } from '../src/server/db';
import { DISCORD_WHO } from '../src/server/discord-actions';
import { migrateRequests } from '../src/server/requests-db';

const URL0 = 'https://192.0.2.216:8790';

function world() {
  const db = openDb(':memory:');
  migrateRequests(db);
  let n = 0;
  const add = (title: string, state: string) => {
    n++;
    db.prepare(`INSERT INTO requests (guest_request_id, requester_id, requester_name, kind, tmdb_id, title, year, seasons_json, state, reason, created_at, updated_at, seq)
      VALUES (?, 'u', 'Emily', 'movie', ?, ?, 2026, NULL, ?, NULL, '', '', ?)`).run(`g${n}`, n, title, state, n);
    return n;
  };
  const decided: { id: number; body: unknown; who: string }[] = [];
  let answer = 'searching';
  const requests = { decide: async (id: number, body: unknown, who: object) => { decided.push({ id, body, who: 'name' in who ? String(who.name) : '' }); return { state: answer } as never; } };
  const src = createRequestAlerts(db, URL0);
  src.pending(); // first run
  return { db, add, src, decided, h: requestHandlers({ db, requests, adminUrl: URL0 }), setAnswer: (a: string) => { answer = a; } };
}

describe('request alerts', () => {
  it("request.approve needs the movie's app; decline needs no write", () => {
    const w = world();
    const id = w.add('Hexed', 'requested');
    const about = { type: 'request' as const, id, state: 'requested' };
    expect(w.h['request.approve'].needs!(about)).toEqual(['radarr']);
    expect(w.h['request.decline'].needs?.(about) ?? []).toEqual([]);
  });

  it('new request has Approve and Decline', () => {
    const w = world();
    const id = w.add('Hexed', 'requested');
    const [a] = w.src.pending();
    expect(a!.content).toBe(`🔔 New request: **Hexed (2026)**\nMovie · asked by Emily\nApprove or decline: ${URL0}/requests`);
    expect(a!.actions).toEqual({ about: { type: 'request', id, state: 'requested' }, buttons: ['request.approve', 'request.decline'] });
  });

  it('needs a look has Decline only', () => {
    const w = world();
    w.add('The Blue Road', 'review');
    const [a] = w.src.pending();
    expect(a!.content).toContain('needs a look');
    expect(a!.content).toContain(`Approve or decline: ${URL0}/requests`);
    expect(a!.actions!.buttons).toEqual(['request.decline']);
  });

  it('declined and ready alerts have no buttons', () => {
    const w = world();
    const id = w.add('Hexed', 'requested');
    for (const a of w.src.pending()) w.src.mark(a.key);
    w.db.prepare("UPDATE requests SET state = 'declined', reason = 'No' WHERE id = ?").run(id);
    expect(w.src.pending()[0]!.actions).toBeUndefined();
  });

  it('decline needs the modal reason', async () => {
    const w = world();
    const id = w.add('Hexed', 'requested');
    expect(w.h['request.decline'].modal).toEqual({ title: 'Decline request', label: 'Reason (the guest sees this)', min: 1, max: 200 });
    expect(await w.h['request.decline'].run({ type: 'request', id, state: 'requested' }, DISCORD_WHO('1'), { reason: 'Already on Netflix' })).toBe('✖️ Declined: Already on Netflix');
    expect(w.decided).toEqual([{ id, body: { approve: false, reason: 'Already on Netflix' }, who: 'The owner (via Discord)' }]);
  });

  it('approve sends approve', async () => {
    const w = world();
    const id = w.add('Hexed', 'requested');
    expect(await w.h['request.approve'].run({ type: 'request', id, state: 'requested' }, DISCORD_WHO('1'), {})).toBe('✅ Approved');
    expect(w.decided[0]!.body).toEqual({ approve: true });
  });

  it('stale: decided in Brigarr', () => {
    const w = world();
    const id = w.add('Hexed', 'requested');
    const about = { type: 'request' as const, id, state: 'requested' };
    expect(w.h['request.approve'].stillValid(about)).toEqual({ ok: true });
    w.db.prepare("UPDATE requests SET state = 'searching', decided_by = 'Robin' WHERE id = ?").run(id);
    expect(w.h['request.approve'].stillValid(about)).toEqual({ ok: false, text: 'Already approved in Brigarr by Robin.' });
    w.db.prepare("UPDATE requests SET state = 'declined', decided_by = 'Robin' WHERE id = ?").run(id);
    expect(w.h['request.decline'].stillValid(about)).toEqual({ ok: false, text: 'Already declined in Brigarr by Robin.' });
    w.db.prepare("UPDATE requests SET state = 'review' WHERE id = ?").run(id);
    expect(w.h['request.approve'].stillValid(about)).toEqual({ ok: false, text: 'This request changed — open Brigarr.' });
  });
  it('approve that lands in review says it needs a section', async () => {
    const w = world();
    const id = w.add('Hexed', 'requested');
    w.setAnswer('review');
    expect(await w.h['request.approve'].run({ type: 'request', id, state: 'requested' }, DISCORD_WHO('1'), {})).toBe(`📋 Needs a section — open Brigarr: ${URL0}/requests`);
  });
});
