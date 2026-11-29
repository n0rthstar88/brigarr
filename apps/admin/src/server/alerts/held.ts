import type { BadReason, HeldFile, HeldJob } from '@brigarr/contracts';
import { isApprovable, isHarmlessName } from '../check-rules';
import type { Database } from '../db';
import type { ActionHandler } from '../discord-actions';
import { escapeMd, type AboutRef, type Alert, type AlertSource } from '../discord';
import type { HeldService } from '../held-service';
import type { WriteTarget } from '../writes';
import { createPosted, localParts } from './posted';

/** Phase 7b: held copies waiting for James (buttons), the 18:00 reminder, and bad copies the switch deleted. */

type Held = Pick<HeldService, 'list' | 'decide' | 'autoDelete'>;
type Cls = 'plain' | 'anyway' | 'none';

const REMINDER_HOUR = 18;
const WORDS: Record<BadReason, string> = {
  'other-language': 'no English audio or subtitles', resolution: 'bigger than 1080p', length: 'wrong length', size: 'size looks wrong', sample: 'a sample', junk: 'not video',
};

const openFiles = (j: HeldJob): HeldFile[] => j.files.filter((f) => !isHarmlessName(f.name) && f.decision === 'none');
const cls = (f: HeldFile): Cls => (isApprovable(f, false) ? 'plain' : isApprovable(f, true) ? 'anyway' : 'none');
const fingerprint = (j: HeldJob): string => openFiles(j).map((f) => `${f.path}:${cls(f)}`).sort().join('|');
const reasonsOf = (files: HeldFile[]): string => [...new Set(files.flatMap((f) => f.reasons))].map((r) => WORDS[r]).join(', ');
const autoDeleted = (j: HeldJob, held: Held): boolean => j.reason === 'bad' && j.wouldAutoDelete && held.autoDelete() && j.files.every((f) => f.decision === 'none');

/** Buttons for a job: only when an app tracks it and every open file has the same class. */
function buttonsFor(j: HeldJob): ('held.approve' | 'held.anyway' | 'held.reject')[] | null {
  const files = openFiles(j);
  if (!files.length || j.app === null || j.queueId === null) return null;
  const c = new Set(files.map(cls));
  if (c.size !== 1) return null;
  const only = [...c][0];
  return only === 'plain' ? ['held.approve', 'held.reject'] : only === 'anyway' ? ['held.anyway', 'held.reject'] : null;
}

function why(j: HeldJob): string {
  switch (j.reason) {
    case 'subbed': return 'subtitled, not dubbed';
    case 'not-verified': return 'English audio not confirmed';
    case 'bad': return `failed the check: ${reasonsOf(openFiles(j))}`;
    case 'unknown-title': return 'no title matched';
    default: return 'waiting';
  }
}

export function heldSources(deps: { db: Database; held: Held; adminUrl: string; tz: string; now?: () => Date }): AlertSource[] {
  const posted = createPosted(deps.db);
  const now = deps.now ?? (() => new Date());
  const waiting = (): HeldJob[] => deps.held.list().filter((j) => j.status === 'waiting');

  const heldAlerts = (): Alert[] => waiting()
    .filter((j) => j.reason !== 'unchecked' && j.reason !== 'passed' && !autoDeleted(j, deps.held))
    .map((j) => {
      const n = openFiles(j).length;
      const buttons = buttonsFor(j);
      const content = `⏸️ Held: **${escapeMd(j.title ?? j.name)}** · ${why(j)}\n${escapeMd(j.name)} · ${n} file${n === 1 ? '' : 's'}`
        + (buttons ? '' : `\nOpen Brigarr to decide: ${deps.adminUrl}/held`);
      const about: AboutRef = { type: 'held', id: j.id, fingerprint: fingerprint(j) };
      return { key: `held:${j.id}`, kind: 'held' as const, group: 'held', content, ...(buttons ? { actions: { about, buttons } } : {}) };
    });

  const failedAlerts = (): Alert[] => deps.held.list().filter((j) => autoDeleted(j, deps.held)).map((j) => ({
    key: `failed:${j.id}`, kind: 'download-failed' as const, group: 'download-failed',
    content: `❌ Check failed: **${escapeMd(j.title ?? j.name)}** · ${reasonsOf(j.files)} · deleted, searching again`,
  }));

  /** Keeps only new alerts; on a source's first call, marks everything as old news. */
  const fresh = (name: string, list: () => Alert[]) => (): Alert[] => {
    const all = list();
    if (posted.firstRun(name)) { for (const a of all) posted.mark(a.key); return []; }
    return all.filter((a) => !posted.has(a.key));
  };

  return [
    { kind: 'held', pending: fresh('held', heldAlerts), mark: posted.mark, groupText: (a) => `⏸️ ${a.length} copies held — ${deps.adminUrl}/held` },
    {
      kind: 'held-reminder',
      pending() {
        const { date, hour } = localParts(now(), deps.tz);
        const n = waiting().length;
        const key = `reminder:${date}`;
        if (hour < REMINDER_HOUR || n === 0 || posted.has(key)) return [];
        return [{ key, kind: 'held-reminder', content: `⏸️ ${n} ${n === 1 ? 'copy' : 'copies'} still waiting — ${deps.adminUrl}/held` }];
      },
      mark: posted.mark,
    },
    { kind: 'download-failed', pending: fresh('download-failed', failedAlerts), mark: posted.mark, groupText: (a) => `❌ ${a.length} downloads failed the check and were searched again — ${deps.adminUrl}/downloads` },
  ];
}

export function heldHandlers(held: Held, adminUrl: string): Record<'held.approve' | 'held.anyway' | 'held.reject', ActionHandler> {
  const find = (about: AboutRef): HeldJob | undefined => (about.type === 'held' ? held.list().find((j) => j.id === about.id) : undefined);
  const stillValid = (about: AboutRef): { ok: true } | { ok: false; text: string } => {
    const j = find(about);
    if (!j || j.status !== 'waiting' || about.type !== 'held') return { ok: false, text: 'Already decided in Brigarr.' };
    if (fingerprint(j) !== about.fingerprint) return { ok: false, text: `This copy changed — open Brigarr: ${adminUrl}/held` };
    return { ok: true };
  };
  // Same rule as held-service: the job's app (or SABnzbd for a manual add) plus SABnzbd.
  const needs = (about: AboutRef): WriteTarget[] => [find(about)?.app ?? 'sabnzbd', 'sabnzbd'];
  const paths = (about: AboutRef): string[] => openFiles(find(about)!).map((f) => f.path);
  const send = async (about: AboutRef, who: Parameters<ActionHandler['run']>[1], body: { approve?: string[]; approveAnyway?: string[]; reject?: string[]; blockRelease?: boolean }) => {
    if (about.type !== 'held') throw new Error('not a held copy');
    await held.decide(about.id, { approve: [], approveAnyway: [], reject: [], blockRelease: false, pickMyself: false, ...body }, who);
  };
  return {
    'held.approve': {
      label: 'Approve', style: 'success', stillValid, needs, kind: 'downloads',
      run: async (about, who) => { await send(about, who, { approve: paths(about) }); return '✅ Approved'; },
    },
    'held.anyway': {
      label: 'Approve anyway', style: 'primary', stillValid, needs, kind: 'downloads',
      confirm: (about) => ({ text: `Import it even though it failed the check (${reasonsOf(openFiles(find(about) ?? ({ files: [] } as unknown as HeldJob)))})?`, yes: 'Yes, import it anyway' }),
      run: async (about, who) => { await send(about, who, { approveAnyway: paths(about) }); return '✅ Approved anyway'; },
    },
    'held.reject': {
      label: 'Reject and search again', style: 'danger', stillValid, needs, kind: 'downloads',
      confirm: { text: 'Reject this copy, block the release and search again?', yes: 'Yes, reject' },
      run: async (about, who) => { await send(about, who, { reject: paths(about), blockRelease: true }); return '🗑️ Rejected — searching again'; },
    },
  };
}
