import Fastify, { type FastifyInstance } from 'fastify';

/** Setup wizard: the guest site before step 8 is done — a plain page, health answers, nothing else. */
export async function buildNotReadyServer(o: { version: string; https?: { key: Buffer; cert: Buffer } }): Promise<FastifyInstance> {
  const app = Fastify((o.https ? { https: o.https } : {}) as Parameters<typeof Fastify>[0]) as unknown as FastifyInstance;
  app.get('/api/health', async () => ({ ok: true, version: o.version, ready: false }));
  app.setNotFoundHandler((_req, reply) => reply.code(503).type('text/html; charset=utf-8').header('cache-control', 'no-store')
    .send('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Brigarr</title>'
      + '<main style="font:16px system-ui;max-width:32rem;margin:15vh auto;padding:0 1rem"><h1>This site is being set up</h1><p>Check back soon.</p></main>'));
  return app;
}
