import type { Problem } from '@brigarr/contracts';
import type { Database } from '../db';
import type { ActionHandler } from '../discord-actions';
import { escapeMd, type AlertSource } from '../discord';
import { createPosted } from './posted';

/** Phase 7b: new problems from the problems check, each with "This is fine". */

interface Problems {
  list(filter: 'open' | 'dismissed' | 'all'): Problem[];
  get(id: number): Problem;
  dismiss(id: number, note: string | undefined, who: { sub: string; name: string }): Problem;
}

export function problemsSource(deps: { db: Database; problems: Pick<Problems, 'list'>; adminUrl: string }): AlertSource {
  const posted = createPosted(deps.db);
  return {
    kind: 'problems',
    pending() {
      // Phase 8c: a failing indexer has its own switch ("Indexer failing"), so it is not posted twice.
      const all = deps.problems.list('open').filter((p) => p.kind !== 'indexer-failing').map((p) => ({
        key: `problem:${p.id}`, kind: 'problems' as const, group: 'problems',
        content: `🔎 Problem: **${escapeMd(p.title)}** · ${escapeMd(p.summary)}`,
        actions: { about: { type: 'problem' as const, id: p.id, fingerprint: p.fingerprint }, buttons: ['problem.fine' as const] },
      }));
      if (posted.firstRun('problems')) { for (const a of all) posted.mark(a.key); return []; }
      return all.filter((a) => !posted.has(a.key));
    },
    mark: posted.mark,
    groupText: (a) => `🔎 ${a.length} new problems — ${deps.adminUrl}/problems`,
  };
}

/** Phase 8c: an indexer Prowlarr stopped using (the indexer-failing problem), under the "Indexer failing" switch. */
export function indexersSource(deps: { db: Database; problems: Pick<Problems, 'list'>; adminUrl: string }): AlertSource {
  const posted = createPosted(deps.db);
  // A real path (not #/…): it survives sign-in, then the server opens the tab.
  const where = `${deps.adminUrl}/settings/indexers`;
  return {
    kind: 'indexers',
    pending() {
      const all = deps.problems.list('open').filter((p) => p.kind === 'indexer-failing').map((p) => ({
        // Final review 8c: first_seen is new each time the row reopens, so a repeat failure posts again.
        key: `problem:${p.id}:${p.firstSeen}`, kind: 'indexers' as const, group: 'indexers',
        content: `🔌 Indexer failing: **${escapeMd(p.title)}** · ${escapeMd(p.summary)} — ${where}`,
        actions: { about: { type: 'problem' as const, id: p.id, fingerprint: p.fingerprint }, buttons: ['problem.fine' as const] },
      }));
      if (posted.firstRun('indexers')) { for (const a of all) posted.mark(a.key); return []; }
      return all.filter((a) => !posted.has(a.key));
    },
    mark: posted.mark,
    groupText: (a) => `🔌 ${a.length} indexers failing — ${where}`,
  };
}

export function problemHandlers(problems: Pick<Problems, 'get' | 'dismiss'>): Record<'problem.fine', ActionHandler> {
  return {
    'problem.fine': {
      label: 'This is fine', style: 'secondary',
      stillValid(about) {
        if (about.type !== 'problem') return { ok: false, text: 'This problem changed — open Brigarr.' };
        let p: Problem;
        try { p = problems.get(about.id); } catch { return { ok: false, text: 'Already fixed in Brigarr.' }; }
        if (p.state === 'dismissed') return { ok: false, text: `Already marked fine in Brigarr${p.dismissedBy ? ` by ${escapeMd(p.dismissedBy)}` : ''}.` };
        if (p.state !== 'open') return { ok: false, text: 'Already fixed in Brigarr.' };
        if (p.fingerprint !== about.fingerprint) return { ok: false, text: 'This problem changed — open Brigarr.' };
        return { ok: true };
      },
      run: async (about, who) => {
        if (about.type !== 'problem') throw new Error('not a problem');
        problems.dismiss(about.id, 'via Discord', who);
        return '👍 Marked fine';
      },
    },
  };
}
