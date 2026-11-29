import type { FastifyInstance } from 'fastify';

const HEADERS: Record<string, string> = {
  'content-security-policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

const SAFE_METHODS = new Set(['GET', 'HEAD']);

/**
 * Security headers on every response, and a custom request header on every action.
 * Browsers can't send a custom header cross-site without a CORS preflight, which this server never answers.
 */
export function registerSecurity(app: FastifyInstance): void {
  app.addHook('onSend', async (_req, reply, payload) => {
    for (const [name, value] of Object.entries(HEADERS)) reply.header(name, value);
    return payload;
  });
  app.addHook('onRequest', async (req, reply) => {
    // Every non-GET/HEAD request needs it, whatever the path: the router decodes %XX, so matching
    // the raw URL against /api/ could be bypassed with /%61pi/... (every action is under /api or /auth/logout).
    if (SAFE_METHODS.has(req.method)) return;
    // Setup wizard: the sign-in page is a plain HTML form (it works before the app loads), so it can't send the header.
    // Matched on the resolved route (never the raw URL); that route checks Origin/Sec-Fetch-Site itself.
    if (req.method === 'POST' && req.routeOptions.url === '/auth/local') return;
    if (req.headers['x-brigarr'] !== '1') return reply.code(403).send({ error: 'missing request header' });
  });
}
