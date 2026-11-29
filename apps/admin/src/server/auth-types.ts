import type { FastifyInstance, FastifyRequest, preHandlerAsyncHookHandler } from 'fastify';

export interface AdminSession {
  sub: string;
  name: string;
  groups: string[];
  expiresAt: number;
}

export interface AuthPlugin {
  register(app: FastifyInstance): Promise<void>;
  requireAdmin: preHandlerAsyncHookHandler;
  /** The signed-in admin, or null when there is no valid session. */
  currentAdmin(req: FastifyRequest): AdminSession | null;
}
