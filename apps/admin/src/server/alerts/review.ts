import type { Database } from '../db';
import type { AlertSource } from '../discord';
import { createState } from './posted';

/** Phase 7b: the Review list grew. The first look sets the baseline; a smaller count lowers it quietly. */
export function reviewSource(deps: { db: Database; count: () => number; adminUrl: string }): AlertSource {
  const state = createState(deps.db);
  return {
    kind: 'review',
    pending() {
      const n = deps.count();
      const last = state.get<number>('review.last');
      if (last === undefined || n < last) { state.set('review.last', n); return []; }
      if (n === last) return [];
      return [{ key: `review:${n}`, kind: 'review', content: `📋 ${n - last} new on Review — ${deps.adminUrl}/review` }];
    },
    mark(key) { state.set('review.last', Number(key.split(':')[1])); },
  };
}
