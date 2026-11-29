import type { Config } from './config';
import { stageAllows, type WriteKind, type WriteStage } from './stages';
import type { WritesOn, WriteTarget } from './writes';

/**
 * Phase 8c: Settings → Connections (read-only). Each app Brigarr talks to: address, whether a key is set (never the key),
 * reachable now, version, and whether writes are on for it (WRITE_HOSTS and the stage). Keys are changed with
 * `brigarr-secret`, later the setup wizard.
 */

export interface Connection {
  app: string;
  /** scheme://host:port only: never a path (a Discord webhook URL carries its token in the path). */
  address: string | null;
  keySet: boolean;
  reachable: boolean;
  version: string | null;
  writes: 'on' | 'off' | 'read-only';
  offReason: string | null;
}

export type ConnectionsConfig = Pick<Config, 'sonarr' | 'radarr' | 'jellyfin' | 'managedJellyfin' | 'sabnzbd' | 'seerr' | 'prowlarr' | 'helper' | 'tmdb' | 'discord' | 'writesStage'>;

type ProbeName = 'sonarr' | 'radarr' | 'jellyfin' | 'sabnzbd' | 'seerr' | 'prowlarr' | 'helper' | 'tmdb' | 'discord';
/** Each answers with the app's version (null when it has none to give) or throws when it can't be reached. */
export type Probes = Partial<Record<ProbeName, () => Promise<string | null>>>;

/** The first kind of change each app is written for: its writes start at that kind's stage. */
const FIRST_KIND: Partial<Record<WriteTarget, WriteKind>> = {
  // SABnzbd: provider changes are a setup-stage change (8c spec), downloads need all; the providers tab gates the same way.
  sonarr: 'setup', radarr: 'setup', jellyfin: 'setup', prowlarr: 'setup', seerr: 'setup', sabnzbd: 'setup', helper: 'fixes',
};
const FIRST_STAGE_OF: Record<WriteKind, WriteStage> = { setup: 'setup', moves: 'moves', downloads: 'all', fixes: 'all', requests: 'all' };

function origin(url: string): string | null {
  try { return new URL(url).origin; } catch { return null; }
}

async function probe(fn: (() => Promise<string | null>) | undefined, timeoutMs: number): Promise<{ reachable: boolean; version: string | null }> {
  if (!fn) return { reachable: false, version: null };
  let timer: NodeJS.Timeout | undefined;
  try {
    const version = await Promise.race([
      fn(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), timeoutMs); }),
    ]);
    return { reachable: true, version: typeof version === 'string' && version.length <= 40 ? version : null };
  } catch {
    return { reachable: false, version: null };
  } finally {
    clearTimeout(timer);
  }
}

export function createConnections(deps: { config: ConnectionsConfig; writesOn: WritesOn; probes: Probes; timeoutMs?: number }) {
  const { config: c, writesOn } = deps;
  const stage = c.writesStage;
  const timeoutMs = deps.timeoutMs ?? 5000;

  function writes(target: WriteTarget): Pick<Connection, 'writes' | 'offReason'> {
    const kind = FIRST_KIND[target]!;
    if (!stageAllows(stage, kind)) return { writes: 'off', offReason: `off until stage “${FIRST_STAGE_OF[kind]}”` };
    if (writesOn[target] !== true) return { writes: 'off', offReason: `its address is not in WRITE_HOSTS${target === 'sabnzbd' ? ' (the stage files add it at “all”)' : ''}` };
    return { writes: 'on', offReason: null };
  }

  async function one(app: string, name: ProbeName, conf: { url: string; keySet: boolean } | null, w: Pick<Connection, 'writes' | 'offReason'>): Promise<Connection> {
    if (!conf) return { app, address: null, keySet: false, reachable: false, version: null, writes: 'off', offReason: 'not set up' };
    return { app, address: origin(conf.url), keySet: conf.keySet, ...(await probe(deps.probes[name], timeoutMs)), ...w };
  }

  const keyed = (x: { url: string; apiKey: string } | null) => (x ? { url: x.url, keySet: x.apiKey.length > 0 } : null);
  const readOnly = (offReason: string | null = null) => ({ writes: 'read-only' as const, offReason });

  return {
    async list(): Promise<{ apps: Connection[] }> {
      const jf = c.managedJellyfin ?? c.jellyfin;
      const discord = c.discord ? { url: 'https://discord.com', keySet: c.discord.mode === 'bot' ? c.discord.token.length > 0 : true } : null;
      const apps = await Promise.all([
        one('Sonarr', 'sonarr', keyed(c.sonarr), writes('sonarr')),
        one('Radarr', 'radarr', keyed(c.radarr), writes('radarr')),
        one('Jellyfin', 'jellyfin', keyed(jf), c.managedJellyfin ? writes('jellyfin') : readOnly('Brigarr only reads this Jellyfin')),
        one('Prowlarr', 'prowlarr', keyed(c.prowlarr), writes('prowlarr')),
        one('SABnzbd', 'sabnzbd', keyed(c.sabnzbd), writes('sabnzbd')),
        one('Seerr', 'seerr', keyed(c.seerr), writes('seerr')),
        one('Helper', 'helper', c.helper ? { url: c.helper.url, keySet: c.helper.token.length > 0 } : null, writes('helper')),
        one('TMDB', 'tmdb', c.tmdb ? { url: 'https://api.themoviedb.org', keySet: c.tmdb.token.length > 0 } : null, readOnly()),
        one('Discord', 'discord', discord, readOnly()),
      ]);
      return { apps };
    },
  };
}
export type Connections = ReturnType<typeof createConnections>;
