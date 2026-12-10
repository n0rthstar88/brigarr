import { describe, expect, it, vi } from 'vitest';
import { createAdminApi } from '../src/server/admin-api';

const TOKEN = 't'.repeat(64);
function setup(reply: (url: string, init?: RequestInit) => Response) {
  const calls: { url: string; method: string; auth: string | null; body: unknown }[] = [];
  const fetchImpl = vi.fn(async (u: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(u), method: init?.method ?? 'GET', auth: new Headers(init?.headers).get('authorization'), body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
    return reply(String(u), init);
  }) as unknown as typeof fetch;
  return { api: createAdminApi({ url: 'http://brigarr-admin:8793', token: TOKEN, fetchImpl }), calls };
}

describe('admin internal API client', () => {
  it('sends the token to the three paths only', async () => {
    const { api, calls } = setup((u) => Response.json(u.includes('changes') ? { changes: [], cursor: 3 } : { adminId: 1, state: 'requested' }));
    await api.create({ guestRequestId: '7379aba1-3001-4093-b308-a9d2a561e3ea', requester: { jellyfinId: 'u', name: 'n' }, kind: 'movie', tmdbId: 1 });
    await api.decide(5, { approve: true, by: { jellyfinId: 'u' } });
    expect(await api.changes(2)).toEqual({ changes: [], cursor: 3 });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'POST http://brigarr-admin:8793/internal/requests', 'POST http://brigarr-admin:8793/internal/requests/5/decide', 'GET http://brigarr-admin:8793/internal/requests/changes?since=2',
    ]);
    expect(calls.every((c) => c.auth === `Bearer ${TOKEN}`)).toBe(true);
  });

  it('an error answer throws a plain message (the admin wording for 400/409)', async () => {
    const { api } = setup(() => new Response(JSON.stringify({ error: 'That request was already decided.' }), { status: 409 }));
    await expect(api.decide(5, { approve: true, by: { jellyfinId: 'u' } })).rejects.toThrow('That request was already decided.');
    const down = setup(() => { throw new Error('ECONNREFUSED'); });
    await expect(down.api.changes(0)).rejects.toThrow("Brigarr's admin isn't answering");
  });
  it('traffic posts the snapshot; a 204 is fine (phase 7c)', async () => {
    const { api, calls } = setup(() => new Response(null, { status: 204 }));
    await api.traffic({ at: 'x', minutes: [] });
    expect(calls).toEqual([{ url: 'http://brigarr-admin:8793/internal/traffic', method: 'POST', auth: `Bearer ${TOKEN}`, body: { at: 'x', minutes: [] } }]);
  });
});

describe('admin internal API client: progress', () => {
  it('asks by kind and TMDB id with the token, within a few seconds', async () => {
    const { api, calls } = setup(() => Response.json({ progress: { kind: 'movie', state: 'ready', percent: null } }));
    expect(await api.progress('movie', 555)).toEqual({ kind: 'movie', state: 'ready', percent: null });
    expect(calls).toEqual([{ url: 'http://brigarr-admin:8793/internal/progress?kind=movie&tmdbId=555', method: 'GET', auth: `Bearer ${TOKEN}`, body: undefined }]);
  });

  it('an answer that is not the progress shape is refused', async () => {
    const { api } = setup(() => Response.json({ progress: { kind: 'movie', state: 'ready', percent: null, path: '/secret' } }));
    await expect(api.progress('movie', 1)).rejects.toThrow();
  });
});
