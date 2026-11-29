import { describe, expect, it } from 'vitest';
import { createHeartbeats } from '../src/server/heartbeats';

const MIN = 60_000;
describe('heartbeats', () => {
  it('fresh start is ok, not late', () => {
    let t = 0;
    const h = createHeartbeats({ now: () => t, startedAt: 0 });
    h.register('library refresh', 15 * MIN);
    t = 40 * MIN;
    expect(h.parts()).toEqual({ jobs: { state: 'ok', text: 'jobs ok (1)' } });
    t = 46 * MIN;
    expect(h.parts()).toEqual({ jobs: { state: 'warn', text: "library refresh hasn't run for 46 min" } });
    t = 91 * MIN;
    expect(h.parts().jobs!.state).toBe('crit');
  });
  it('beat resets lateness', () => {
    let t = 0;
    const h = createHeartbeats({ now: () => t, startedAt: 0 });
    h.register('request tracker', MIN);
    t = 10 * MIN;
    h.beat('request tracker');
    t = 12 * MIN;
    expect(h.parts().jobs).toEqual({ state: 'ok', text: 'jobs ok (1)' });
  });
  it('custom warn/crit for the nightly problems check (26 h / 50 h); worst job first', () => {
    let t = 0;
    const h = createHeartbeats({ now: () => t, startedAt: 0 });
    h.register('problems check', 24 * 60 * MIN, { warnMs: 26 * 60 * MIN, critMs: 50 * 60 * MIN });
    h.register('app check', MIN);
    h.beat('app check');
    t = 27 * 60 * MIN;
    h.beat('app check');
    expect(h.parts().jobs).toEqual({ state: 'warn', text: "problems check hasn't run for 27 h" });
    t = 51 * 60 * MIN;
    h.beat('app check');
    expect(h.parts().jobs!.state).toBe('crit');
  });
});
