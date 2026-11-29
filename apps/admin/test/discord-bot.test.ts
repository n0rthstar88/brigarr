import { describe, expect, it } from 'vitest';
import { MessageFlags } from 'discord.js';
import { createWebhookTransport, fakeTransport, privateReply, READY_EVENT } from '../src/server/discord-bot';

describe('discord transports', () => {
  it('webhook transport prefixes TEST and never edits', async () => {
    const bodies: { content: string; allowed_mentions: unknown }[] = [];
    const fetchImpl = (async (_u: string, init: { body: string }) => { bodies.push(JSON.parse(init.body)); return new Response(null, { status: 204 }); }) as unknown as typeof fetch;
    const t = createWebhookTransport({ url: 'https://discord.com/api/webhooks/1/x', testPrefix: true, fetchImpl });
    expect(await t.send({ content: 'hello' })).not.toBeNull();
    expect(bodies[0]!.content).toBe('TEST · hello');
    expect(bodies[0]!.allowed_mentions).toEqual({ parse: [] });
    expect(await t.edit('m1', { content: 'x' })).toBe(false);
    expect(t.status()).toEqual({ connected: true, lastError: null });
  });
  it('webhook send failure returns null and records the error', async () => {
    const fetchImpl = (async () => new Response(null, { status: 429 })) as unknown as typeof fetch;
    const t = createWebhookTransport({ url: 'https://discord.com/api/webhooks/1/x', testPrefix: false, fetchImpl });
    expect(await t.send({ content: 'hello' })).toBeNull();
    expect(t.status().lastError).toBe('webhook answered 429');
  });
  it('fake transport records sends and taps', async () => {
    const t = fakeTransport();
    expect(await t.send({ content: 'a' })).toBe('m1');
    expect(await t.send({ content: 'b', buttons: [[{ id: 'brigarr:1:held.approve', label: 'Approve', style: 'success' }]] })).toBe('m2');
    expect(await t.edit('m2', { content: 'b2' })).toBe(true);
    expect(t.edits).toEqual([{ id: 'm2', m: { content: 'b2' } }]);
    const seen: string[] = [];
    t.onTap(async (tap) => { seen.push(`${tap.userId}:${tap.customId}`); await tap.ack(); });
    const r = await t.tap({ customId: 'brigarr:1:held.approve', userId: 'x' });
    expect(seen).toEqual(['x:brigarr:1:held.approve']);
    expect(r.acked).toBe(true);
  });
  it('uses the non-deprecated ready event and ephemeral flags (clean logs)', () => {
    expect(READY_EVENT).toBe('clientReady');
    expect(privateReply('hi')).toEqual({ content: 'hi', flags: MessageFlags.Ephemeral });
    expect(privateReply('hi', [])).toEqual({ content: 'hi', flags: MessageFlags.Ephemeral, components: [] });
  });
});
