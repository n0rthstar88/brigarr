import { z } from 'zod';

export const ChangeAction = z.enum([
  'add-root', 'remove-root', 'add-library', 'add-library-path', 'remove-library', 'scan-libraries',
  'create-format', 'update-format', 'create-profile', 'update-profile', 'assign-profile',
  'create-tag', 'set-tags', 'jellyfin-tags',
  'seerr-folders',
  'indexer-add', 'indexer-update', 'indexer-remove', 'indexer-enable', 'server-save', 'server-remove',
]);
export type ChangeAction = z.infer<typeof ChangeAction>;

/** Creating folders, mounts and compose edits are manual steps, never Changes. */
export const ChangeTarget = z.enum(['sonarr', 'radarr', 'jellyfin', 'seerr', 'prowlarr', 'sabnzbd']);
export type ChangeTarget = z.infer<typeof ChangeTarget>;

export const Change = z.object({
  /** Stable for the same change, e.g. radarr:add-root:/data3/Media-Server/Anime Movies */
  id: z.string(),
  target: ChangeTarget,
  action: ChangeAction,
  /** Plain English, shown as is. */
  summary: z.string(),
  /** What the executor needs. */
  detail: z.record(z.unknown()),
  /** Plain sentence, or null when the change can run. */
  blockedBy: z.string().nullable(),
});
export type Change = z.infer<typeof Change>;

export const PlanKind = z.enum(['folders', 'quality', 'tags', 'indexers', 'providers']);
export type PlanKind = z.infer<typeof PlanKind>;

export const ChangePlan = z.object({
  kind: PlanKind,
  changes: z.array(Change),
  manualSteps: z.array(z.string()),
  notes: z.array(z.string()),
  fingerprint: z.string(),
});
export type ChangePlan = z.infer<typeof ChangePlan>;

export const RunStatus = z.enum(['running', 'done', 'failed']);
export type RunStatus = z.infer<typeof RunStatus>;

export const ApplyRun = z.object({
  id: z.number().int(),
  kind: z.union([PlanKind, z.literal('move')]),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  who: z.string(),
  status: RunStatus,
  backups: z.array(z.object({ app: z.enum(['sonarr', 'radarr', 'prowlarr', 'sabnzbd']), name: z.string() })),
  done: z.array(z.string()),
  /** Blocked change ids. */
  skipped: z.array(z.string()),
  failed: z.object({ id: z.string(), message: z.string() }).nullable(),
  /** Runnable changes when the run started; missing on runs from before 0.4.0. */
  total: z.number().int().optional(),
});
export type ApplyRun = z.infer<typeof ApplyRun>;

/** What holds the one-change-at-a-time lock. */
export const LockHolder = z.object({
  kind: z.enum(['apply', 'move', 'downloads', 'problems', 'requests', 'updates']),
  /** apply_runs.id or move_batches.id; null for the instant before the row exists. */
  id: z.number().int().nullable(),
  /** PlanKind for an apply, null for a move or the downloads release worker. */
  planKind: PlanKind.nullable(),
  label: z.string(),
});
export type LockHolder = z.infer<typeof LockHolder>;

export const LockState = z.object({ running: LockHolder.extend({ step: z.string().nullable() }).nullable() });
export type LockState = z.infer<typeof LockState>;

/** The one sentence every planner uses for a change it can't make because writes are off. */
export const WRITES_OFF = 'Writes are off for this right now (WRITE_HOSTS or WRITES_STAGE).';

export const ApplyBody = z.object({
  fingerprint: z.string().length(64),
  options: z.object({ assignProfile: z.boolean().default(false) }).default({}),
});
export type ApplyBody = z.infer<typeof ApplyBody>;
