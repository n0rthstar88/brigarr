import { describe, expect, it } from 'vitest';
import { remoteDigest } from '../src/registry';

function fake(routes: Record<string, () => Response>) {
  const calls: { url: string; auth: string | null }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit = {}) => {
    calls.push({ url, auth: new Headers(init.headers).get('authorization') });
    const r = routes[url.split('?')[0]!];
    return r ? r() : new Response('no', { status: 404 });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}
const json = (b: unknown, h: Record<string, string> = {}) => () => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json', ...h } });

describe('registry', () => {
  it('ghcr: token, then index, then amd64 manifest, then config labels → digest + app version', async () => {
    const f = fake({
      'https://ghcr.io/token': json({ token: 'T' }),
      'https://ghcr.io/v2/linuxserver/sonarr/manifests/latest': json({ mediaType: 'application/vnd.oci.image.index.v1+json', manifests: [
        { digest: 'sha256:arm', platform: { os: 'linux', architecture: 'arm64' } }, { digest: 'sha256:amd', platform: { os: 'linux', architecture: 'amd64' } }] },
        { 'docker-content-digest': 'sha256:index1' }),
      'https://ghcr.io/v2/linuxserver/sonarr/manifests/sha256:amd': json({ config: { digest: 'sha256:cfg' } }),
      'https://ghcr.io/v2/linuxserver/sonarr/blobs/sha256:cfg': json({ config: { Labels: { build_version: 'Linuxserver.io version:- 4.0.17.2952-ls291' } } }),
    });
    expect(await remoteDigest('ghcr.io/linuxserver/sonarr', 'latest', f.fetchImpl)).toEqual({ digest: 'ghcr.io/linuxserver/sonarr@sha256:index1', appVersion: '4.0.17.2952' });
    expect(f.calls[1]!.auth).toBe('Bearer T');
  });
  it('docker hub images use auth.docker.io and library/ for short names', async () => {
    const f = fake({
      'https://auth.docker.io/token': json({ token: 'H' }),
      'https://registry-1.docker.io/v2/library/ghost/manifests/6-alpine': json({ config: { digest: 'sha256:c' } }, { 'docker-content-digest': 'sha256:m1' }),
      'https://registry-1.docker.io/v2/library/ghost/blobs/sha256:c': json({ config: { Labels: { 'org.opencontainers.image.version': '6.5.0' } } }),
    });
    expect(await remoteDigest('ghost', '6-alpine', f.fetchImpl)).toEqual({ digest: 'ghost@sha256:m1', appVersion: '6.5.0' });
  });
  it('401 without token → error, not a crash', async () => {
    const f = fake({ 'https://ghcr.io/token': () => new Response('no', { status: 401 }) });
    await expect(remoteDigest('ghcr.io/x/y', 'latest', f.fetchImpl)).rejects.toThrow(/registry/);
  });
  it('429 waits Retry-After then retries (max 60 s, 2 retries)', async () => {
    let n = 0;
    const sleeps: number[] = [];
    const f = fake({
      'https://auth.docker.io/token': () => (++n <= 2 ? new Response('slow down', { status: 429, headers: { 'retry-after': n === 1 ? '3' : '500' } }) : new Response(JSON.stringify({ token: 'H' }), { status: 200 })),
      'https://registry-1.docker.io/v2/library/ghost/manifests/6': json({}, { 'docker-content-digest': 'sha256:m1' }),
    });
    expect(await remoteDigest('ghost', '6', f.fetchImpl, async (ms) => { sleeps.push(ms); })).toEqual({ digest: 'ghost@sha256:m1', appVersion: null });
    expect(sleeps).toEqual([3000, 60_000]);
  });
  it('429 three times → error', async () => {
    const f = fake({ 'https://auth.docker.io/token': () => new Response('no', { status: 429 }) });
    await expect(remoteDigest('ghost', '6', f.fetchImpl, async () => {})).rejects.toThrow('registry answered 429');
  });
});
