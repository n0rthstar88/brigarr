import { request as httpRequest } from 'node:http';
import type { Health } from '@brigarr/contracts';
import { UpdaterError } from './names';

/** One request to the Docker Engine API (no shell). */
export type RawRequest = (method: string, path: string, body?: unknown, timeoutMs?: number) => Promise<{ status: number; body: string }>;

export interface ContainerInfo {
  name: string; image: string; imageId: string; repoDigest: string | null; versionLabel: string | null;
  labels: Record<string, string>; mounts: { source: string; target: string }[]; health: Health; created: string;
}

function socketRequest(socketPath: string): RawRequest {
  return (method, path, body, timeoutMs = 15_000) => new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = httpRequest({ socketPath, path, method, headers: { 'content-type': 'application/json', ...(data ? { 'content-length': Buffer.byteLength(data) } : {}) }, timeout: timeoutMs }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('docker timed out')));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

const enc = encodeURIComponent;
const labelOf = (labels: Record<string, string> | null | undefined): string | null =>
  labels?.build_version ?? labels?.['org.opencontainers.image.version'] ?? null;

export class Docker {
  private readonly req: RawRequest;
  constructor(o: { socketPath?: string; request?: RawRequest } = {}) {
    this.req = o.request ?? socketRequest(o.socketPath ?? '/var/run/docker.sock');
  }

  private async call(method: string, path: string, ok: number[] = [200], timeoutMs = 15_000): Promise<string> {
    const r = await this.req(method, path, undefined, timeoutMs);
    if (!ok.includes(r.status)) {
      let msg = `HTTP ${r.status}`;
      try { msg = (JSON.parse(r.body) as { message?: string }).message ?? msg; } catch { /* keep the status */ }
      throw new UpdaterError(`docker: ${msg}`);
    }
    return r.body;
  }

  async inspectImage(ref: string): Promise<{ repoDigests: string[]; versionLabel: string | null }> {
    const j = JSON.parse(await this.call('GET', `/images/${enc(ref)}/json`)) as { RepoDigests?: string[]; Config?: { Labels?: Record<string, string> } };
    return { repoDigests: j.RepoDigests ?? [], versionLabel: labelOf(j.Config?.Labels) };
  }

  async inspectContainer(name: string): Promise<ContainerInfo> {
    const j = JSON.parse(await this.call('GET', `/containers/${enc(name)}/json`)) as {
      Name: string; Image: string; Created: string; Config: { Image: string; Labels?: Record<string, string> };
      Mounts?: { Type?: string; Source: string; Destination: string }[]; State: { Running: boolean; Health?: { Status: string } };
    };
    const img = await this.inspectImage(j.Image).catch(() => ({ repoDigests: [] as string[], versionLabel: null }));
    const repo = j.Config.Image.replace(/[:@].*$/, '');
    return {
      name: j.Name.replace(/^\//, ''), image: j.Config.Image, imageId: j.Image,
      repoDigest: img.repoDigests.find((d) => d.startsWith(`${repo}@`)) ?? img.repoDigests[0] ?? null,
      versionLabel: img.versionLabel, labels: j.Config.Labels ?? {},
      mounts: (j.Mounts ?? []).filter((m) => (m.Type ?? 'bind') === 'bind').map((m) => ({ source: m.Source, target: m.Destination })),
      health: healthOf(j.State), created: j.Created,
    };
  }

  /** Pulls repo:tag and returns its repo digest. Errors in the progress stream are errors. */
  async pull(repo: string, tag: string): Promise<string> {
    const body = await this.call('POST', `/images/create?fromImage=${enc(repo)}&tag=${enc(tag)}`, [200], 900_000);
    for (const line of body.split('\n')) {
      if (!line.trim()) continue;
      try {
        const e = (JSON.parse(line) as { error?: string }).error;
        if (e) throw new UpdaterError(`pull: ${e}`);
      } catch (err) {
        if (err instanceof UpdaterError) throw err;
      }
    }
    const img = await this.inspectImage(`${repo}:${tag}`);
    const d = img.repoDigests.find((x) => x.startsWith(`${repo}@`));
    if (!d) throw new UpdaterError('pull: no digest for the pulled image');
    return d;
  }

  async tag(source: string, repo: string, tag: string): Promise<void> {
    await this.call('POST', `/images/${enc(source)}/tag?repo=${enc(repo)}&tag=${enc(tag)}`, [200, 201]);
  }

  async stop(name: string, timeoutSec = 30): Promise<void> {
    await this.call('POST', `/containers/${enc(name)}/stop?t=${timeoutSec}`, [204, 304], (timeoutSec + 30) * 1000);
  }

  async start(name: string): Promise<void> {
    await this.call('POST', `/containers/${enc(name)}/start`, [204, 304], 60_000);
  }

  /** Local tags of brigarr-rollback/<service> (newest last when sorted). */
  async rollbackTags(service: string): Promise<string[]> {
    const filters = enc(JSON.stringify({ reference: [`brigarr-rollback/${service}`] }));
    const list = JSON.parse(await this.call('GET', `/images/json?filters=${filters}`)) as { RepoTags?: string[] | null }[];
    return list.flatMap((i) => i.RepoTags ?? []).filter((t) => t.startsWith(`brigarr-rollback/${service}:`)).sort();
  }

  /** Removes one tag only (noprune: the image's other tags and layers stay). */
  async untag(ref: string): Promise<void> {
    await this.call('DELETE', `/images/${enc(ref)}?noprune=true`, [200]);
  }

  async health(name: string): Promise<Health> {
    const j = JSON.parse(await this.call('GET', `/containers/${enc(name)}/json`)) as { State: { Running: boolean; Health?: { Status: string } } };
    return healthOf(j.State);
  }
}

function healthOf(s: { Running: boolean; Health?: { Status: string } }): Health {
  if (!s.Running) return 'exited';
  const h = s.Health?.Status;
  return h === 'healthy' || h === 'unhealthy' || h === 'starting' ? h : 'none';
}
