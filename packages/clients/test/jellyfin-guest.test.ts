import { describe, expect, it, vi } from 'vitest';
import { JellyfinGuest } from '../src/jellyfin-guest';

const KEY = 'jf-api-key-for-tests';
interface Call { method: string; url: string; auth: string | null; body: unknown }

function setup(handler: (c: Call) => Response | unknown) {
  const calls: Call[] = [];
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const c: Call = { method: init?.method ?? 'GET', url: String(url), auth: new Headers(init?.headers).get('Authorization'), body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined };
    calls.push(c);
    const out = handler(c);
    return out instanceof Response ? out : Response.json(out);
  }) as unknown as typeof fetch;
  return { jf: new JellyfinGuest({ baseUrl: 'http://jf.test:8096', apiKey: KEY, fetchImpl, version: '0.7.0' }), calls };
}

describe('JellyfinGuest.signIn', () => {
  it('signIn posts only to AuthenticateByName then logs the session out', async () => {
    const { jf, calls } = setup((c) => (c.url.endsWith('/Users/AuthenticateByName') ? { AccessToken: 'tok-1', User: { Id: 'u1' } } : new Response(null, { status: 204 })));
    expect(await jf.signIn('james', 'secret-pw')).toEqual({ ok: true, userId: 'u1' });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['POST http://jf.test:8096/Users/AuthenticateByName', 'POST http://jf.test:8096/Sessions/Logout']);
    expect(calls[0]!.body).toEqual({ Username: 'james', Pw: 'secret-pw' });
    expect(calls[0]!.auth).toBe('MediaBrowser Client="Brigarr", Device="Brigarr", DeviceId="brigarr-guest", Version="0.7.0"');
    expect(calls[1]!.auth).toContain('Token="tok-1"');
    expect(calls[1]!.body).toBeUndefined();
    expect(JSON.stringify(calls[0]!.auth)).not.toContain(KEY);
  });

  it('signIn bad password is bad-login, network error is unreachable', async () => {
    expect(await setup(() => new Response('', { status: 401 })).jf.signIn('a', 'b')).toEqual({ ok: false, reason: 'bad-login' });
    expect(await setup(() => new Response('', { status: 500 })).jf.signIn('a', 'b')).toEqual({ ok: false, reason: 'unreachable' });
    const boom = setup(() => { throw new Error('down'); });
    expect(await boom.jf.signIn('a', 'b')).toEqual({ ok: false, reason: 'unreachable' });
  });

  it('a failed logout still signs in', async () => {
    const { jf } = setup((c) => (c.url.endsWith('AuthenticateByName') ? { AccessToken: 't', User: { Id: 'u2' } } : new Response('', { status: 500 })));
    expect(await jf.signIn('a', 'b')).toEqual({ ok: true, userId: 'u2' });
  });

  it('signIn never sends to another host or path', async () => {
    const { calls } = setup(() => ({ AccessToken: 't', User: { Id: 'u' } }));
    const odd = new JellyfinGuest({ baseUrl: 'http://jf.test:8096/', apiKey: KEY, fetchImpl: (async (u: string, i?: RequestInit) => { calls.push({ method: i?.method ?? 'GET', url: String(u), auth: null, body: undefined }); return Response.json({ AccessToken: 't', User: { Id: 'u' } }); }) as unknown as typeof fetch });
    await odd.signIn('a', 'b');
    expect(calls.every((c) => c.url.startsWith('http://jf.test:8096/'))).toBe(true);
    expect(() => (odd as unknown as { post(p: string): unknown }).post('/Users/u/Policy')).toThrow();
  });
});

describe('JellyfinGuest reads', () => {
  it('user maps policy', async () => {
    const { jf, calls } = setup(() => ({ Id: 'k1', Name: 'Kids', Policy: { IsAdministrator: false, IsDisabled: false, EnableAllFolders: false, EnabledFolders: ['a', 'b'], MaxParentalRating: null } }));
    expect(await jf.user('k1')).toEqual({ id: 'k1', name: 'Kids', isAdmin: false, isDisabled: false, allLibraries: false, libraryIds: ['a', 'b'], maxParentalRating: null });
    expect(calls[0]).toMatchObject({ method: 'GET', url: 'http://jf.test:8096/Users/k1' });
    expect(calls[0]!.auth).toBe(`MediaBrowser Token="${KEY}"`);
  });

  it('visibleIds collects tmdb ids for movies and series', async () => {
    const { jf, calls } = setup(() => ({ Items: [
      { Id: 'm1', Type: 'Movie', ProviderIds: { Tmdb: '671' } },
      { Id: 's1', Type: 'Series', ProviderIds: { Tmdb: '82728', Tvdb: '353546' } },
      { Id: 'x', Type: 'Series', ProviderIds: { Tvdb: '1' } },
    ] }));
    const v = await jf.visibleIds('k1');
    expect([...v.movies]).toEqual([671]);
    expect([...v.shows]).toEqual([82728]);
    expect(v.items.get('movie:671')).toBe('m1');
    expect(v.items.get('show:82728')).toBe('s1');
    expect([...v.tvdbOnly]).toEqual([[1, 'x']]);
    expect(calls[0]!.url).toContain('/Users/k1/Items?Recursive=true');
    expect(calls[0]!.url).toContain('CollapseBoxSetItems=false');
  });

  it('libraryIds asks each library', async () => {
    const { jf, calls } = setup(() => ({ Items: [{ Id: 'm', Type: 'Movie', ProviderIds: { Tmdb: '5' } }] }));
    const v = await jf.libraryIds(['L1', 'L2']);
    expect([...v.movies]).toEqual([5]);
    expect(calls.map((c) => new URL(c.url).searchParams.get('ParentId'))).toEqual(['L1', 'L2']);
  });
});
