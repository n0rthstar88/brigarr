import type { ProblemFinding } from '@brigarr/contracts';
import { finding, type Index } from './common';

/**
 * Phase 8c: an enabled indexer that Prowlarr has paused after failures (`indexerstatus.disabledTill`). Read from Prowlarr's
 * own status only: Brigarr never tests indexers on a schedule (they cap daily API hits). One turned off by hand is not a problem.
 */
export function indexerFailing(ix: Index): ProblemFinding[] {
  const s = ix.s.indexers;
  if (!s) return [];
  return s.list
    .filter((i) => i.enabled)
    .flatMap((i) => {
      const h = s.health.find((x) => x.indexerId === i.id);
      if (!h?.disabledTill) return [];
      const since = h.mostRecentFailure ? ` Its last failure was at ${h.mostRecentFailure};` : '';
      return [finding({
        kind: 'indexer-failing', subject: `indexer:${i.id}`, title: i.name,
        summary: 'Prowlarr has stopped using this indexer',
        why: `Prowlarr paused ${i.name} after failed searches.${since} it tries again after ${h.disabledTill}. A new API key or URL usually fixes it.`,
        evidence: {},
        fixes: [],
        manualSteps: ['Open Settings → Indexers, press Fix on it, then Test and Save.'],
        link: { label: 'Fix it in Settings → Indexers', href: '#/settings/indexers' },
      })];
    });
}
