import { ProblemKind, type Problem, type ProblemFinding, type ProblemRun } from '@brigarr/contracts';
import { ConflictError, type Lock } from './apply-service';
import type { AdminSession } from './auth-types';
import { fingerprintOf, runChecks } from './checks';
import { NotFoundError } from './classification-service';
import type { Database } from './db';
import { toProblem, toRun, type ProblemRow } from './problems-db';
import type { Snapshot } from './snapshot';

export interface ProblemsDeps {
  db: Database;
  snapshot: () => Promise<Snapshot>;
  lock: Pick<Lock, 'holder'>;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
}

const WAIT_STEP_MS = 10_000;
const WAIT_LIMIT_MS = 30 * 60_000;
const NIGHTLY_HOUR = 4;
const KIND_ORDER = new Map(ProblemKind.options.map((k, i) => [k, i]));

/** Offset (ms) of `tz` from UTC at instant `t`. */
function offsetAt(t: number, tz: string): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(new Date(t));
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second')) - Math.floor(t / 1000) * 1000;
}

/** The next 04:00 local time in `tz` strictly after `now`. */
export function nextNightly(now: Date, tz: string): Date {
  for (let d = 0; d < 3; d++) {
    const local = new Date(now.getTime() + offsetAt(now.getTime(), tz) + d * 86_400_000);
    const wall = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), NIGHTLY_HOUR, 0, 0);
    let t = wall - offsetAt(wall, tz);
    t = wall - offsetAt(t, tz);
    if (t > now.getTime()) return new Date(t);
  }
  throw new Error('no nightly time found');
}

export function createProblemsService(deps: ProblemsDeps) {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let current: Promise<ProblemRun> | null = null;
  let timer: NodeJS.Timeout | null = null;

  const rowById = db.prepare('SELECT * FROM problems WHERE id = ?');
  const rowBySubject = db.prepare('SELECT * FROM problems WHERE kind = ? AND subject = ?');
  const insertLog = db.prepare('INSERT INTO change_log (at, who_sub, who_name, action, target, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?, ?)');

  function get(id: number): Problem {
    const r = rowById.get(id) as ProblemRow | undefined;
    if (!r) throw new NotFoundError('problem not found');
    return toProblem(r);
  }

  function upsert(f: ProblemFinding, at: string): void {
    const fp = fingerprintOf(f);
    const json = JSON.stringify(f);
    const r = rowBySubject.get(f.kind, f.subject) as ProblemRow | undefined;
    if (!r) {
      db.prepare('INSERT INTO problems (kind, subject, state, fingerprint, finding_json, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(f.kind, f.subject, 'open', fp, json, at, at);
      return;
    }
    if (r.state === 'dismissed' && r.dismissed_fingerprint === fp) {
      db.prepare('UPDATE problems SET fingerprint = ?, finding_json = ?, last_seen = ? WHERE id = ?').run(fp, json, at, r.id);
    } else if (r.state === 'dismissed') {
      db.prepare("UPDATE problems SET state = 'open', reopened = 1, fingerprint = ?, finding_json = ?, last_seen = ?, dismissed_fingerprint = NULL WHERE id = ?")
        .run(fp, json, at, r.id);
    } else if (r.state === 'open') {
      db.prepare('UPDATE problems SET fingerprint = ?, finding_json = ?, last_seen = ? WHERE id = ?').run(fp, json, at, r.id);
    } else {
      // Back after fixed or gone: a fresh problem in the same place.
      db.prepare("UPDATE problems SET state = 'open', reopened = 0, fingerprint = ?, finding_json = ?, first_seen = ?, last_seen = ?, note = NULL, dismissed_fingerprint = NULL, dismissed_by = NULL, dismiss_note = NULL WHERE id = ?")
        .run(fp, json, at, at, r.id);
    }
  }

  async function doRun(trigger: ProblemRun['trigger']): Promise<ProblemRun> {
    const startedAt = now().toISOString();
    for (let waited = 0; deps.lock.holder() !== null; waited += WAIT_STEP_MS) {
      if (waited >= WAIT_LIMIT_MS) return saveRun(startedAt, trigger, {}, [{ check: 'all', why: 'a change was running' }]);
      await sleep(WAIT_STEP_MS);
    }
    const snap = await deps.snapshot();
    const { findings, skipped, ran } = runChecks(snap);
    const counts = record(findings, ran, snap.takenAt);
    return saveRun(startedAt, trigger, counts, skipped);
  }

  /** Stores findings; open/dismissed problems of a kind that ran and wasn't found again go to 'gone'. */
  function record(findings: ProblemFinding[], ran: ProblemKind[], at: string): Record<string, number> {
    const counts: Record<string, number> = {};
    db.transaction(() => {
      const seen = new Set<string>();
      for (const f of findings) {
        upsert(f, at);
        seen.add(`${f.kind}\0${f.subject}`);
        counts[f.kind] = (counts[f.kind] ?? 0) + 1;
      }
      const stale = db.prepare("SELECT id, kind, subject FROM problems WHERE state IN ('open', 'dismissed')").all() as { id: number; kind: ProblemKind; subject: string }[];
      for (const r of stale) {
        if (ran.includes(r.kind) && !seen.has(`${r.kind}\0${r.subject}`)) db.prepare("UPDATE problems SET state = 'gone' WHERE id = ?").run(r.id);
      }
    })();
    return counts;
  }

  /**
   * Final review 8c: indexer health between nightly runs (Prowlarr's pauses start and end within hours). Only the
   * indexer-failing check, from Prowlarr's own status (two GETs, no indexer hits); no run row, no lock (it changes no app).
   * Prowlarr not answering changes nothing.
   */
  async function refreshIndexers(read: () => Promise<NonNullable<Snapshot['indexers']>>): Promise<void> {
    let indexers: Snapshot['indexers'];
    try { indexers = await read(); } catch { return; }
    const takenAt = now().toISOString();
    const snap: Snapshot = { takenAt, items: [], disk: [], roots: [], unreadable: [], jellyfin: null, classifications: new Map(), quality: null, indexers, failed: [] };
    const { findings, ran } = runChecks(snap, 'indexer-failing');
    record(findings, ran, takenAt);
  }

  function saveRun(startedAt: string, trigger: ProblemRun['trigger'], counts: Record<string, number>, skipped: ProblemRun['skipped']): ProblemRun {
    const finishedAt = now().toISOString();
    const r = db.prepare('INSERT INTO problem_runs (started_at, finished_at, trigger, json) VALUES (?, ?, ?, ?)')
      .run(startedAt, finishedAt, trigger, JSON.stringify({ counts, skipped }));
    return { id: Number(r.lastInsertRowid), startedAt, finishedAt, trigger, counts, skipped };
  }

  /** Starts a run, or answers the one already going. */
  function run(trigger: ProblemRun['trigger']): Promise<ProblemRun> {
    if (!current) current = doRun(trigger).finally(() => { current = null; });
    return current;
  }

  function latestRun(): ProblemRun | null {
    const r = db.prepare('SELECT * FROM problem_runs ORDER BY id DESC LIMIT 1').get() as Parameters<typeof toRun>[0] | undefined;
    return r ? toRun(r) : null;
  }

  function list(filter: 'open' | 'dismissed' | 'all'): Problem[] {
    const rows = (filter === 'all'
      ? db.prepare('SELECT * FROM problems').all()
      : db.prepare('SELECT * FROM problems WHERE state = ?').all(filter)) as ProblemRow[];
    return rows.map(toProblem).sort((a, b) => (KIND_ORDER.get(a.kind)! - KIND_ORDER.get(b.kind)!) || (a.subject < b.subject ? -1 : 1));
  }

  const openCount = (): number => (db.prepare("SELECT COUNT(*) AS n FROM problems WHERE state = 'open'").get() as { n: number }).n;

  function log(who: AdminSession, action: string, p: Problem, after: unknown): void {
    insertLog.run(now().toISOString(), who.sub, who.name, action, `${p.kind} ${p.subject}`, JSON.stringify({ state: p.state }), JSON.stringify(after));
  }

  function dismiss(id: number, note: string | undefined, who: AdminSession): Problem {
    const p = get(id);
    if (p.state !== 'open') throw new ConflictError('Only an open problem can be marked fine.');
    db.prepare("UPDATE problems SET state = 'dismissed', dismissed_fingerprint = fingerprint, dismissed_by = ?, dismiss_note = ?, reopened = 0 WHERE id = ?")
      .run(who.name, note ?? null, id);
    log(who, 'problems.dismiss', p, { state: 'dismissed', note: note ?? null });
    return get(id);
  }

  function undismiss(id: number, who: AdminSession): Problem {
    const p = get(id);
    if (p.state !== 'dismissed') throw new ConflictError('That problem is not marked fine.');
    db.prepare("UPDATE problems SET state = 'open', dismissed_fingerprint = NULL, dismissed_by = NULL, dismiss_note = NULL WHERE id = ?").run(id);
    log(who, 'problems.undismiss', p, { state: 'open' });
    return get(id);
  }

  /** A fresh look at one problem: its finding now (null when it's gone), or why its check couldn't run. */
  async function recheck(id: number): Promise<{ finding: ProblemFinding | null; fingerprint: string | null; skipped: string | null }> {
    const p = get(id);
    const r = runChecks(await deps.snapshot(), p.kind);
    if (r.skipped.length) return { finding: null, fingerprint: null, skipped: r.skipped[0]!.why };
    const f = r.findings.find((x) => x.subject === p.subject) ?? null;
    return { finding: f, fingerprint: f ? fingerprintOf(f) : null, skipped: null };
  }

  /** After a fix: gone = fixed; still there = open, with the fresh finding and a note. */
  function afterFix(id: number, fresh: ProblemFinding | null, note?: string): Problem {
    const at = now().toISOString();
    if (!fresh) db.prepare("UPDATE problems SET state = 'fixed', note = NULL, last_seen = ? WHERE id = ?").run(at, id);
    else db.prepare("UPDATE problems SET state = 'open', fingerprint = ?, finding_json = ?, last_seen = ?, note = ? WHERE id = ?")
      .run(fingerprintOf(fresh), JSON.stringify(fresh), at, note ?? null, id);
    return get(id);
  }

  /** It went away by itself (found gone on a re-check before any fix): gone, not fixed. */
  function vanished(id: number): Problem {
    db.prepare("UPDATE problems SET state = 'gone', last_seen = ? WHERE id = ?").run(now().toISOString(), id);
    return get(id);
  }

  async function runIfStale(maxAgeMs: number): Promise<void> {
    const last = latestRun();
    if (last?.finishedAt && now().getTime() - Date.parse(last.finishedAt) < maxAgeMs) return;
    await run('startup');
  }

  function scheduleNightly(tz: string, onError: (e: unknown) => void = () => {}): Date {
    if (timer) clearTimeout(timer);
    const at = nextNightly(now(), tz);
    timer = setTimeout(() => {
      run('nightly').catch(onError).finally(() => scheduleNightly(tz, onError));
    }, at.getTime() - now().getTime());
    timer.unref();
    return at;
  }

  return { refreshIndexers, run, running: () => current !== null, latestRun, list, get, openCount, dismiss, undismiss, recheck, afterFix, vanished, runIfStale, scheduleNightly };
}

export type ProblemsService = ReturnType<typeof createProblemsService>;
