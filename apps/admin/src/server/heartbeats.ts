import type { StatusPart } from '@brigarr/contracts';

/** Phase 7c: each background job beats after every run; late = not running (a failed run still beats). */
export function createHeartbeats(o: { now?: () => number; startedAt?: number } = {}) {
  const now = o.now ?? Date.now;
  const started = o.startedAt ?? now();
  const jobs = new Map<string, { warnMs: number; critMs: number; last: number | null }>();
  const age = (ms: number): string => (ms < 120 * 60_000 ? `${Math.floor(ms / 60_000)} min` : `${Math.floor(ms / 3_600_000)} h`);
  return {
    register(name: string, everyMs: number, opt: { warnMs?: number; critMs?: number } = {}): void {
      jobs.set(name, { warnMs: opt.warnMs ?? 3 * everyMs, critMs: opt.critMs ?? 6 * everyMs, last: null });
    },
    beat(name: string, at: number = now()): void {
      const j = jobs.get(name);
      if (j && (j.last === null || at > j.last)) j.last = at;
    },
    parts(): Record<string, StatusPart> {
      let worst: StatusPart | null = null;
      let worstRank = 0;
      for (const [name, j] of jobs) {
        const ms = now() - (j.last ?? started);
        const rank = ms > j.critMs ? 2 : ms > j.warnMs ? 1 : 0;
        if (rank > worstRank) { worstRank = rank; worst = { state: rank === 2 ? 'crit' : 'warn', text: `${name} hasn't run for ${age(ms)}` }; }
      }
      return { jobs: worst ?? { state: 'ok', text: `jobs ok (${jobs.size})` } };
    },
  };
}
export type Heartbeats = ReturnType<typeof createHeartbeats>;
