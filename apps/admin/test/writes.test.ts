import { describe, expect, it } from 'vitest';
import { ALL_WRITES_OFF, ALL_WRITES_ON, WRITES_OFF, writesList, writesOnFor } from '../src/server/writes';

describe('writesOnFor', () => {
  const urls = { sonarr: 'http://Sonarr-Copy:8989', radarr: 'http://radarr-copy:7878/', jellyfin: 'http://jf-copy:8096', sabnzbd: 'http://sab-copy:8080' };

  it('is on per app when its host is in WRITE_HOSTS, the same rule writeFetch uses', () => {
    expect(writesOnFor(new Set(['sonarr-copy']), urls)).toEqual({ sonarr: true, radarr: false, jellyfin: false, sabnzbd: false, helper: false, seerr: false, prowlarr: false });
    expect(writesOnFor(new Set(['sonarr-copy', 'radarr-copy', 'jf-copy', 'sab-copy']), urls)).toEqual({ sonarr: true, radarr: true, jellyfin: true, sabnzbd: true, helper: false, seerr: false, prowlarr: false });
    expect(writesOnFor(new Set(), urls)).toEqual({ sonarr: false, radarr: false, jellyfin: false, sabnzbd: false, helper: false, seerr: false, prowlarr: false });
  });

  it('no managed Jellyfin means Jellyfin writes are off', () => {
    expect(writesOnFor(new Set(['sonarr-copy', 'radarr-copy', 'jf-copy']), { ...urls, jellyfin: null }).jellyfin).toBe(false);
  });

  it('sabnzbd follows WRITE_HOSTS; no SABnzbd URL means off', () => {
    expect(writesOnFor(new Set(['sab-copy']), urls).sabnzbd).toBe(true);
    expect(writesOnFor(new Set(['sonarr-copy']), urls).sabnzbd).toBe(false);
    expect(writesOnFor(new Set(['sab-copy']), { ...urls, sabnzbd: null }).sabnzbd).toBe(false);
  });

  it('shares one sentence', () => {
    expect(WRITES_OFF).toBe("Writes are off for this right now (WRITE_HOSTS or WRITES_STAGE).");
  });
});

describe('writesOnFor helper (phase 5)', () => {
  const urls = { sonarr: 'http://sonarr-copy:8989', radarr: 'http://radarr-copy:7878', jellyfin: null, sabnzbd: null };
  it('writesOnFor reports helper', () => {
    expect(writesOnFor(new Set(['brigarr-helper']), { ...urls, helper: 'http://brigarr-helper:8791' }).helper).toBe(true);
    expect(writesOnFor(new Set(['sonarr-copy']), { ...urls, helper: 'http://brigarr-helper:8791' }).helper).toBe(false);
    expect(writesOnFor(new Set(['brigarr-helper']), urls).helper).toBe(false);
  });
});

describe('writesList (phase 8a)', () => {
  it('names what is on, in a fixed order', () => {
    expect(writesList(ALL_WRITES_OFF)).toEqual([]);
    expect(writesList(ALL_WRITES_ON)).toEqual(['sonarr', 'radarr', 'jellyfin', 'sabnzbd', 'helper', 'seerr', 'prowlarr']);
    expect(writesList({ sonarr: false, radarr: true, jellyfin: false, sabnzbd: true })).toEqual(['radarr', 'sabnzbd']);
  });
});

describe('writesOnFor by host:port (phase 8b)', () => {
  it('opens only the listed ports on a shared host, Seerr included', () => {
    const urls = { sonarr: 'http://192.0.2.55:8989', radarr: 'http://192.0.2.55:7878', jellyfin: 'http://192.0.2.55:8096', sabnzbd: 'http://192.0.2.55:8080', seerr: 'http://192.0.2.55:5055' };
    expect(writesOnFor(new Set(['192.0.2.55:8989', '192.0.2.55:8096']), urls))
      .toEqual({ sonarr: true, radarr: false, jellyfin: true, sabnzbd: false, helper: false, seerr: false, prowlarr: false });
    expect(writesOnFor(new Set(['192.0.2.55:5055']), urls).seerr).toBe(true);
    expect(writesOnFor(new Set(['192.0.2.55:5055']), { ...urls, seerr: null }).seerr).toBe(false);
  });

  it('Prowlarr (phase 8c) is on only with its own host:port', () => {
    const urls = { sonarr: 'http://192.0.2.55:8989', radarr: 'http://192.0.2.55:7878', jellyfin: null, sabnzbd: null, prowlarr: 'http://192.0.2.55:9696' };
    expect(writesOnFor(new Set(['192.0.2.55:8989']), urls).prowlarr).toBe(false);
    expect(writesOnFor(new Set(['192.0.2.55:9696']), urls).prowlarr).toBe(true);
    expect(writesOnFor(new Set(['192.0.2.55:9696']), { ...urls, prowlarr: null }).prowlarr).toBe(false);
  });
});
