import { z } from 'zod';

/** Phase 7b: the kinds of Discord alerts, each with its own on/off switch. */
export const AlertKind = z.enum(['requests', 'invites', 'updates', 'held', 'held-reminder', 'download-failed', 'problems', 'review', 'drives', 'apps-down', 'batches', 'indexers']);
export type AlertKind = z.infer<typeof AlertKind>;

export const AlertSwitches = z.record(AlertKind, z.boolean());
export type AlertSwitches = z.infer<typeof AlertSwitches>;

export const DiscordStatus = z.object({
  mode: z.enum(['bot', 'webhook', 'off']),
  connected: z.boolean(),
  lastError: z.string().nullable(),
  switches: AlertSwitches,
});
export type DiscordStatus = z.infer<typeof DiscordStatus>;

/** What a button under an alert does. */
export const ActionId = z.enum(['held.approve', 'held.anyway', 'held.reject', 'request.approve', 'request.decline', 'update.one', 'problem.fine']);
export type ActionId = z.infer<typeof ActionId>;
