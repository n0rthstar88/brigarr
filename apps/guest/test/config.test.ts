import { describe, expect, it } from 'vitest';
import { loadGuestConfig } from '../src/server/config';

const good = (): NodeJS.ProcessEnv => ({
  JELLYFIN_URL: 'http://192.0.2.55:8096', JELLYFIN_API_KEY: 'jf-key-1', TMDB_TOKEN: 'tmdb-token-1',
  GUEST_SESSION_KEY: Buffer.alloc(32, 3).toString('base64'), PUBLIC_JELLYFIN_URL: 'https://cinema.example.test',
});

describe('loadGuestConfig', () => {
  it('reads the settings with defaults', () => {
    const c = loadGuestConfig(good());
    expect(c.port).toBe(8792);
    expect(c.kidsLibraries).toEqual(['Kids Movies', 'Kids Shows']);
    expect(c.imageCacheBytes).toBe(2_000_000_000);
    expect(c.ownerJellyfinId).toBeNull();
    expect(c.secretValues).toEqual(expect.arrayContaining(['jf-key-1', 'tmdb-token-1']));
  });
  it('TMDB token missing fails naming TMDB_TOKEN only', () => {
    const env = good();
    delete env.TMDB_TOKEN;
    expect(() => loadGuestConfig(env)).toThrow('Config error: missing or invalid TMDB_TOKEN');
  });
  it('KIDS_LIBRARIES is a comma list', () => {
    expect(loadGuestConfig({ ...good(), KIDS_LIBRARIES: ' Kids Movies , Kids Shows,Cartoons ' }).kidsLibraries).toEqual(['Kids Movies', 'Kids Shows', 'Cartoons']);
  });
  it('trusts no proxy unless one is named, and never trusts everyone', () => {
    expect(loadGuestConfig(good()).trustProxy).toEqual([]);
    expect(loadGuestConfig({ ...good(), TRUST_PROXY: '192.0.2.213, 10.0.0.0/24' }).trustProxy).toEqual(['192.0.2.213', '10.0.0.0/24']);
    expect(() => loadGuestConfig({ ...good(), TRUST_PROXY: 'true' })).toThrow('TRUST_PROXY');
    expect(() => loadGuestConfig({ ...good(), TRUST_PROXY: '0.0.0.0/0' })).toThrow('TRUST_PROXY');
    // Phase 7c: cloudflared's address (the hop before NPM) — only then is Cloudflare's visitor IP believed.
    expect(loadGuestConfig(good()).cfTunnelFrom).toEqual([]);
    expect(loadGuestConfig({ ...good(), CF_TUNNEL_FROM: '192.0.2.55' }).cfTunnelFrom).toEqual(['192.0.2.55']);
    expect(() => loadGuestConfig({ ...good(), CF_TUNNEL_FROM: '0.0.0.0/0' })).toThrow('CF_TUNNEL_FROM');
  });

  it('email is off until SMTP user and password are set', () => {
    expect(loadGuestConfig(good()).smtp).toBeNull();
    const c = loadGuestConfig({ ...good(), SMTP_USER: 'example.sender@gmail.com', SMTP_PASSWORD: 'abcdabcdabcdabcd', TEST_EMAIL_ALLOW: 'james@example.com' });
    expect(c.smtp).toEqual({ host: 'smtp.gmail.com', port: 465, user: 'example.sender@gmail.com', password: 'abcdabcdabcdabcd', from: 'example.sender@gmail.com', allow: ['james@example.com'] });
    expect(c.secretValues).toContain('abcdabcdabcdabcd');
    expect(() => loadGuestConfig({ ...good(), SMTP_USER: 'example.sender@gmail.com' })).toThrow('SMTP_USER');
    // The allow-list fails closed: email on with no list needs EMAIL_ALLOW_ALL=1 on purpose (production).
    expect(() => loadGuestConfig({ ...good(), SMTP_USER: 'example.sender@gmail.com', SMTP_PASSWORD: 'abcdabcdabcdabcd' })).toThrow('TEST_EMAIL_ALLOW');
    expect(loadGuestConfig({ ...good(), SMTP_USER: 'example.sender@gmail.com', SMTP_PASSWORD: 'abcdabcdabcdabcd', EMAIL_ALLOW_ALL: '1' }).smtp!.allow).toBeNull();
  });

  it('never takes Sonarr, Radarr or WRITE_HOSTS', () => {
    const c = loadGuestConfig({ ...good(), SONARR_API_KEY: 'x', WRITE_HOSTS: 'a' }) as unknown as Record<string, unknown>;
    expect(Object.keys(c)).not.toContain('sonarr');
    expect(Object.keys(c)).not.toContain('writeHosts');
  });
});
