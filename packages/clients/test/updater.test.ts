import { describe, expect, it } from 'vitest';
import { UpdaterBusy, UpdaterClient, type UpdaterSend } from '../src/updater';

function fake(answers: Record<string, { status: number; body: unknown }>) {
  const calls: Parameters<UpdaterSend>[0][] = [];
  const send: UpdaterSend = async (o) => { calls.push(o); const a = answers[`${o.method} ${o.path}`] ?? { status: 404, body: { error: 'no' } }; return { status: a.status, body: JSON.stringify(a.body) }; };
  return { calls, client: new UpdaterClient({ url: 'https://192.0.2.55:8794/', token: 'T'.repeat(40), ca: 'PEM', send }) };
}

describe('UpdaterClient', () => {
  it('sends the token and trusts only the given cert', async () => {
    const f = fake({ 'GET /v1/status': { status: 200, body: [{ service: 'sonarr' }] } });
    expect(await f.client.status()).toEqual([{ service: 'sonarr' }]);
    expect(f.calls[0]).toMatchObject({ host: '192.0.2.55', port: 8794, ca: 'PEM', headers: { authorization: `Bearer ${'T'.repeat(40)}` } });
  });
  it('update and rollback post the service', async () => {
    const f = fake({ 'POST /v1/update': { status: 202, body: { id: 'j1' } }, 'POST /v1/rollback': { status: 202, body: { id: 'j2' } } });
    expect(await f.client.update('bazarr')).toEqual({ id: 'j1' });
    expect(await f.client.rollback('bazarr', true)).toEqual({ id: 'j2' });
    expect(f.calls.map((c) => c.body)).toEqual([{ service: 'bazarr' }, { service: 'bazarr', restoreConfig: true }]);
  });
  it('409 → Busy error with the message', async () => {
    const f = fake({ 'POST /v1/update': { status: 409, body: { error: 'Another update is still running.' } } });
    const e = await f.client.update('bazarr').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(UpdaterBusy);
    expect((e as Error).message).toBe('Another update is still running.');
  });
  it('a refusal (400) keeps its message; unreachable is a plain error', async () => {
    const f = fake({ 'POST /v1/update': { status: 400, body: { error: 'not a covered service: x' } } });
    await expect(f.client.update('x')).rejects.toThrow('not a covered service: x');
    const down = new UpdaterClient({ url: 'https://h:1', token: 'T'.repeat(40), ca: 'P', send: async () => { throw new Error('ECONNREFUSED'); } });
    await expect(down.status()).rejects.toThrow("The updater isn't answering.");
  });
});
