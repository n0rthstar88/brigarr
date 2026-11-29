import { describe, expect, it } from 'vitest';
import { JellyfinAccounts } from '../src/jellyfin-accounts';

function fake(answers: Record<string, unknown> = {}, isOurs?: (id: string) => boolean) {
  const calls: { method: string; path: string; auth: string | null; body: unknown }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit = {}) => {
    const u = new URL(url);
    const method = init.method ?? 'GET';
    calls.push({ method, path: u.pathname, auth: new Headers(init.headers).get('Authorization'), body: init.body ? JSON.parse(String(init.body)) : null });
    const a = answers[`${method} ${u.pathname}`];
    return new Response(a === undefined ? null : JSON.stringify(a), { status: a === undefined && method !== 'GET' ? 204 : 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  return { calls, accounts: new JellyfinAccounts({ url: 'http://jf:8096/', apiKey: 'k'.repeat(32), fetchImpl, ...(isOurs ? { isOurs } : {}) }) };
}

describe('JellyfinAccounts', () => {
  it('create posts /Users/New with name and password and returns id and policy', async () => {
    const f = fake({ 'POST /Users/New': { Id: 'a1', Policy: { IsAdministrator: false, AuthenticationProviderId: 'p' } } });
    const r = await f.accounts.create('sam', 'secret-pw');
    expect(r).toEqual({ id: 'a1', policy: { IsAdministrator: false, AuthenticationProviderId: 'p' } });
    expect(f.calls[0]).toMatchObject({ method: 'POST', path: '/Users/New', body: { Name: 'sam', Password: 'secret-pw' } });
  });
  it('sends MediaBrowser Token header', async () => {
    const f = fake({ 'GET /Users': [] });
    await f.accounts.nameTaken('x');
    expect(f.calls[0]!.auth).toBe(`MediaBrowser Token="${'k'.repeat(32)}"`);
  });
  it('setPolicy refuses an id it did not create (throws, no fetch)', async () => {
    const f = fake();
    await expect(f.accounts.setPolicy('someone-else', {})).rejects.toThrow();
    expect(f.calls).toHaveLength(0);
  });
  it('setPolicy for a user it made posts the policy', async () => {
    const f = fake({ 'POST /Users/New': { Id: 'a1', Policy: {} } });
    await f.accounts.create('sam', 'secret-pw');
    await f.accounts.setPolicy('a1', { EnableAllFolders: true });
    expect(f.calls[1]).toMatchObject({ method: 'POST', path: '/Users/a1/Policy', body: { EnableAllFolders: true } });
  });
  it('nameTaken ignores case', async () => {
    const f = fake({ 'GET /Users': [{ Name: 'Sam', Id: 'a' }] });
    expect(await f.accounts.nameTaken('sam')).toBe(true);
    expect(await f.accounts.nameTaken('samuel')).toBe(false);
  });
  it('kidsLibraryIds maps names to ItemIds, case-insensitive', async () => {
    const f = fake({ 'GET /Library/VirtualFolders': [{ Name: 'Kids Movies', ItemId: 'k1' }, { Name: 'Movies', ItemId: 'm1' }, { Name: 'kids shows', ItemId: 'k2' }] });
    expect(await f.accounts.kidsLibraryIds(['Kids Movies', 'Kids Shows'])).toEqual(['k1', 'k2']);
  });
  it('remove deletes a user Brigarr knows', async () => {
    const f = fake({}, (id) => id === 'b9');
    await f.accounts.remove('b9');
    expect(f.calls[0]).toMatchObject({ method: 'DELETE', path: '/Users/b9' });
  });
  it('remove refuses a user Brigarr did not make (no fetch)', async () => {
    const f = fake({}, () => false);
    await expect(f.accounts.remove('0123456789abcdef0123456789abcdef')).rejects.toThrow();
    expect(f.calls).toHaveLength(0);
  });
  it('a user it just made can be removed without isOurs', async () => {
    const f = fake({ 'POST /Users/New': { Id: 'a1', Policy: {} } });
    await f.accounts.create('sam', 'secret-pw');
    await f.accounts.remove('a1');
    expect(f.calls[1]).toMatchObject({ method: 'DELETE', path: '/Users/a1' });
  });
  it('a 2xx body that is not JSON is an unclear answer (ClientError without status)', async () => {
    const fetchImpl = (async () => new Response('<html>', { status: 200 })) as unknown as typeof fetch;
    const a = new JellyfinAccounts({ url: 'http://jf', apiKey: 'k', fetchImpl });
    const e = await a.create('sam', 'pw-pw-pw-pw').catch((x: unknown) => x);
    expect(e).toMatchObject({ name: 'ClientError' });
    expect((e as { status?: number | null }).status).toBeNull();
  });
  it('claimByName finds a just-made user (case-insensitive) so it can be undone', async () => {
    const f = fake({ 'GET /Users': [{ Name: 'Sam', Id: 'c3' }] });
    expect(await f.accounts.claimByName('sam')).toBe('c3');
    expect(await f.accounts.claimByName('nobody')).toBeNull();
    await f.accounts.remove('c3');
    expect(f.calls.at(-1)).toMatchObject({ method: 'DELETE', path: '/Users/c3' });
  });
  it('no other path or method reaches the network', async () => {
    const f = fake();
    const send = (f.accounts as unknown as { send(m: string, p: string, b?: unknown): Promise<unknown> }).send.bind(f.accounts);
    await expect(send('POST', '/Users/u1/Configuration', {})).rejects.toThrow();
    await expect(send('DELETE', '/Items/x')).rejects.toThrow();
    await expect(send('GET', '/System/Info')).rejects.toThrow();
    expect(f.calls).toHaveLength(0);
  });
});
