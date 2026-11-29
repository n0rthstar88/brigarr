/** Phase 7a: the update center (admin ↔ updater on the media host). */

export type Health = 'healthy' | 'unhealthy' | 'starting' | 'none' | 'exited';

export interface ServiceStatus {
  service: string; image: string; tag: string; digest: string | null; versionLabel: string | null; appVersion: string | null;
  health: Health; createdAt: string; configBytes: number | null; pinned: boolean; refused: string | null;
}
export interface RegistryCheck { service: string; remoteDigest: string | null; remoteAppVersion: string | null; error: string | null }

export type StepName = 'checks' | 'record' | 'pull' | 'stop' | 'backup' | 'recreate' | 'health' | 'rollback' | 'done';
export interface JobStep { name: StepName; state: 'running' | 'ok' | 'failed' | 'skipped'; at: string; note?: string }
export type JobState = 'running' | 'updated' | 'up-to-date' | 'rolled-back' | 'needs-you' | 'refused' | 'interrupted';
export interface UpdateJob {
  id: string; service: string; kind: 'update' | 'rollback'; dryRun: boolean; state: JobState; steps: JobStep[];
  oldDigest: string | null; newDigest: string | null; oldVersion: string | null; newVersion: string | null; backup: string | null;
  startedAt: string; endedAt: string | null; error: string | null;
}

export interface GitHubRelease { tag: string; version: string | null; name: string; publishedAt: string; notes: string; url: string }

export type RowState = 'up-to-date' | 'update' | 'rebuild' | 'released-not-ready' | 'pinned' | 'unknown' | 'refused';
export interface AppUpdateRow {
  service: string; label: string; running: string | null; state: RowState; newVersion: string | null;
  releases: GitHubRelease[]; notesError: string | null; lastJob: UpdateJob | null; configBytes: number | null; health: Health | null; refused: string | null;
}
export interface UpdatesView {
  configured: boolean; dryRun: boolean; checkedAt: string | null; error: string | null; freeBytes: number | null; rows: AppUpdateRow[];
  running: UpdateJob | null; brigarr: { running: string; newest: GitHubRelease | null } | null;
}

/** Leading dotted number of a label ("Linuxserver.io version:- 4.0.16.2944-ls290 …" → "4.0.16.2944"). */
export function appVersionOf(label: string | null): string | null {
  if (!label) return null;
  const after = label.includes('version:-') ? label.slice(label.indexOf('version:-') + 9) : label;
  const m = /(\d+(?:\.\d+)+)/.exec(after.trim().replace(/^v/i, ''));
  return m ? m[1]! : null;
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

export function versionOfTag(tag: string): string | null {
  const m = /^v?(\d+(?:\.\d+)+)/i.exec(tag.trim());
  return m ? m[1]! : null;
}

export const GITHUB_REPOS: Record<string, string> = {
  jellyfin: 'jellyfin/jellyfin', sonarr: 'Sonarr/Sonarr', radarr: 'Radarr/Radarr', prowlarr: 'Prowlarr/Prowlarr',
  sabnzbd: 'sabnzbd/sabnzbd', bazarr: 'morpheus65535/bazarr', aura: 'mediux-team/aura', metube: 'alexta69/metube',
  jellyseerr: 'seerr-team/seerr',
};

export const UPDATE_LABELS: Record<string, string> = {
  jellyfin: 'Jellyfin', sonarr: 'Sonarr', radarr: 'Radarr', prowlarr: 'Prowlarr', sabnzbd: 'SABnzbd', bazarr: 'Bazarr',
  aura: 'Aura', metube: 'MeTube', jellyseerr: 'Seerr', fakeapp: 'Test app',
};
export const labelOf = (service: string): string => UPDATE_LABELS[service] ?? service;
