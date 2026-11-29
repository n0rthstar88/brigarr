import { z } from 'zod';

/** Phase 5: what the problems check can find. Spec 6.1 kind 6 is split into unowned-folder and missing-files. */
export const ProblemKind = z.enum([
  'folder-twice', 'wrong-type', 'jellyfin-type', 'duplicate', 'wrong-section',
  'unowned-folder', 'missing-files', 'metadata', 'quality-drift',
  // Phase 8c: an indexer Prowlarr has stopped using (from its own status, never a test call).
  'indexer-failing',
]);
export type ProblemKind = z.infer<typeof ProblemKind>;

/** Fix buttons. None of them deletes media; "Delete these files…" is its own action. */
export const FixId = z.enum([
  'unlink', 'repoint-new-folder', 'add-to-app', 'jellyfin-clean', 'move', 'pin',
  'link-folder', 'repoint-found', 'rescan', 'remove-metadata', 'apply-quality',
]);
export type FixId = z.infer<typeof FixId>;

const App = z.enum(['sonarr', 'radarr']);

export const ProblemFile = z.object({
  path: z.string(),
  bytes: z.number(),
  app: App.nullable(),
  /** The app entry the file belongs to (its id in `app`). */
  titleId: z.number().int().nullable(),
  fileId: z.number().int().nullable(),
});
export type ProblemFile = z.infer<typeof ProblemFile>;

export const ProblemFix = z.object({
  id: FixId,
  label: z.string(),
  target: z.object({ app: App, id: z.number().int() }).optional(),
});
export type ProblemFix = z.infer<typeof ProblemFix>;

export const ProblemFinding = z.object({
  kind: ProblemKind,
  /** Stable identity: folder:<normalised path>, title:<key>, quality:<app> or backfill. */
  subject: z.string(),
  title: z.string(),
  summary: z.string(),
  why: z.string(),
  /** Only identity facts: the fingerprint is taken over kind, subject and this. */
  evidence: z.record(z.unknown()),
  fixes: z.array(ProblemFix),
  /** [] when "Delete these files…" doesn't apply. */
  deletable: z.array(ProblemFile),
  manualSteps: z.array(z.string()),
  /** Phase 8c: where in Brigarr to fix it, when the fix is a page rather than a button (e.g. Settings → Indexers). */
  link: z.object({ label: z.string(), href: z.string() }).optional(),
});
export type ProblemFinding = z.infer<typeof ProblemFinding>;

export const ProblemState = z.enum(['open', 'dismissed', 'fixed', 'gone']);
export type ProblemState = z.infer<typeof ProblemState>;

export const Problem = ProblemFinding.extend({
  id: z.number().int(),
  state: ProblemState,
  fingerprint: z.string(),
  firstSeen: z.string(),
  lastSeen: z.string(),
  reopened: z.boolean(),
  dismissedBy: z.string().nullable(),
  dismissNote: z.string().nullable(),
  /** Set when a fix ran but the problem was still found afterwards. */
  note: z.string().nullable(),
});
export type Problem = z.infer<typeof Problem>;

export const ProblemRun = z.object({
  id: z.number().int(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  trigger: z.enum(['nightly', 'manual', 'startup']),
  counts: z.record(z.number()),
  skipped: z.array(z.object({ check: ProblemKind.or(z.literal('all')), why: z.string() })),
});
export type ProblemRun = z.infer<typeof ProblemRun>;

export const FixTouch = z.enum(['sonarr', 'radarr', 'jellyfin', 'helper']);
export type FixTouch = z.infer<typeof FixTouch>;

export const FixPreview = z.object({
  problemId: z.number().int(),
  fix: FixId,
  fingerprint: z.string(),
  steps: z.array(z.string()),
  touches: z.array(FixTouch),
  /** add-to-app / link-folder: the lookup hits James picks from (targetIndex). */
  choices: z.array(z.string()).optional(),
});
export type FixPreview = z.infer<typeof FixPreview>;

export const DeletePreview = z.object({
  problemId: z.number().int(),
  fingerprint: z.string(),
  files: z.array(ProblemFile),
  totalBytes: z.number(),
  /** What James types to confirm: formatBytes(totalBytes). */
  totalText: z.string(),
  warning: z.string(),
});
export type DeletePreview = z.infer<typeof DeletePreview>;

export const FixRequest = z.object({
  fix: FixId,
  fingerprint: z.string().min(1).max(128),
  /** Which of the problem's fixes with this id (e.g. which entry to unlink). */
  targetIndex: z.number().int().min(0).max(50).optional(),
  /** add-to-app / link-folder: which lookup hit from the preview's choices. */
  choice: z.number().int().min(0).max(50).optional(),
  /** Required for move: phase 3's "where is the file backup" answer. */
  snapshotNote: z.string().max(200).optional(),
});
export type FixRequest = z.infer<typeof FixRequest>;

export const DismissRequest = z.object({ note: z.string().max(500).optional() });
export type DismissRequest = z.infer<typeof DismissRequest>;

export const DeleteRequest = z.object({
  fingerprint: z.string().min(1).max(128),
  confirm: z.string().max(64),
});
export type DeleteRequest = z.infer<typeof DeleteRequest>;
