import type { RegistryCheck, ServiceStatus, UpdateJob } from '@brigarr/contracts';
import { request } from 'node:https';

/** Phase 7a: the admin's client for brigarr-updater on the media host. HTTPS that trusts only the updater's own certificate. */
export class UpdaterBusy extends Error {}

export type UpdaterSend = (o: { host: string; port: number; method: string; path: string; headers: Record<string, string>; body?: unknown; ca: string }) =>
  Promise<{ status: number; body: string }>;

const httpsSend: UpdaterSend = (o) => new Promise((resolve, reject) => {
  const data = o.body === undefined ? undefined : JSON.stringify(o.body);
  const req = request({
    host: o.host, port: o.port, method: o.method, path: o.path, ca: o.ca, timeout: 30_000,
    headers: { ...o.headers, ...(data ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(data)) } : {}) },
  }, (res) => {
    const chunks: Buffer[] = [];
    res.on('data', (c: Buffer) => chunks.push(c));
    res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
    res.on('error', reject);
  });
  req.on('timeout', () => req.destroy(new Error('timeout')));
  req.on('error', reject);
  if (data) req.write(data);
  req.end();
});

export class UpdaterClient {
  private readonly host: string;
  private readonly port: number;
  private readonly send: UpdaterSend;

  constructor(private readonly o: { url: string; token: string; ca: string; send?: UpdaterSend }) {
    const u = new URL(o.url);
    this.host = u.hostname;
    this.port = Number(u.port || 443);
    this.send = o.send ?? httpsSend;
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let r: { status: number; body: string };
    try {
      r = await this.send({ host: this.host, port: this.port, method, path, headers: { authorization: `Bearer ${this.o.token}` }, ca: this.o.ca, ...(body !== undefined ? { body } : {}) });
    } catch {
      throw new Error("The updater isn't answering.");
    }
    let j: unknown = null;
    try { j = JSON.parse(r.body); } catch { /* not JSON */ }
    const msg = (j as { error?: unknown } | null)?.error;
    if (r.status === 409) throw new UpdaterBusy(typeof msg === 'string' ? msg : 'The updater is busy.');
    if (r.status >= 400) throw new Error(typeof msg === 'string' ? msg : `The updater answered ${r.status}.`);
    return j as T;
  }

  health = () => this.call<{ ok: boolean; version: string; dryRun: boolean }>('GET', '/v1/health');
  status = () => this.call<ServiceStatus[]>('GET', '/v1/status');
  check = () => this.call<RegistryCheck[]>('GET', '/v1/check');
  disk = () => this.call<{ freeBytes: number }>('GET', '/v1/disk');
  current = () => this.call<{ job: UpdateJob | null }>('GET', '/v1/jobs/current');
  lastJobs = () => this.call<Record<string, UpdateJob>>('GET', '/v1/jobs/last');
  job = (id: string) => this.call<UpdateJob>('GET', `/v1/jobs/${encodeURIComponent(id)}`);
  update = (service: string) => this.call<UpdateJob>('POST', '/v1/update', { service });
  rollback = (service: string, restoreConfig: boolean) => this.call<UpdateJob>('POST', '/v1/rollback', { service, restoreConfig });
}
