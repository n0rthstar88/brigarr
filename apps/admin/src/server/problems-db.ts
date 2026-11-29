import type { Problem, ProblemFinding, ProblemRun, ProblemState } from '@brigarr/contracts';
import type { Database } from './db';

export function migrateProblems(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS problem_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      trigger TEXT NOT NULL,
      json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS problems (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      subject TEXT NOT NULL,
      state TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      dismissed_fingerprint TEXT,
      finding_json TEXT NOT NULL,
      first_seen TEXT NOT NULL,
      last_seen TEXT NOT NULL,
      reopened INTEGER NOT NULL DEFAULT 0,
      dismissed_by TEXT,
      dismiss_note TEXT,
      note TEXT,
      UNIQUE (kind, subject)
    );
    CREATE INDEX IF NOT EXISTS problems_state ON problems (state);
  `);
}

export interface ProblemRow {
  id: number; kind: string; subject: string; state: ProblemState; fingerprint: string; dismissed_fingerprint: string | null;
  finding_json: string; first_seen: string; last_seen: string; reopened: number; dismissed_by: string | null; dismiss_note: string | null; note: string | null;
}

export const toProblem = (r: ProblemRow): Problem => ({
  ...(JSON.parse(r.finding_json) as ProblemFinding),
  id: r.id, state: r.state, fingerprint: r.fingerprint, firstSeen: r.first_seen, lastSeen: r.last_seen, reopened: r.reopened === 1,
  dismissedBy: r.dismissed_by, dismissNote: r.dismiss_note, note: r.note,
});

export const toRun = (r: { id: number; started_at: string; finished_at: string | null; trigger: string; json: string }): ProblemRun => ({
  ...(JSON.parse(r.json) as Pick<ProblemRun, 'counts' | 'skipped'>),
  id: r.id, startedAt: r.started_at, finishedAt: r.finished_at, trigger: r.trigger as ProblemRun['trigger'],
});
