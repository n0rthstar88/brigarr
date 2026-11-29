import { z } from 'zod';
import { ApplyRun } from './changes';
import { Drive, TargetSection } from './library';

export const MoveRequest = z
  .object({
    keys: z.array(z.string().max(40)).min(1).max(200),
    section: TargetSection.optional(),
    drive: Drive.optional(),
    allowCrossDrive: z.boolean().default(false),
  })
  .refine((r) => r.section !== undefined || r.drive !== undefined, { message: 'Choose a section or a drive' });
export type MoveRequest = z.infer<typeof MoveRequest>;

export const MovePlanRow = z.object({
  key: z.string(),
  title: z.string(),
  kind: z.enum(['movie', 'show']),
  fromPath: z.string(),
  toRoot: z.string().nullable(),
  toPath: z.string().nullable(),
  crossDrive: z.boolean(),
  sizeOnDisk: z.number(),
  blocked: z.string().nullable(),
  warning: z.string().nullable(),
});
export type MovePlanRow = z.infer<typeof MovePlanRow>;

export const MovePlan = z.object({
  rows: z.array(MovePlanRow),
  movable: z.number().int(),
  blocked: z.number().int(),
  totalBytes: z.number(),
  fingerprint: z.string(),
});
export type MovePlan = z.infer<typeof MovePlan>;

export const BatchStepName = z.enum(['backup', 'save-watch', 'move', 'rescan', 'restore', 'verify']);
export type BatchStepName = z.infer<typeof BatchStepName>;

export const BatchStep = z.object({
  name: BatchStepName,
  status: z.enum(['pending', 'running', 'ok', 'failed']),
  message: z.string().nullable(),
  at: z.string().nullable(),
});
export type BatchStep = z.infer<typeof BatchStep>;

export const MoveBatch = z.object({
  id: z.number().int(),
  createdAt: z.string(),
  who: z.string(),
  mode: z.enum(['manual', 'backfill']),
  keys: z.array(z.string()),
  titles: z.array(z.string()),
  status: z.enum(['running', 'done', 'failed', 'stopped']),
  steps: z.array(BatchStep),
  backups: ApplyRun.shape.backups,
  snapshotNote: z.string(),
  watch: z
    .object({
      saved: z.number().int(),
      restored: z.number().int(),
      users: z.number().int(),
      /** Titles. */
      missing: z.array(z.string()),
    })
    .nullable(),
  acknowledgedBy: z.string().nullable(),
});
export type MoveBatch = z.infer<typeof MoveBatch>;
