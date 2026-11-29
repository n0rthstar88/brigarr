import { describe, expect, it } from 'vitest';
import { stageAllows, writesForKind, type WriteKind, type WriteStage } from '../src/server/stages';
import { ALL_WRITES_OFF, ALL_WRITES_ON } from '../src/server/writes';

const KINDS: WriteKind[] = ['setup', 'moves', 'downloads', 'fixes', 'requests'];
const OPEN: Record<WriteStage, WriteKind[]> = {
  off: [],
  setup: ['setup'],
  moves: ['setup', 'moves'],
  all: ['setup', 'moves', 'downloads', 'fixes', 'requests'],
};

describe('stageAllows (phase 8b)', () => {
  for (const stage of ['off', 'setup', 'moves', 'all'] as WriteStage[]) {
    it(`stage ${stage} opens exactly ${OPEN[stage].join(', ') || 'nothing'}`, () => {
      expect(KINDS.filter((k) => stageAllows(stage, k))).toEqual(OPEN[stage]);
    });
  }
});

describe('writesForKind (phase 8b)', () => {
  it('a kind outside the stage sees every write off, even with all writes on', () => {
    expect(writesForKind(ALL_WRITES_ON, 'setup', 'moves')).toEqual(ALL_WRITES_OFF);
    expect(writesForKind(ALL_WRITES_ON, 'moves', 'requests')).toEqual(ALL_WRITES_OFF);
    expect(writesForKind(ALL_WRITES_ON, 'off', 'setup')).toEqual(ALL_WRITES_OFF);
  });
  it('a kind inside the stage sees the per-app switch as is', () => {
    const on = { ...ALL_WRITES_OFF, sonarr: true, seerr: true };
    expect(writesForKind(on, 'setup', 'setup')).toEqual(on);
    expect(writesForKind(on, 'all', 'downloads')).toEqual(on);
  });
});
