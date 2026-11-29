import { describe, expect, it } from 'vitest';
import { ConflictError } from '../src/server/apply-service';
import { openDb } from '../src/server/db';
import { createDiscordActions, DISCORD_WHO, type ActionHandler } from '../src/server/discord-actions';
import { fakeTransport } from '../src/server/discord-bot';
import { ALL_WRITES_OFF, ALL_WRITES_ON, type WritesOn } from '../src/server/writes';
import { writesForKind, type WriteStage } from '../src/server/stages';
import type { AboutRef } from '../src/server/discord';

const OWNER = '123456789012345678';
const URL0 = 'https://192.0.2.216:8790';
const ABOUT: AboutRef = { type: 'held', id: 7, fingerprint: 'f' };
/** The button id prefix of the Brigarr under test (`brigarr:<tag>:`), set when it is made. */
let P = '';

function world(handler: Partial<ActionHandler> = {}, at = new Date('2026-11-26T21:41:00-08:00'), writes: { on: WritesOn } = { on: ALL_WRITES_ON }) {
  const db = openDb(':memory:');
  const transport = fakeTransport();
  const runs: { about: AboutRef; who: string; input: unknown }[] = [];
  let clock = at;
  const h: ActionHandler = {
    label: 'Approve', style: 'success',
    stillValid: () => ({ ok: true }),
    run: async (about, who, input) => { runs.push({ about, who: who.name, input }); return '✅ Approved'; },
    ...handler,
  };
  const make = () => createDiscordActions({ db, transport, ownerId: OWNER, adminUrl: URL0, tz: 'America/Los_Angeles', handlers: { 'held.approve': h }, now: () => clock, writesFor: () => writes.on });
  const actions = make();
  P = `brigarr:${actions.tag}:`;
  transport.onTap((t) => actions.handle(t));
  const post = async (buttons: ('held.approve')[] = ['held.approve']) => {
    const row = actions.reserve(ABOUT, buttons);
    const id = (await transport.send({ content: 'Held: X', buttons: actions.buttonsFor(row, buttons) }))!;
    actions.attach(row, id, 'Held: X');
    return { row, id };
  };
  return { db, transport, runs, actions, post, make, setClock: (d: Date) => { clock = d; } };
}

describe('discord actions', () => {
  it('buttons carry the row id and action', async () => {
    const w = world();
    const { row } = await w.post();
    expect(w.transport.sent[0]!.buttons).toEqual([[{ id: `${P}${row}:held.approve`, label: 'Approve', style: 'success' }]]);
  });

  it("someone else's tap does nothing", async () => {
    const w = world();
    const { row } = await w.post();
    const r = await w.transport.tap({ customId: `${P}${row}:held.approve`, userId: '999' });
    expect(r.private).toEqual(['Only the owner can do that.']);
    expect(w.runs).toHaveLength(0);
    expect(w.transport.edits).toHaveLength(0);
  });

  it('owner tap runs and edits the message', async () => {
    const w = world();
    const { row, id } = await w.post();
    const r = await w.transport.tap({ customId: `${P}${row}:held.approve`, userId: OWNER });
    expect(r.first).toBe('ack');
    expect(w.runs).toEqual([{ about: ABOUT, who: 'The owner (via Discord)', input: {} }]);
    const last = w.transport.edits.at(-1)!;
    expect(last.id).toBe(id);
    expect(last.m).toEqual({ content: 'Held: X\n✅ Approved by the owner · 9:41 PM', buttons: [] });
    expect((w.db.prepare('SELECT state FROM discord_messages WHERE id = ?').get(row) as { state: string }).state).toBe('answered');
  });

  it('shows the buttons greyed out while it runs', async () => {
    let release!: () => void;
    const w = world({ run: () => new Promise((res) => { release = () => res('✅ Approved'); }) });
    const { row } = await w.post();
    const p = w.transport.tap({ customId: `${P}${row}:held.approve`, userId: OWNER });
    await new Promise((r) => setTimeout(r, 0));
    expect(w.transport.edits[0]!.m).toEqual({ content: 'Held: X\n⏳ Working on it…', buttons: [[{ id: `${P}${row}:held.approve`, label: 'Approve', style: 'success', disabled: true }]] });
    release();
    await p;
  });

  it('confirm step', async () => {
    const w = world({ confirm: { text: 'Reject this copy?', yes: 'Yes, reject' } });
    const { row } = await w.post();
    const r = await w.transport.tap({ customId: `${P}${row}:held.approve`, userId: OWNER });
    expect(r.first).toBe('confirm');
    expect(r.confirm).toEqual({ text: 'Reject this copy?', buttons: [
      { id: `${P}${row}:held.approve:yes`, label: 'Yes, reject', style: 'danger' },
      { id: `${P}${row}:cancel`, label: 'Keep it', style: 'secondary' },
    ] });
    expect(w.runs).toHaveLength(0);
    const keep = await w.transport.tap({ customId: `${P}${row}:cancel`, userId: OWNER });
    expect(keep.first).toBe('ack');
    expect(w.runs).toHaveLength(0);
    const yes = await w.transport.tap({ customId: `${P}${row}:held.approve:yes`, userId: OWNER });
    expect(yes.first).toBe('ack');
    expect(w.runs).toHaveLength(1);
  });

  it('modal', async () => {
    const w = world({ modal: { title: 'Decline request', label: 'Reason (the guest sees this)', min: 1, max: 200 } });
    const { row } = await w.post();
    const r = await w.transport.tap({ customId: `${P}${row}:held.approve`, userId: OWNER });
    expect(r.first).toBe('modal');
    expect(r.modal).toEqual({ id: `${P}${row}:held.approve:modal`, title: 'Decline request', label: 'Reason (the guest sees this)', min: 1, max: 200 });
    expect(w.runs).toHaveLength(0);
    await w.transport.tap({ customId: `${P}${row}:held.approve:modal`, userId: OWNER, kind: 'modal', fields: { reason: 'Not on any service' } });
    expect(w.runs[0]!.input).toEqual({ reason: 'Not on any service' });
  });

  it('stale tap does nothing', async () => {
    const w = world({ stillValid: () => ({ ok: false, text: 'Already approved in Brigarr by Robin at 8:02 PM.' }) });
    const { row } = await w.post();
    await w.transport.tap({ customId: `${P}${row}:held.approve`, userId: OWNER });
    expect(w.runs).toHaveLength(0);
    expect(w.transport.edits.at(-1)!.m).toEqual({ content: 'Held: X\nAlready approved in Brigarr by Robin at 8:02 PM.', buttons: [] });
  });

  it('ConflictError keeps buttons', async () => {
    const w = world({ run: async () => { throw new ConflictError('Brigarr is busy: Moving files'); } });
    const { row } = await w.post();
    await w.transport.tap({ customId: `${P}${row}:held.approve`, userId: OWNER });
    expect(w.transport.edits.at(-1)!.m).toEqual({ content: 'Held: X\n⚠️ Brigarr is busy: Moving files', buttons: [[{ id: `${P}${row}:held.approve`, label: 'Approve', style: 'success' }]] });
    expect((w.db.prepare('SELECT state FROM discord_messages WHERE id = ?').get(row) as { state: string }).state).toBe('open');
  });

  it('second tap while running is refused', async () => {
    let release!: () => void;
    const w = world({ run: () => new Promise((res) => { release = () => res('✅ Approved'); }) });
    const { row } = await w.post();
    const a = w.transport.tap({ customId: `${P}${row}:held.approve`, userId: OWNER });
    await new Promise((r) => setTimeout(r, 0));
    const b = await w.transport.tap({ customId: `${P}${row}:held.approve`, userId: OWNER });
    expect(b.private).toEqual(['Already working on it.']);
    release();
    await a;
    const c = await w.transport.tap({ customId: `${P}${row}:held.approve`, userId: OWNER });
    expect(c.private).toEqual(['Already done.']);
  });

  it('tap after restart uses the stored row', async () => {
    const w = world();
    const { row } = await w.post();
    const fresh = w.make();
    const t = fakeTransport();
    t.onTap((x) => fresh.handle(x));
    await t.tap({ customId: `${P}${row}:held.approve`, userId: OWNER });
    expect(w.runs).toHaveLength(1);
  });

  it('a row left running by a restart is open again', async () => {
    const w = world();
    const { row } = await w.post();
    w.db.prepare("UPDATE discord_messages SET state = 'running' WHERE id = ?").run(row);
    const fresh = w.make();
    const t = fakeTransport();
    t.onTap((x) => fresh.handle(x));
    await new Promise((r) => setTimeout(r, 0));
    expect(w.transport.edits.at(-1)!.m).toEqual({ content: 'Held: X\nBrigarr restarted — check the result in Brigarr, or tap again.', buttons: [[{ id: `${P}${row}:held.approve`, label: 'Approve', style: 'success' }]] });
    await t.tap({ customId: `${P}${row}:held.approve`, userId: OWNER });
    expect(w.runs).toHaveLength(1);
  });

  it('expireOld after 7 days', async () => {
    const w = world();
    const { row, id } = await w.post();
    w.setClock(new Date('2026-12-03T21:40:00-08:00'));
    await w.actions.expireOld();
    expect(w.transport.edits).toHaveLength(0);
    w.setClock(new Date('2026-12-03T21:42:00-08:00'));
    await w.actions.expireOld();
    expect(w.transport.edits).toEqual([{ id, m: { content: `Held: X\nOpen Brigarr to decide: ${URL0}`, buttons: [] } }]);
    const r = await w.transport.tap({ customId: `${P}${row}:held.approve`, userId: OWNER });
    expect(r.private).toEqual(['This alert has expired — open Brigarr.']);
  });

  it('a reserved row whose send failed is dropped', async () => {
    const w = world();
    const row = w.actions.reserve(ABOUT, ['held.approve']);
    w.actions.drop(row);
    expect(w.db.prepare('SELECT COUNT(*) AS n FROM discord_messages').get()).toEqual({ n: 0 });
  });

  it('variants: one button per arg; a done arg goes, the others stay', async () => {
    const db = openDb(':memory:');
    const transport = fakeTransport();
    const ran: string[] = [];
    const actions = createDiscordActions({ db, transport, ownerId: OWNER, adminUrl: URL0, tz: 'America/Los_Angeles', handlers: {
      'update.one': {
        label: 'Update', style: 'primary',
        variants: () => [{ arg: 'sonarr', label: 'Update Sonarr' }, { arg: 'radarr', label: 'Update Radarr' }],
        stillValid: () => ({ ok: true }),
        run: async (_a, _w, input) => { ran.push(input.arg!); return `✅ Updated ${input.arg}`; },
      },
    }, now: () => new Date('2026-11-26T21:41:00-08:00') });
    P = `brigarr:${actions.tag}:`;
    transport.onTap((t) => actions.handle(t));
    const row = actions.reserve({ type: 'update', services: ['sonarr', 'radarr'] }, ['update.one']);
    expect(actions.buttonsFor(row, ['update.one'])).toEqual([[
      { id: `${P}${row}:update.one:sonarr`, label: 'Update Sonarr', style: 'primary' },
      { id: `${P}${row}:update.one:radarr`, label: 'Update Radarr', style: 'primary' },
    ]]);
    const id = (await transport.send({ content: 'Updates', buttons: actions.buttonsFor(row, ['update.one']) }))!;
    actions.attach(row, id, 'Updates');
    await transport.tap({ customId: `${P}${row}:update.one:sonarr`, userId: OWNER });
    expect(ran).toEqual(['sonarr']);
    expect(transport.edits.at(-1)!.m).toEqual({ content: 'Updates\n✅ Updated sonarr by the owner · 9:41 PM', buttons: [[{ id: `${P}${row}:update.one:radarr`, label: 'Update Radarr', style: 'primary' }]] });
    await transport.tap({ customId: `${P}${row}:update.one:radarr`, userId: OWNER });
    expect(transport.edits.at(-1)!.m).toEqual({ content: 'Updates\n✅ Updated sonarr by the owner · 9:41 PM\n✅ Updated radarr by the owner · 9:41 PM', buttons: [] });
  });

  it('variants: a stale arg loses only its own button', async () => {
    const db = openDb(':memory:');
    const transport = fakeTransport();
    const actions = createDiscordActions({ db, transport, ownerId: OWNER, adminUrl: URL0, tz: 'America/Los_Angeles', handlers: {
      'update.one': {
        label: 'Update', style: 'primary',
        variants: () => [{ arg: 'sonarr', label: 'Update Sonarr' }, { arg: 'radarr', label: 'Update Radarr' }],
        stillValid: (_a, arg) => (arg === 'sonarr' ? { ok: false, text: 'Sonarr is already up to date.' } : { ok: true }),
        run: async () => '✅',
      },
    }, now: () => new Date('2026-11-26T21:41:00-08:00') });
    P = `brigarr:${actions.tag}:`;
    transport.onTap((t) => actions.handle(t));
    const row = actions.reserve({ type: 'update', services: ['sonarr', 'radarr'] }, ['update.one']);
    const id = (await transport.send({ content: 'Updates', buttons: actions.buttonsFor(row, ['update.one']) }))!;
    actions.attach(row, id, 'Updates');
    await transport.tap({ customId: `${P}${row}:update.one:sonarr`, userId: OWNER });
    expect(transport.edits.at(-1)!.m).toEqual({ content: 'Updates\nSonarr is already up to date.', buttons: [[{ id: `${P}${row}:update.one:radarr`, label: 'Update Radarr', style: 'primary' }]] });
  });

  it('hides a button whose write is off', async () => {
    const writes = { on: { ...ALL_WRITES_ON, sonarr: false } };
    const w = world({ needs: () => ['sonarr'] }, undefined, writes);
    const row = w.actions.reserve(ABOUT, ['held.approve']);
    expect(w.actions.buttonsFor(row, ['held.approve'])).toEqual([]);
    writes.on = ALL_WRITES_ON;
    expect(w.actions.buttonsFor(row, ['held.approve'])).toEqual([[{ id: `${P}${row}:held.approve`, label: 'Approve', style: 'success' }]]);
  });

  it('keeps buttons that need no write', async () => {
    const w = world({}, undefined, { on: ALL_WRITES_OFF });
    const row = w.actions.reserve(ABOUT, ['held.approve']);
    expect(w.actions.buttonsFor(row, ['held.approve'])).toHaveLength(1);
  });

  it('ids carry the instance tag', async () => {
    const w = world();
    const { row } = await w.post();
    expect(w.transport.sent[0]!.buttons![0]![0]!.id).toMatch(/^brigarr:[0-9a-f]{6}:\d+:held\.approve$/);
    expect(w.make().tag).toBe(w.actions.tag);
    expect(world().actions.tag).toMatch(/^[0-9a-f]{6}$/);
    expect(row).toBeGreaterThan(0);
  });

  it('old-format id is refused', async () => {
    const w = world();
    const { row } = await w.post();
    const r = await w.transport.tap({ customId: `brigarr:${row}:held.approve`, userId: OWNER });
    expect(r.private).toEqual(['This alert is from an older Brigarr — open Brigarr.']);
    expect(w.runs).toHaveLength(0);
  });

  it("other instance's tag is refused", async () => {
    const w = world();
    const { row } = await w.post();
    const other = w.actions.tag === 'aaaaaa' ? 'bbbbbb' : 'aaaaaa';
    const r = await w.transport.tap({ customId: `brigarr:${other}:${row}:held.approve`, userId: OWNER });
    expect(r.private).toEqual(['This alert is from an older Brigarr — open Brigarr.']);
    expect(w.runs).toHaveLength(0);
  });

  it('tap on a hidden button', async () => {
    const writes = { on: ALL_WRITES_ON };
    const w = world({ needs: () => ['radarr'] }, undefined, writes);
    const { row } = await w.post();
    writes.on = { ...ALL_WRITES_ON, radarr: false };
    const r = await w.transport.tap({ customId: `${P}${row}:held.approve`, userId: OWNER });
    expect(r.private).toEqual(["That can't be done yet — writes are off. Open Brigarr."]);
    expect(w.runs).toHaveLength(0);
  });

  it('DISCORD_WHO names James via Discord', () => {
    expect(DISCORD_WHO(OWNER)).toMatchObject({ sub: `discord:${OWNER}`, name: 'The owner (via Discord)' });
  });
});

describe('discord buttons follow the stage (phase 8b)', () => {
  const mk = (stage: WriteStage) => {
    const db = openDb(':memory:');
    const transport = fakeTransport();
    const base = { stillValid: () => ({ ok: true as const }), run: async () => 'ok' };
    const actions = createDiscordActions({
      db, transport, ownerId: OWNER, adminUrl: URL0, tz: 'America/Los_Angeles',
      handlers: {
        'held.approve': { label: 'Approve', style: 'success', kind: 'downloads', needs: () => ['sonarr', 'sabnzbd'], ...base },
        'problem.fine': { label: 'This is fine', style: 'secondary', ...base },
      },
      writesFor: (kind) => (kind ? writesForKind(ALL_WRITES_ON, stage, kind) : ALL_WRITES_ON),
    });
    const row = actions.reserve(ABOUT, ['held.approve', 'problem.fine']);
    return actions.buttonsFor(row, ['held.approve', 'problem.fine']).flat().map((b) => b.label);
  };
  it('a held button hides at stage moves with all writes on, and shows at all', () => {
    expect(mk('moves')).toEqual(['This is fine']);
    expect(mk('all')).toEqual(['Approve', 'This is fine']);
  });
  it('problem.fine shows at stage off', () => {
    expect(mk('off')).toEqual(['This is fine']);
  });
});
