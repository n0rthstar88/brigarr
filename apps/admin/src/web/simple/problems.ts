// Wording for the Problems page. Pure: no I/O. Simple and Advanced show the same facts; Advanced adds raw ids.
import type { Problem, ProblemKind, ProblemRun } from '@brigarr/contracts';

export const KIND_TITLE: Record<ProblemKind, string> = {
  'folder-twice': 'Two entries use the same folder',
  'wrong-type': 'A title in the wrong kind of folder',
  'jellyfin-type': 'Jellyfin shows the wrong title or type',
  duplicate: 'The same title twice',
  'wrong-section': 'Titles in the wrong section',
  'unowned-folder': 'Folders no app knows about',
  'missing-files': 'Files missing',
  metadata: 'Wrong metadata files',
  'quality-drift': 'Quality settings changed',
  'indexer-failing': 'An indexer stopped working',
};

export const KIND_ORDER: ProblemKind[] = Object.keys(KIND_TITLE) as ProblemKind[];

export const CHANGED_TEXT = 'This changed since the check. Brigarr checked it again.';
export const NO_PROBLEMS = 'No problems found ✓';

/** "2 min", "40 s" */
export function duration(run: ProblemRun): string {
  if (!run.finishedAt) return 'still running';
  const s = Math.max(0, Math.round((Date.parse(run.finishedAt) - Date.parse(run.startedAt)) / 1000));
  return s < 60 ? `${s} s` : `${Math.round(s / 60)} min`;
}

/** "Akira.mkv:20400000000" -> "Akira.mkv (20.4 GB)"; anything else unchanged. */
function plainValue(x: string): string {
  const m = /^(.*):(\d+)$/.exec(x);
  return m && !x.startsWith('/') && !/^(sonarr|radarr):/.test(x) ? `${m[1]} (${sizeLine(Number(m[2]))})` : x;
}

/**
 * The evidence as lines a person can read. Simple: every value in plain form (file sizes readable, normalised folder keys
 * left out because the real path is there too). Advanced: every field as `name: value`, raw, plus the subject.
 * Neither leaves a fact out.
 */
export function evidenceLines(p: Problem, simple: boolean): string[] {
  const out: string[] = [];
  const hasPath = typeof p.evidence.path === 'string';
  for (const [k, v] of Object.entries(p.evidence)) {
    const values = Array.isArray(v) ? v.map(String) : v === null || v === undefined ? [] : [typeof v === 'object' ? JSON.stringify(v) : String(v)];
    if (simple) {
      // `folder` is the lower-cased compare key of `path`; when the real path is shown it says nothing more.
      if (k === 'folder' && hasPath) continue;
      for (const x of values) out.push(plainValue(x));
    } else {
      out.push(`${k}: ${values.join(', ')}`);
    }
  }
  if (!simple) out.push(`subject: ${p.subject}`);
  return [...new Set(out)];
}

export function sizeLine(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = bytes / 1000;
  let i = 0;
  while (v >= 1000 && i < units.length - 1) { v /= 1000; i++; }
  return `${v.toFixed(1)} ${units[i]}`;
}
