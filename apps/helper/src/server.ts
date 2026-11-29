import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { HelperError, mkdirSection, removeMetadata } from './actions';

export interface HelperServerOptions {
  token: string;
  roots: string[];
  backupDir: string;
  dryRun: boolean;
  log: (line: string) => void;
  now?: () => Date;
}

const MAX_BODY = 64 * 1024;

class TooLarge extends Error {}

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new TooLarge());
        req.resume();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(new HelperError('body is not JSON'));
      }
    });
    req.on('error', reject);
  });
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

/** The helper's HTTP face: two actions and a health check, a bearer token on the actions. */
export function createHelperServer(o: HelperServerOptions): Server {
  const want = Buffer.from(o.token);
  const now = o.now ?? (() => new Date());
  const authorised = (req: IncomingMessage): boolean => {
    const h = req.headers.authorization ?? '';
    const got = Buffer.from(h.startsWith('Bearer ') ? h.slice(7) : '');
    return got.length === want.length && timingSafeEqual(got, want);
  };
  const log = (action: string, fields: Record<string, unknown>) =>
    o.log(JSON.stringify({ at: now().toISOString(), action, dryRun: o.dryRun, ...fields }));

  return createServer((req, res) => {
    void (async () => {
      const route = `${req.method} ${req.url}`;
      if (route === 'GET /v1/health') return send(res, 200, { ok: true, dryRun: o.dryRun });
      if (route !== 'POST /v1/mkdir' && route !== 'POST /v1/remove-metadata') return send(res, 404, { error: 'not found' });
      if (!authorised(req)) {
        log('refused', { route, why: 'token' });
        return send(res, 401, { error: 'unauthorised' });
      }
      const action = route === 'POST /v1/mkdir' ? 'mkdir' : 'remove-metadata';
      try {
        const body = (await readBody(req)) as { path?: unknown; paths?: unknown };
        if (action === 'mkdir') {
          if (typeof body.path !== 'string') throw new HelperError('path missing');
          const r = await mkdirSection(body.path, o.roots, { dryRun: o.dryRun });
          log(action, { path: r.path, created: r.created });
          return send(res, 200, r);
        }
        if (!Array.isArray(body.paths) || !body.paths.every((p) => typeof p === 'string')) throw new HelperError('paths missing');
        const r = await removeMetadata(body.paths as string[], o.roots, o.backupDir, { dryRun: o.dryRun, now: now() });
        log(action, { removed: r.removed });
        return send(res, 200, r);
      } catch (e) {
        if (e instanceof TooLarge) {
          log(action, { refused: 'body too large' });
          return send(res, 413, { error: 'body too large' });
        }
        if (e instanceof HelperError) {
          log(action, { refused: e.message });
          return send(res, e.status, { error: e.message });
        }
        log(action, { error: e instanceof Error ? e.name : 'error' });
        return send(res, 500, { error: 'failed' });
      }
    })();
  });
}
