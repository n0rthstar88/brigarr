import { describe, expect, it, vi } from 'vitest';
import { ClientError, hostAllowed, readOnlyFetch, redact, writeFetch } from '../src/http';

const SECRET = 'abc123secret';
const base = {
  app: 'sonarr' as const,
  baseUrl: 'http://sonarr.test:8989',
  path: '/api/v3/series',
  headers: { 'X-Api-Key': SECRET },
  secrets: [SECRET],
};

function noSecret(err: unknown) {
  const e = err as Error;
  expect(String(e)).not.toContain(SECRET);
  expect(e.message).not.toContain(SECRET);
  expect(e.stack ?? '').not.toContain(SECRET);
}

describe('readOnlyFetch', () => {
  it.each(['POST', 'PUT', 'DELETE', 'PATCH'])('blocks %s before any network call', async (method) => {
    const fetchImpl = vi.fn();
    await expect(readOnlyFetch({ ...base, method, fetchImpl })).rejects.toThrow(/blocked \(read-only\)/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('turns a 401 into a ClientError without the key', async () => {
    const fetchImpl = vi.fn(async () => new Response('Unauthorized', { status: 401 }));
    const err = await readOnlyFetch({ ...base, fetchImpl }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ClientError);
    expect((err as ClientError).message).toBe('sonarr: HTTP 401');
    expect((err as ClientError).status).toBe(401);
    expect((err as ClientError).app).toBe('sonarr');
    noSecret(err);
  });

  it('turns a network error into "unreachable" without the key', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError(`fetch failed http://x/api?apikey=${SECRET}`);
    });
    const err = await readOnlyFetch({ ...base, fetchImpl }).catch((e: unknown) => e);
    expect((err as ClientError).message).toBe('sonarr: unreachable');
    expect((err as ClientError).status).toBeNull();
    noSecret(err);
  });

  it('returns parsed JSON on success and keeps the key out of the URL', async () => {
    const fetchImpl = vi.fn(async () => Response.json([{ id: 1 }]));
    await expect(readOnlyFetch({ ...base, fetchImpl })).resolves.toEqual([{ id: 1 }]);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://sonarr.test:8989/api/v3/series');
    expect(url).not.toContain(SECRET);
    expect(init.method).toBe('GET');
  });
});

describe('redirects', () => {
  it('never follows a redirect with the key attached', async () => {
    const fetchImpl = vi.fn(async (_u: string, init?: RequestInit) => {
      expect(init?.redirect).toBe('error');
      return Response.json([]);
    });
    await readOnlyFetch({ ...base, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe('redact', () => {
  it('removes MediaBrowser tokens', () => {
    expect(redact('Authorization: MediaBrowser Token="tok9abc"', [])).not.toContain('tok9abc');
  });

  it('removes secrets and api key values', () => {
    const out = redact(`X-Api-Key: ${SECRET} url?apikey=${SECRET}&api_key=other X-Emby-Token: tok9`, [SECRET]);
    expect(out).not.toContain(SECRET);
    expect(out).not.toContain('other');
    expect(out).not.toContain('tok9');
  });
});

describe('redact bearer tokens', () => {
  it('hides a bearer token in a header line', () => {
    expect(redact('Authorization: Bearer abc.def', [])).toBe('Authorization: Bearer ***');
  });
});

describe('writeFetch', () => {
  const wbase = { ...base, method: 'POST' as const, allowedHosts: new Set(['sonarr-copy']) };
  const fakeFetch = (res: () => Response) => vi.fn(async (..._a: unknown[]) => res());

  it('refuses everything when no host is allowed', async () => {
    const f = fakeFetch(() => new Response('{}'));
    await expect(writeFetch({ ...wbase, allowedHosts: new Set(), fetchImpl: f as unknown as typeof fetch })).rejects.toThrow('sonarr: writes are off');
    expect(f).not.toHaveBeenCalled();
  });

  it('refuses any method but POST, PUT and DELETE before the network, even on an allowed host', async () => {
    const f = fakeFetch(() => new Response('{}'));
    for (const method of ['GET', 'PATCH', 'post', 'HEAD']) {
      await expect(writeFetch({ ...wbase, baseUrl: 'http://sonarr-copy:8989', method: method as never, fetchImpl: f as unknown as typeof fetch }))
        .rejects.toThrow(`sonarr: method ${method} blocked`);
    }
    expect(f).not.toHaveBeenCalled();
  });

  it('sends to an allowed host, case-insensitively', async () => {
    const f = fakeFetch(() => new Response('{"ok":true}'));
    const out = await writeFetch({ ...wbase, baseUrl: 'http://SONARR-COPY:8989', fetchImpl: f as unknown as typeof fetch });
    expect(out).toEqual({ ok: true });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('refuses a host not on the list without naming it', async () => {
    const f = fakeFetch(() => new Response('{}'));
    const err = (await writeFetch({ ...wbase, app: 'jellyfin', baseUrl: 'http://192.0.2.55:8096', fetchImpl: f as unknown as typeof fetch }).catch((e: unknown) => e)) as Error;
    expect(err.message).toBe('jellyfin: writes not allowed to this host');
    expect(err.message).not.toContain('192.168');
    expect(f).not.toHaveBeenCalled();
  });

  it('sends a JSON body, never follows redirects, and maps 204 to null', async () => {
    const f = fakeFetch(() => new Response(null, { status: 204 }));
    const out = await writeFetch({ ...wbase, baseUrl: 'http://sonarr-copy:8989', body: { a: 1 }, fetchImpl: f as unknown as typeof fetch });
    expect(out).toBeNull();
    const init = f.mock.calls[0]![1] as RequestInit;
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('error');
    expect(init.body).toBe('{"a":1}');
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json');
  });

  it('turns an upstream error into a ClientError without the key', async () => {
    const f = fakeFetch(() => new Response(`boom ${SECRET}`, { status: 500 }));
    const err = (await writeFetch({ ...wbase, baseUrl: 'http://sonarr-copy:8989', fetchImpl: f as unknown as typeof fetch }).catch((e: unknown) => e)) as ClientError;
    expect(err).toBeInstanceOf(ClientError);
    expect(err.status).toBe(500);
    noSecret(err);
  });
});

describe('hostAllowed (phase 8b)', () => {
  it('a host:port entry opens only that port', () => {
    const a = new Set(['192.0.2.55:8989']);
    expect(hostAllowed(a, 'http://192.0.2.55:8989/api/v3/tag')).toBe(true);
    expect(hostAllowed(a, 'http://192.0.2.55:7878/api/v3/tag')).toBe(false);
    expect(hostAllowed(a, 'http://192.0.2.55:8080/api')).toBe(false);
  });
  it('a bare host opens every port', () => {
    const a = new Set(['sonarr-copy']);
    expect(hostAllowed(a, 'http://sonarr-copy:8989/x')).toBe(true);
    expect(hostAllowed(a, 'http://sonarr-copy:1234/x')).toBe(true);
  });
  it('default ports count, case-insensitively', () => {
    expect(hostAllowed(new Set(['h:443']), 'https://H/x')).toBe(true);
    expect(hostAllowed(new Set(['h:80']), 'http://h/x')).toBe(true);
    expect(hostAllowed(new Set(['h:80']), 'https://h/x')).toBe(false);
  });
  it('a bad URL is refused', () => {
    expect(hostAllowed(new Set(['h']), 'not a url')).toBe(false);
  });
  it('writeFetch refuses Radarr when only the Sonarr host:port is listed', async () => {
    const f = vi.fn(async () => new Response('{}'));
    await expect(writeFetch({ ...base, app: 'radarr', method: 'POST', baseUrl: 'http://192.0.2.55:7878', allowedHosts: new Set(['192.0.2.55:8989']), fetchImpl: f as unknown as typeof fetch }))
      .rejects.toThrow('radarr: writes not allowed to this host');
    expect(f).not.toHaveBeenCalled();
  });
});
