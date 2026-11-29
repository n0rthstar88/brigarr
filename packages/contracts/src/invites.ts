import { z } from 'zod';

/** Phase 6d: invites (admin) and joining (guest). */

export const InviteKind = z.enum(['regular', 'kid']);
export type InviteKind = z.infer<typeof InviteKind>;

export const INVITE_DAYS = [1, 3, 7, 14, 30] as const;
export const INVITE_USES = [1, 2, 5, 10] as const;

export const NewInviteBody = z.object({
  kind: InviteKind,
  note: z.string().trim().max(60).default(''),
  days: z.union([z.literal(1), z.literal(3), z.literal(7), z.literal(14), z.literal(30)]).default(7),
  uses: z.union([z.literal(1), z.literal(2), z.literal(5), z.literal(10)]).default(1),
}).strict();
export type NewInviteBody = z.infer<typeof NewInviteBody>;

export type InviteStatus = 'open' | 'used-up' | 'expired' | 'revoked';
export interface InviteRow {
  id: number; kind: InviteKind; note: string; createdAt: string; expiresAt: string; usesLeft: number; usedBy: string[]; status: InviteStatus;
}
export interface NewInviteAnswer { invite: InviteRow; link: string }
export interface InvitesAnswer { mode: 'off' | 'test' | 'on'; invites: InviteRow[] }

export const JoinBody = z.object({
  code: z.string().min(20).max(100),
  username: z.string().max(64),
  password: z.string().max(256),
}).strict();
export type JoinBody = z.infer<typeof JoinBody>;

export const INVALID_INVITE = "This invite isn't valid anymore. Ask the person who sent it for a new one.";
export const NAME_TAKEN = 'That name is taken, pick another.';

/** The error to show, or null when the username is fine. */
export function checkUsername(u: string): string | null {
  if (u.length < 3 || u.length > 32) return 'Usernames are 3 to 32 characters.';
  if (!/^[A-Za-z0-9._-]+$/.test(u)) return 'Use only letters, numbers, dots, dashes and underscores.';
  return null;
}

export function checkPassword(p: string, username: string): string | null {
  if (p.length < 8) return 'Passwords need at least 8 characters.';
  if (p.toLowerCase() === username.toLowerCase()) return "The password can't be the same as the username.";
  return null;
}

export interface GuideInfo { ownerName: string; houseRules: string; kind: InviteKind }
