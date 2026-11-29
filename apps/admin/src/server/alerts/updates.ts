import { labelOf, type UpdateJob, type UpdatesView } from '@brigarr/contracts';
import type { ActionHandler } from '../discord-actions';
import type { Alert, AlertSource } from '../discord';

/** Phase 7b: "Updates available" with one Update button per app; job results stay text. */

interface Svc {
  pendingAlerts(): { key: string; content: string; services?: string[] }[];
  markAlerted(key: string): void;
  view(): Pick<UpdatesView, 'rows'>;
  updateAndWait(service: string, who: { sub: string; name: string }): Promise<UpdateJob>;
}

export function updatesSource(svc: Pick<Svc, 'pendingAlerts' | 'markAlerted'>): AlertSource {
  return {
    kind: 'updates',
    pending: () => svc.pendingAlerts().map((a): Alert => ({
      key: a.key, kind: 'updates', content: a.content,
      ...(a.services?.length ? { actions: { about: { type: 'update', services: a.services }, buttons: ['update.one'] } } : {}),
    })),
    mark: svc.markAlerted,
  };
}

export function resultLine(j: UpdateJob): string {
  const label = labelOf(j.service);
  switch (j.state) {
    case 'updated': return j.oldVersion && j.oldVersion === j.newVersion ? `✅ Updated ${label} ${j.newVersion} (new build)` : `✅ Updated ${label} ${j.oldVersion ?? '?'} → ${j.newVersion ?? '?'}`;
    case 'up-to-date': return `${label} was already up to date`;
    case 'rolled-back': return `⚠️ ${label}: update failed — rolled back to ${j.oldVersion ?? 'the old version'}`;
    default: return `🛑 ${label}: ${j.error ?? j.state} — needs you`;
  }
}

export function updateHandlers(svc: Pick<Svc, 'view' | 'updateAndWait'>): Record<'update.one', ActionHandler> {
  return {
    'update.one': {
      label: 'Update', style: 'primary',
      variants: (about) => (about.type === 'update' ? about.services.map((s) => ({ arg: s, label: `Update ${labelOf(s)}` })) : []),
      stillValid: (_about, arg) => {
        const row = svc.view().rows.find((r) => r.service === arg);
        // No rows yet (just restarted) or a check that failed: not stale — run() asks to try again, the button stays.
        if (!row || row.state === 'update' || row.state === 'unknown') return { ok: true };
        if (row.state === 'up-to-date' || row.state === 'rebuild') return { ok: false, text: `${labelOf(arg ?? '')} is already up to date.` };
        return { ok: false, text: `${labelOf(arg ?? '')} can't be updated from here right now — open Brigarr.` };
      },
      run: async (_about, who, input) => {
        const row = svc.view().rows.find((r) => r.service === input.arg);
        if (!row || row.state === 'unknown') throw new Error('Brigarr is still checking for updates — try again in a minute.');
        return resultLine(await svc.updateAndWait(input.arg!, who));
      },
    },
  };
}
