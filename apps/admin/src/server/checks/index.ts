import type { ProblemFinding, ProblemKind, ProblemRun } from '@brigarr/contracts';
import { fingerprint } from '../fingerprint';
import type { Snapshot, SnapshotSource } from '../snapshot';
import { buildIndex, finding, type Index } from './common';
import { duplicates } from './duplicates';
import { folderTwice, wrongType } from './folders';
import { jellyfinType } from './jellyfin';
import { wrongMetadata } from './metadata';
import { missingFiles, unownedFolders } from './presence';
import { indexerFailing } from './indexer-health';
import { wrongSection } from './sections';

function qualityDrift(ix: Index): ProblemFinding[] {
  const q = ix.s.quality;
  if (!q) return [];
  return (['sonarr', 'radarr'] as const)
    .filter((app) => q[app].differences.length > 0)
    .map((app) => finding({
      kind: 'quality-drift', subject: `quality:${app}`, title: `${app === 'sonarr' ? 'Sonarr' : 'Radarr'} quality settings`,
      summary: 'Quality settings were changed outside Brigarr',
      why: `${app === 'sonarr' ? 'Sonarr' : 'Radarr'}'s Brigarr profile or language formats differ from Brigarr's rules.`,
      evidence: { differences: [...q[app].differences].sort() },
      fixes: [{ id: 'apply-quality', label: 'Put Brigarr\'s quality rules back' }],
    }));
}

export interface Check { kind: ProblemKind; needs: SnapshotSource[]; run: (ix: Index) => ProblemFinding[] }

export const CHECKS: Check[] = [
  { kind: 'folder-twice', needs: ['arr', 'disk'], run: folderTwice },
  { kind: 'wrong-type', needs: ['arr', 'disk'], run: wrongType },
  { kind: 'jellyfin-type', needs: ['arr', 'jellyfin', 'disk'], run: jellyfinType },
  { kind: 'duplicate', needs: ['arr', 'disk'], run: duplicates },
  { kind: 'wrong-section', needs: ['arr'], run: wrongSection },
  { kind: 'unowned-folder', needs: ['arr', 'disk'], run: unownedFolders },
  { kind: 'missing-files', needs: ['arr', 'disk'], run: missingFiles },
  { kind: 'metadata', needs: ['arr', 'disk'], run: wrongMetadata },
  { kind: 'quality-drift', needs: ['quality'], run: qualityDrift },
  { kind: 'indexer-failing', needs: ['prowlarr'], run: indexerFailing },
];

/** Runs every check whose sources were read; the others are named in `skipped` (their old problems are kept). */
export function runChecks(s: Snapshot, only?: ProblemKind): { findings: ProblemFinding[]; skipped: ProblemRun['skipped']; ran: ProblemKind[] } {
  const ix = buildIndex(s);
  const findings: ProblemFinding[] = [];
  const skipped: ProblemRun['skipped'] = [];
  const ran: ProblemKind[] = [];
  for (const c of CHECKS) {
    if (only && c.kind !== only) continue;
    const failed = s.failed.find((f) => c.needs.includes(f.source));
    if (failed) {
      skipped.push({ check: c.kind, why: failed.why });
      continue;
    }
    findings.push(...c.run(ix));
    ran.push(c.kind);
  }
  return { findings, skipped, ran };
}

/** Over identity facts only (each check keeps ids, times and display text out of `evidence`). */
export function fingerprintOf(f: Pick<ProblemFinding, 'kind' | 'subject' | 'evidence'>): string {
  return fingerprint({ kind: f.kind, subject: f.subject, evidence: f.evidence });
}
