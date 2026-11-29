import { describe, expect, it } from 'vitest';
import { Docker, type RawRequest } from '../src/docker';

function fake(routes: Record<string, { status?: number; body?: unknown }>) {
  const calls: string[] = [];
  const request: RawRequest = async (method, path) => {
    calls.push(`${method} ${path}`);
    const r = routes[`${method} ${path}`] ?? routes[`${method} ${path.split('?')[0]}`];
    if (!r) return { status: 404, body: '{"message":"no"}' };
    return { status: r.status ?? 200, body: typeof r.body === 'string' ? r.body : JSON.stringify(r.body ?? {}) };
  };
  return { calls, docker: new Docker({ request }) };
}
const container = (o: Record<string, unknown> = {}) => ({
  Name: '/sonarr', Image: 'sha256:img1', Created: '2026-11-02T18:57:21Z',
  Config: { Image: 'ghcr.io/linuxserver/sonarr:latest', Labels: { 'com.docker.compose.project': 'huff-server' } },
  Mounts: [{ Type: 'bind', Source: '/opt/docker/sonarr/config', Destination: '/config' }],
  State: { Running: true, Health: { Status: 'healthy' } }, ...o,
});

describe('docker over the socket', () => {
  it('inspects a container with its digest and mounts', async () => {
    const f = fake({
      'GET /containers/sonarr/json': { body: container() },
      'GET /images/sha256%3Aimg1/json': { body: { RepoDigests: ['ghcr.io/linuxserver/sonarr@sha256:aaa'], Config: { Labels: { build_version: 'Linuxserver.io version:- 4.0.16.2944-ls290' } } } },
    });
    const c = await f.docker.inspectContainer('sonarr');
    expect(c).toMatchObject({ name: 'sonarr', image: 'ghcr.io/linuxserver/sonarr:latest', repoDigest: 'ghcr.io/linuxserver/sonarr@sha256:aaa', health: 'healthy' });
    expect(c.mounts).toEqual([{ source: '/opt/docker/sonarr/config', target: '/config' }]);
    expect(c.versionLabel).toBe('Linuxserver.io version:- 4.0.16.2944-ls290');
  });
  it('pull sends POST /images/create?fromImage=…&tag=… and returns the new RepoDigest', async () => {
    const f = fake({
      'POST /images/create': { body: '{"status":"Pulling"}\n{"status":"Digest: sha256:bbb"}' },
      'GET /images/ghcr.io%2Flinuxserver%2Fsonarr%3Alatest/json': { body: { RepoDigests: ['ghcr.io/linuxserver/sonarr@sha256:bbb'] } },
    });
    expect(await f.docker.pull('ghcr.io/linuxserver/sonarr', 'latest')).toBe('ghcr.io/linuxserver/sonarr@sha256:bbb');
    expect(f.calls[0]).toBe('POST /images/create?fromImage=ghcr.io%2Flinuxserver%2Fsonarr&tag=latest');
  });
  it('a pull error in the stream is an error', async () => {
    const f = fake({ 'POST /images/create': { body: '{"status":"Pulling"}\n{"error":"manifest unknown"}' } });
    await expect(f.docker.pull('ghcr.io/x/y', 'latest')).rejects.toThrow('manifest unknown');
  });
  it("health reads State.Health.Status, 'none' without a health check, 'exited' when not running", async () => {
    const f = fake({
      'GET /containers/a/json': { body: container({ State: { Running: true, Health: { Status: 'starting' } } }) },
      'GET /containers/b/json': { body: container({ State: { Running: true } }) },
      'GET /containers/c/json': { body: container({ State: { Running: false, Health: { Status: 'healthy' } } }) },
    });
    expect(await f.docker.health('a')).toBe('starting');
    expect(await f.docker.health('b')).toBe('none');
    expect(await f.docker.health('c')).toBe('exited');
  });
  it('tag and stop use fixed endpoints', async () => {
    const f = fake({ 'POST /images/x/tag': { status: 201 }, 'POST /containers/sonarr/stop': { status: 204 } });
    await f.docker.tag('x', 'brigarr-rollback/sonarr', '20261126-120000');
    await f.docker.stop('sonarr');
    expect(f.calls).toEqual(['POST /images/x/tag?repo=brigarr-rollback%2Fsonarr&tag=20261126-120000', 'POST /containers/sonarr/stop?t=30']);
  });
});
