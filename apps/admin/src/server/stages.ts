import { ALL_WRITES_OFF, type WritesOn } from './writes';

/** Phase 8b: how far production's writes are switched on. Stages are cumulative; stepping back undoes nothing. */
export type WriteStage = 'off' | 'setup' | 'moves' | 'all';
/** What a service writes for. Pins and review answers are never gated. */
export type WriteKind = 'setup' | 'moves' | 'downloads' | 'fixes' | 'requests';

export const WRITE_STAGES: readonly WriteStage[] = ['off', 'setup', 'moves', 'all'];

const FIRST_STAGE: Record<WriteKind, WriteStage> = { setup: 'setup', moves: 'moves', downloads: 'all', fixes: 'all', requests: 'all' };

export function stageAllows(stage: WriteStage, kind: WriteKind): boolean {
  return WRITE_STAGES.indexOf(stage) >= WRITE_STAGES.indexOf(FIRST_STAGE[kind]);
}

/** The per-app switch as one kind of service sees it: unchanged inside the stage, every write off outside it. */
export function writesForKind(on: WritesOn, stage: WriteStage, kind: WriteKind): WritesOn {
  return stageAllows(stage, kind) ? on : ALL_WRITES_OFF;
}
