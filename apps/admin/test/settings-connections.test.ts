import { describe, expect, it } from 'vitest';
import { createConnections, type ConnectionsConfig } from '../src/server/connections';
import { ALL_WRITES_ON } from '../src/server/writes';

const KEYS = ['SONARR-KEY-1234', 'RADARR-KEY-5678', 'JF-READ-KEY', 'JF-MANAGED-KEY', 'SAB-KEY-9', 'SEERR-KEY-0', 'PROWLARR-KEY-7', 'HELPER-TOKEN-3', 'TMDB-TOKEN-2', 'DISCORD-BOT-TOKEN'];

function config(over: Partial<ConnectionsConfig> = {}): ConnectionsConfig {
  return {
    sonarr: { url: 'http://192.0.2.55:8989', apiKey: KEYS[0]! },
    radarr: { url: 'http://192.0.2.55:7878', apiKey: KEYS[1]! },
    jellyfin: { url: 'http://192.0.2.55:8096', apiKey: KEYS[2]! },
    managedJellyfin: { url: 'http://192.0.2.55:8096/', apiKey: KEYS[3]! },
    sabnzbd: { url: 'http://192.0.2.55:8080', apiKey: KEYS[4]! },
    seerr: { url: 'http://192.0.2.55:5055', apiKey: KEYS[5]! },
    prowlarr: { url: 'http://192.0.2.55:9696', apiKey: KEYS[6]! },
    helper: { url: 'https://192.0.2.55:8799', token: KEYS[7]! },
    tmdb: { token: KEYS[8]! },
    discord: { mode: 'bot', token: KEYS[9]!, ownerId: '1', channelId: '2', adminUrl: 'https://x', testPrefix: false } as ConnectionsConfig['discord'],
    writesStage: 'all',
    ...over,
  };
}

const okProbes = {
  sonarr: async () => '4.0.17', radarr: async () => '6.4.4', jellyfin: async () => '12.4.0', sabnzbd: async () => '5.1.3',
  seerr: async () => '2.7.3', prowlarr: async () => '2.7.0.5723', helper: async () => null, tmdb: async () => null, discord: async () => null,
};

describe('Settings → Connections', () => {
  it('lists every app with keySet but never a key', async () => {
    const c = createConnections({ config: config(), writesOn: ALL_WRITES_ON, probes: okProbes });
    const r = await c.list();
    expect(r.apps.map((a) => a.app)).toEqual(['Sonarr', 'Radarr', 'Jellyfin', 'Prowlarr', 'SABnzbd', 'Seerr', 'Helper', 'TMDB', 'Discord']);
    expect(r.apps.every((a) => a.keySet)).toBe(true);
    const json = JSON.stringify(r);
    for (const k of KEYS) expect(json).not.toContain(k);
    expect(r.apps.find((a) => a.app === 'Sonarr')).toEqual({ app: 'Sonarr', address: 'http://192.0.2.55:8989', keySet: true, reachable: true, version: '4.0.17', writes: 'on', offReason: null });
    expect(r.apps.find((a) => a.app === 'TMDB')).toMatchObject({ address: 'https://api.themoviedb.org', writes: 'read-only' });
    expect(r.apps.find((a) => a.app === 'Discord')).toMatchObject({ address: 'https://discord.com', writes: 'read-only', reachable: true });
  });

  it('a Discord webhook URL (it carries a token) is never shown', async () => {
    const hook = 'https://discord.com/api/webhooks/123/SECRET-WEBHOOK-TOKEN';
    const c = createConnections({ config: config({ discord: { mode: 'webhook', webhookUrl: hook, adminUrl: 'x', testPrefix: false } as ConnectionsConfig['discord'] }), writesOn: ALL_WRITES_ON, probes: okProbes });
    const json = JSON.stringify(await c.list());
    expect(json).not.toContain('SECRET-WEBHOOK-TOKEN');
    expect(json).not.toContain('webhooks');
  });

  it('writes off names the stage', async () => {
    const c = createConnections({ config: config({ writesStage: 'setup' }), writesOn: { ...ALL_WRITES_ON, sabnzbd: false, helper: false }, probes: okProbes });
    const r = await c.list();
    // Polish #6: provider changes are a setup-stage change (spec), so SABnzbd's reason is its address (stage files add it at all).
    expect(r.apps.find((a) => a.app === 'SABnzbd')).toMatchObject({ writes: 'off', offReason: 'its address is not in WRITE_HOSTS (the stage files add it at “all”)' });
    expect(r.apps.find((a) => a.app === 'Helper')).toMatchObject({ writes: 'off', offReason: 'off until stage “all”' });
    expect(r.apps.find((a) => a.app === 'Prowlarr')).toMatchObject({ writes: 'on', offReason: null });
    const sabOn = await createConnections({ config: config({ writesStage: 'setup' }), writesOn: ALL_WRITES_ON, probes: okProbes }).list();
    expect(sabOn.apps.find((a) => a.app === 'SABnzbd')).toMatchObject({ writes: 'on', offReason: null });
    const off = await createConnections({ config: config({ writesStage: 'off' }), writesOn: ALL_WRITES_ON, probes: okProbes }).list();
    expect(off.apps.find((a) => a.app === 'Sonarr')).toMatchObject({ writes: 'off', offReason: 'off until stage “setup”' });
  });

  it('inside its stage but not allow-listed says so', async () => {
    const r = await createConnections({ config: config(), writesOn: { ...ALL_WRITES_ON, prowlarr: false }, probes: okProbes }).list();
    expect(r.apps.find((a) => a.app === 'Prowlarr')).toMatchObject({ writes: 'off', offReason: 'its address is not in WRITE_HOSTS' });
  });

  it('an unreachable app shows reachable false', async () => {
    const probes = { ...okProbes, radarr: async () => { throw new Error('ECONNREFUSED'); }, seerr: () => new Promise<string | null>(() => {}) };
    const r = await createConnections({ config: config(), writesOn: ALL_WRITES_ON, probes, timeoutMs: 20 }).list();
    expect(r.apps.find((a) => a.app === 'Radarr')).toMatchObject({ reachable: false, version: null });
    expect(r.apps.find((a) => a.app === 'Seerr')).toMatchObject({ reachable: false, version: null });
    expect(r.apps.find((a) => a.app === 'Sonarr')).toMatchObject({ reachable: true });
  });

  it('an app that is not set up says so', async () => {
    const r = await createConnections({ config: config({ seerr: null, managedJellyfin: null }), writesOn: ALL_WRITES_ON, probes: okProbes }).list();
    expect(r.apps.find((a) => a.app === 'Seerr')).toEqual({ app: 'Seerr', address: null, keySet: false, reachable: false, version: null, writes: 'off', offReason: 'not set up' });
    expect(r.apps.find((a) => a.app === 'Jellyfin')).toMatchObject({ address: 'http://192.0.2.55:8096', writes: 'read-only', offReason: 'Brigarr only reads this Jellyfin' });
  });
});
