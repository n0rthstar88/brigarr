import { describe, expect, it } from 'vitest';
import { JellyfinSetup } from '../src/jellyfin-setup';
import openapi from './fixtures/jellyfin-openapi-paths.json';

type Call = { method: string; path: string; query: URLSearchParams; body: unknown; auth: string | null };

function setup(handler: (c: Call) => [number, unknown]) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const c: Call = { method: init?.method ?? 'GET', path: u.pathname, query: u.searchParams, body: init?.body ? JSON.parse(String(init.body)) : undefined, auth: new Headers(init?.headers).get('authorization') };
    calls.push(c);
    const [status, body] = handler(c);
    return new Response(status === 204 ? null : JSON.stringify(body), { status });
  }) as typeof fetch;
  return { jf: new JellyfinSetup({ baseUrl: 'http://jellyfin.test:8096', allowedHosts: new Set(['jellyfin.test:8096']), fetchImpl }), calls };
}

describe('JellyfinSetup (first run of a bundled Jellyfin)', () => {
  it('startupDone: false while the first-run wizard answers, true once it needs sign-in', async () => {
    expect(await setup(() => [200, { UICulture: 'en-US' }]).jf.startupDone()).toBe(false);
    expect(await setup(() => [401, {}]).jf.startupDone()).toBe(true);
  });

  it('runStartup walks Configuration → User → RemoteAccess → Complete with the documented bodies', async () => {
    const { jf, calls } = setup((c) => [c.method === 'GET' ? 200 : 204, { Name: 'abc' }]);
    await jf.runStartup({ username: 'owner', password: 'correct horse battery' });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /Startup/Configuration', 'GET /Startup/User', 'POST /Startup/User', 'POST /Startup/RemoteAccess', 'POST /Startup/Complete',
    ]);
    expect(calls[0]!.body).toEqual({ UICulture: 'en-US', MetadataCountryCode: 'US', PreferredMetadataLanguage: 'en' });
    expect(calls[2]!.body).toEqual({ Name: 'owner', Password: 'correct horse battery' });
    expect(calls[3]!.body).toEqual({ EnableRemoteAccess: true });
  });

  it('signIn returns the access token; the password is never in an error', async () => {
    const ok = setup(() => [200, { AccessToken: 'tok-123', User: { Id: 'u' } }]);
    expect(await ok.jf.signIn('owner', 'correct horse battery')).toBe('tok-123');
    expect(ok.calls[0]).toMatchObject({ method: 'POST', path: '/Users/AuthenticateByName', body: { Username: 'owner', Pw: 'correct horse battery' } });
    const bad = setup(() => [401, { message: 'wrong correct horse battery' }]);
    await bad.jf.signIn('owner', 'correct horse battery').catch((e: Error) => expect(e.message).not.toContain('correct horse battery'));
  });

  it('createApiKey makes a Brigarr key with the admin token and returns the newest one', async () => {
    const { jf, calls } = setup((c) => (c.method === 'POST' ? [204, null] : [200, { Items: [
      { AccessToken: 'old-key', AppName: 'Brigarr', DateCreated: '2026-01-01T00:00:00Z' },
      { AccessToken: 'new-key', AppName: 'Brigarr', DateCreated: '2026-11-28T12:00:00Z' },
      { AccessToken: 'other', AppName: 'Other', DateCreated: '2026-12-01T00:00:00Z' },
    ] }]));
    expect(await jf.createApiKey('tok-123')).toBe('new-key');
    expect(calls[0]).toMatchObject({ method: 'POST', path: '/Auth/Keys' });
    expect(calls[0]!.query.get('app')).toBe('Brigarr');
    expect(calls[0]!.auth).toContain('Token="tok-123"');
  });

  it('every call is a path Jellyfin 12.4.0 documents', () => {
    const spec = openapi as Record<string, Record<string, unknown>>;
    for (const [m, p] of [['post', '/Startup/Configuration'], ['get', '/Startup/User'], ['post', '/Startup/User'], ['post', '/Startup/RemoteAccess'], ['post', '/Startup/Complete'], ['post', '/Users/AuthenticateByName'], ['post', '/Auth/Keys'], ['get', '/Auth/Keys']]) {
      expect(spec[p!]?.[m!], `${m} ${p}`).toBeTruthy();
    }
  });
});

describe('JellyfinSetup.pathExists (drives step)', () => {
  it('asks ValidatePath with the key; 404 means not seen', async () => {
    const yes = setup(() => [204, null]);
    expect(await yes.jf.pathExists('key-1', '/data/Media-Server')).toBe(true);
    expect(yes.calls[0]).toMatchObject({ method: 'POST', path: '/Environment/ValidatePath', body: { Path: '/data/Media-Server', ValidateWritable: false, IsFile: false } });
    expect(yes.calls[0]!.auth).toContain('Token="key-1"');
    expect(await setup(() => [404, {}]).jf.pathExists('key-1', '/nope')).toBe(false);
  });
});
