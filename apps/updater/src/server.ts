import { timingSafeEqual, createHash } from 'node:crypto';
import { createServer as createHttp, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createHttps } from 'node:https';
import { Busy, type Jobs } from './jobs';

/** The updater's HTTPS face: a fixed list of actions, a bearer token, and only the allowed admin addresses. */
export interface UpdaterServerOptions {
  token: string;
  allowedFrom: string[];
  jobs: Pick<Jobs, 'dryRun' | 'status' | 'check' | 'disk' | 'update' | 'rollback' | 'job' | 'current' | 'lastAll'>;
  /** null only in tests. */
  tls: { cert: string; key: string } | null;
  version: string;
  log: (line: string) => void;
}

const MAX_BODY = 64 * 1024;

/** The admin's address(es), plus loopback for the container's own health check (actions still need the token). */
export function isAllowed(remote: string, allowed: ReadonlySet<string>): boolean {
  const ip = remote.replace(/^::ffff:/, '');
  return ip === '127.0.0.1' || ip === '::1' || allowed.has(ip);
}
const sha = (s: string) => createHash('sha256').update(s).digest();

function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as unknown;
        resolve(v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
      } catch {
        reject(new Error('body is not JSON'));
      }
    });
    req.on('error', reject);
  });
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

export function createUpdaterServer(o: UpdaterServerOptions): Server {
  const want = sha(o.token);
  const authorised = (req: IncomingMessage) => {
    const h = req.headers.authorization ?? '';
    return h.startsWith('Bearer ') && timingSafeEqual(sha(h.slice(7)), want);
  };
  const allowed = new Set(o.allowedFrom);
  const handler = (req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://x');
      const p = url.pathname;
      if (req.method === 'GET' && p === '/v1/health') return send(res, 200, { ok: true, version: o.version, dryRun: o.jobs.dryRun });
      if (!authorised(req)) return send(res, 401, { error: 'unauthorized' });
      try {
        if (req.method === 'GET' && p === '/v1/status') return send(res, 200, await o.jobs.status());
        if (req.method === 'GET' && p === '/v1/check') return send(res, 200, await o.jobs.check());
        if (req.method === 'GET' && p === '/v1/disk') return send(res, 200, await o.jobs.disk());
        if (req.method === 'GET' && p === '/v1/jobs/current') return send(res, 200, { job: o.jobs.current() });
        if (req.method === 'GET' && p === '/v1/jobs/last') return send(res, 200, o.jobs.lastAll());
        const jm = /^\/v1\/jobs\/([0-9a-z-]{1,64})$/.exec(p);
        if (req.method === 'GET' && jm) {
          const j = o.jobs.job(jm[1]!);
          return j ? send(res, 200, j) : send(res, 404, { error: 'no such job' });
        }
        if (req.method === 'POST' && (p === '/v1/update' || p === '/v1/rollback')) {
          const b = await readBody(req);
          if (typeof b.service !== 'string') return send(res, 400, { error: 'service required' });
          const j = p === '/v1/update' ? o.jobs.update(b.service) : o.jobs.rollback(b.service, { restoreConfig: b.restoreConfig === true });
          o.log(JSON.stringify({ at: new Date().toISOString(), action: p.slice(4), service: b.service, dryRun: o.jobs.dryRun }));
          return send(res, 202, j);
        }
        return send(res, 404, { error: 'not found' });
      } catch (e) {
        if (e instanceof Busy) return send(res, 409, { error: e.message });
        return send(res, 400, { error: e instanceof Error ? e.message.slice(0, 300) : 'bad request' });
      }
    })();
  };
  const server = o.tls ? createHttps({ cert: o.tls.cert, key: o.tls.key }, handler) : createHttp(handler);
  // Anyone but the admin's address is dropped before TLS or HTTP.
  server.prependListener('connection', (sock) => {
    if (!isAllowed(sock.remoteAddress ?? '', allowed)) sock.destroy();
  });
  return server;
}
