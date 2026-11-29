import { hostAllowed } from '@brigarr/clients';
export { WRITES_OFF } from '@brigarr/contracts';

export type WriteTarget = 'sonarr' | 'radarr' | 'jellyfin' | 'sabnzbd' | 'helper' | 'seerr' | 'prowlarr';
/** Per app: true when its host (or host:port) is in WRITE_HOSTS (writeFetch would let the write through). `helper`/`seerr`/`prowlarr` missing = off. */
export type WritesOn = Record<Exclude<WriteTarget, 'helper' | 'seerr' | 'prowlarr'>, boolean> & { helper?: boolean; seerr?: boolean; prowlarr?: boolean };

export const ALL_WRITES_ON: WritesOn = { sonarr: true, radarr: true, jellyfin: true, sabnzbd: true, helper: true, seerr: true, prowlarr: true };
export const ALL_WRITES_OFF: WritesOn = { sonarr: false, radarr: false, jellyfin: false, sabnzbd: false, helper: false, seerr: false, prowlarr: false };

/** Same rule as writeFetch: a write goes out only when the URL's host or host:port is allow-listed. No managed Jellyfin, SABnzbd or Seerr = off. */
export function writesOnFor(
  allowedHosts: ReadonlySet<string>,
  urls: { sonarr: string; radarr: string; jellyfin: string | null; sabnzbd: string | null; helper?: string | null; seerr?: string | null; prowlarr?: string | null },
): WritesOn {
  const on = (url: string | null) => url !== null && hostAllowed(allowedHosts, url);
  return {
    sonarr: on(urls.sonarr),
    radarr: on(urls.radarr),
    jellyfin: on(urls.jellyfin),
    sabnzbd: on(urls.sabnzbd),
    helper: on(urls.helper ?? null),
    seerr: on(urls.seerr ?? null),
    prowlarr: on(urls.prowlarr ?? null),
  };
}

/** The write targets that are on, in a fixed order (status page, start-up log). */
export function writesList(w: WritesOn): WriteTarget[] {
  return (['sonarr', 'radarr', 'jellyfin', 'sabnzbd', 'helper', 'seerr', 'prowlarr'] as const).filter((t) => w[t] === true);
}
