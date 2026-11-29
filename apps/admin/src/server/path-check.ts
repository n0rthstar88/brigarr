/**
 * Setup wizard, step 5 (James: matching paths required): every container must see each media drive at the same path,
 * `/<drive>/Media-Server`. Where one doesn't, say exactly which volume line to add. No path translation.
 */

export type PathViewer = 'sonarr' | 'radarr' | 'jellyfin' | 'sabnzbd' | 'admin' | 'helper';
const LABEL: Record<PathViewer, string> = { sonarr: 'Sonarr', radarr: 'Radarr', jellyfin: 'Jellyfin', sabnzbd: 'SABnzbd', admin: 'Brigarr', helper: 'Brigarr’s helper' };
const SERVICE: Record<PathViewer, string> = { sonarr: 'sonarr', radarr: 'radarr', jellyfin: 'jellyfin', sabnzbd: 'sabnzbd', admin: 'brigarr-admin', helper: 'brigarr-helper' };

export interface PathResult { app: PathViewer; drive: string; ok: boolean; fix: string | null }

export async function checkPaths(drives: string[], views: { app: PathViewer; sees: (path: string) => Promise<boolean> }[]): Promise<PathResult[]> {
  const out: PathResult[] = [];
  for (const v of views) {
    for (const drive of drives) {
      const path = `/${drive}/Media-Server`;
      const n = drive.replace(/^data/, '');
      const line = `  - /path/to/your/media${n}:/${drive}`;
      let ok = false;
      let asked = true;
      try { ok = await v.sees(path); } catch { asked = false; }
      out.push({
        app: v.app, drive, ok,
        fix: ok ? null : asked
          ? `${LABEL[v.app]} can’t see ${path}. Add this under ${SERVICE[v.app]}’s volumes: in its compose file, then restart it:\n${line}`
          : `${LABEL[v.app]} couldn’t be asked about ${path}. Check it’s running, then check again.`,
      });
    }
  }
  return out;
}
