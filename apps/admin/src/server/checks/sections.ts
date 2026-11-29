import { SAME_PLACE, type ProblemFinding } from '@brigarr/contracts';
import { finding, label, titleSubject, type Index } from './common';

/**
 * Titles in a section their classification disagrees with. Those the phase 3 backfill will move are one summary line
 * (the Moves page already lists and fixes them); a title the backfill can't take (no known drive) is its own problem.
 */
export function wrongSection(ix: Index): ProblemFinding[] {
  const out: ProblemFinding[] = [];
  let waiting = 0;
  for (const item of ix.s.items) {
    const cls = ix.s.classifications.get(item.key);
    if (!cls || cls.section === null) continue;
    if (item.drive) {
      // Same rule as backfillPlan (move-plan.ts).
      if (SAME_PLACE[item.section] !== cls.section) waiting++;
      continue;
    }
    out.push(finding({
      kind: 'wrong-section', subject: titleSubject(item), title: item.title,
      summary: 'In a folder Brigarr doesn\'t manage',
      why: `${label(item)} belongs in ${cls.section}, but its folder ${item.path} is not on any drive in Folders & drives, so Moves can't take it.`,
      evidence: { entry: item.key, path: item.path, section: cls.section },
      fixes: [],
      manualSteps: [`Move it in ${item.source === 'sonarr' ? 'Sonarr' : 'Radarr'} to a section folder on a drive listed in Folders & drives, or add that drive there.`],
    }));
  }
  if (waiting > 0) {
    out.unshift(finding({
      kind: 'wrong-section', subject: 'backfill', title: 'Sorting the library',
      summary: `${waiting} title${waiting === 1 ? '' : 's'} waiting to be sorted — open Moves`,
      why: 'These titles are in a different section from where Brigarr\'s rules put them. The Moves page sorts them in batches.',
      evidence: { titlesLeft: waiting },
      fixes: [],
    }));
  }
  return out;
}
