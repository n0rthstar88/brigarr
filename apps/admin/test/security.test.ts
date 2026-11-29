import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { registerSecurity } from '../src/server/security';

async function app() {
  const a = Fastify();
  registerSecurity(a);
  a.post('/auth/local', async () => 'sign-in route');
  a.post('/api/thing', async () => 'action');
  return a;
}

describe('admin security hooks', () => {
  it('actions need the X-Brigarr header', async () => {
    const a = await app();
    expect((await a.inject({ method: 'POST', url: '/api/thing' })).statusCode).toBe(403);
    expect((await a.inject({ method: 'POST', url: '/api/thing', headers: { 'x-brigarr': '1' } })).statusCode).toBe(200);
  });

  it('the sign-in form (a plain browser form) is the one exception; it checks same-site itself', async () => {
    const a = await app();
    expect((await a.inject({ method: 'POST', url: '/auth/local' })).statusCode).toBe(200);
  });

  it('an encoded path cannot borrow the exception', async () => {
    const a = await app();
    expect((await a.inject({ method: 'POST', url: '/%61pi/thing' })).statusCode).toBe(403);
    expect((await a.inject({ method: 'POST', url: '/auth/local/../../api/thing' })).statusCode).toBe(403);
  });
});
