import { describe, expect, it } from 'vitest';
import { GitHubReleases } from '../src/github';

const rel = (tag: string, o: Record<string, unknown> = {}) => ({ tag_name: tag, name: `Release ${tag}`, published_at: '2026-11-20T00:00:00Z', body: `## ${tag}\n- fix`, html_url: `https://github.com/x/y/releases/${tag}`, draft: false, prerelease: false, ...o });

function fake(seq: (() => Response)[]) {
  const calls: { url: string; etag: string | null }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit = {}) => { calls.push({ url, etag: new Headers(init.headers).get('if-none-match') }); return seq.shift()!(); }) as unknown as typeof fetch;
  return { calls, gh: new GitHubReleases({ fetchImpl }) };
}
const ok = (b: unknown, etag = 'E1') => () => new Response(JSON.stringify(b), { status: 200, headers: { etag } });

describe('GitHub releases', () => {
  it('stable newer releases only, newest first, max 10', async () => {
    const list = [rel('v1.6.0', { prerelease: true }), rel('v1.5.5'), rel('v1.5.4'), rel('v1.5.3'), rel('v1.5.2'), rel('nightly'), rel('v1.5.6', { draft: true })];
    const f = fake([ok(list)]);
    const r = await f.gh.newer('morpheus65535/bazarr', '1.5.3');
    expect(r.error).toBeNull();
    expect(r.releases.map((x) => x.version)).toEqual(['1.5.5', '1.5.4']);
    expect(f.calls[0]!.url).toBe('https://api.github.com/repos/morpheus65535/bazarr/releases?per_page=20');
    const many = fake([ok(Array.from({ length: 15 }, (_, i) => rel(`v2.${15 - i}.0`)))]);
    expect((await many.gh.newer('a/b', '1.0')).releases).toHaveLength(10);
  });
  it('If-None-Match on the second call, 304 keeps the cache', async () => {
    const f = fake([ok([rel('v1.5.5')]), () => new Response(null, { status: 304 })]);
    await f.gh.newer('a/b', '1.5.0');
    const r = await f.gh.newer('a/b', '1.5.0');
    expect(f.calls[1]!.etag).toBe('E1');
    expect(r.releases.map((x) => x.version)).toEqual(['1.5.5']);
  });
  it('GitHub limit keeps the last notes', async () => {
    const f = fake([ok([rel('v1.5.5')]), () => new Response('{}', { status: 403 })]);
    await f.gh.newer('a/b', '1.5.0');
    const r = await f.gh.newer('a/b', '1.5.0');
    expect(r.releases).toHaveLength(1);
    expect(r.error).toBe('Release notes unavailable right now.');
  });
  it('running null → newest 3 only', async () => {
    const f = fake([ok([rel('v3.0.0'), rel('v2.0.0'), rel('v1.0.0'), rel('v0.9.0')])]);
    expect((await f.gh.newer('a/b', null)).releases.map((x) => x.version)).toEqual(['3.0.0', '2.0.0', '1.0.0']);
  });
});

describe('GitHub token (phase 7b)', () => {
  it('sends Authorization: Bearer <token> when a token is set; none otherwise', async () => {
    const seen: (string | null)[] = [];
    const fetchImpl = (async (_u: string, init: RequestInit = {}) => { seen.push(new Headers(init.headers).get('authorization')); return new Response('[]', { status: 200 }); }) as unknown as typeof fetch;
    await new GitHubReleases({ fetchImpl, token: 'ghp_x' }).newer('a/b', '1.0');
    await new GitHubReleases({ fetchImpl }).newer('a/b', '1.0');
    expect(seen).toEqual(['Bearer ghp_x', null]);
  });
});
