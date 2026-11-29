import {
  ReviewReason, SAME_PLACE, TargetSection, classify, stableId,
  type ChangeLogEntry, type Classification, type ClassificationReport, type ClassifyFacts, type LibraryItem, type Section,
} from '@brigarr/contracts';
import type { AdminSession } from './auth-types';
import type { Database } from './db';
import type { FactsService } from './facts-service';

export class NotFoundError extends Error {
  constructor(message = 'not found') {
    super(message);
    this.name = 'NotFoundError';
  }
}

/** Our own message, safe to show in the browser. */
export class BadRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BadRequestError';
  }
}

/** Fills fields that phase 1 cache rows lack, so an old cached title still classifies. */
function withDefaults(item: LibraryItem): LibraryItem {
  return {
    ...item,
    genres: Array.isArray(item.genres) ? item.genres : [],
    keywords: Array.isArray(item.keywords) ? item.keywords : [],
    seriesType: item.seriesType ?? null,
    network: item.network ?? null,
    runtime: item.runtime ?? null,
    episodeCount: item.episodeCount ?? null,
    audioLanguages: item.audioLanguages ?? null,
  };
}

const MOVIE_SECTIONS = new Set<TargetSection>(['movies', 'anime-movies', 'kids-movies']);
const TARGET = 0.95;

interface Stored {
  item: LibraryItem;
  facts: ClassifyFacts;
}

export interface ClassificationDeps {
  db: Database;
  facts: { gather: FactsService['gather'] };
  now?: () => Date;
}

export function createClassificationService(deps: ClassificationDeps) {
  const db = deps.db;
  const now = deps.now ?? (() => new Date());
  let cache: Map<string, Classification> | null = null;

  function pins(): Map<string, TargetSection> {
    const rows = db.prepare('SELECT stable_id, section FROM pins').all() as Array<{ stable_id: string; section: TargetSection }>;
    return new Map(rows.map((r) => [r.stable_id, r.section]));
  }

  function fits(item: LibraryItem, section: TargetSection): boolean {
    return MOVIE_SECTIONS.has(section) === (item.kind === 'movie');
  }

  // One run at a time: a second call while one is running gets that run's result.
  let running: Promise<ClassificationReport> | null = null;
  function run(input: LibraryItem[], skippedBefore: number): Promise<ClassificationReport> {
    running ??= runOnce(input, skippedBefore).finally(() => {
      running = null;
    });
    return running;
  }

  async function runOnce(input: LibraryItem[], skippedBefore: number): Promise<ClassificationReport> {
    const items = input.map(withDefaults);
    const { facts, tmdb } = await deps.facts.gather(items);
    let skipped = skippedBefore;
    const pinned = pins();
    const insert = db.prepare('INSERT INTO classifications (key, stable_id, json, facts_json) VALUES (?, ?, ?, ?)');
    const tx = db.transaction(() => {
      db.prepare('DELETE FROM classifications').run();
      for (const item of items) {
        const f = facts.get(item.key) ?? { tmdb: null, audioLanguages: null };
        const pin = pinned.get(stableId(item)) ?? null;
        let c;
        try {
          c = classify(item, f, pin && fits(item, pin) ? pin : null);
        } catch {
          // One title with bad data is skipped and counted, never fails the run.
          skipped++;
          continue;
        }
        insert.run(item.key, c.stableId, JSON.stringify(c), JSON.stringify({ item, facts: f } satisfies Stored));
      }
      db.prepare(
        `INSERT INTO classification_status (id, ran_at, skipped, tmdb_json) VALUES (1, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET ran_at = excluded.ran_at, skipped = excluded.skipped, tmdb_json = excluded.tmdb_json`,
      ).run(now().toISOString(), skipped, JSON.stringify(tmdb));
    });
    tx();
    cache = null;
    return report();
  }

  function all(): Map<string, Classification> {
    if (!cache) {
      const rows = db.prepare('SELECT key, json FROM classifications').all() as Array<{ key: string; json: string }>;
      cache = new Map(rows.map((r) => [r.key, JSON.parse(r.json) as Classification]));
    }
    return cache;
  }

  function report(): ClassificationReport {
    const rows = [...all().values()];
    const status = db.prepare('SELECT ran_at, skipped, tmdb_json FROM classification_status WHERE id = 1').get() as
      | { ran_at: string | null; skipped: number; tmdb_json: string }
      | undefined;
    const bySection = Object.fromEntries(TargetSection.options.map((s) => [s, 0])) as Record<TargetSection, number>;
    const byReason = Object.fromEntries(ReviewReason.options.map((r) => [r, 0])) as Record<ReviewReason, number>;
    const moves = new Map<string, { from: Section; to: TargetSection; count: number }>();
    let needsReview = 0;
    let pinnedCount = 0;
    let corrections = 0;
    for (const c of rows) {
      if (c.pinned) pinnedCount++;
      if (c.pinned && c.review.length === 0 && c.suggested !== c.pinned) corrections++;
      if (c.review.length > 0 && !c.pinned) {
        needsReview++;
        for (const r of c.review) byReason[r]++;
      }
      if (c.section) {
        bySection[c.section]++;
        if (SAME_PLACE[c.current] !== c.section) {
          const k = `${c.current}>${c.section}`;
          const m = moves.get(k) ?? { from: c.current, to: c.section, count: 0 };
          m.count++;
          moves.set(k, m);
        }
      }
    }
    const known = new Set(rows.map((c) => c.stableId));
    const orphanPins = [...pins()]
      .filter(([id]) => !known.has(id))
      .map(([id, section]) => ({ stableId: id, section }))
      .sort((a, b) => (a.stableId < b.stableId ? -1 : 1));
    const total = rows.length;
    const noReview = total - needsReview;
    const noReviewShare = total ? noReview / total : 0;
    return {
      ranAt: status?.ran_at ?? null,
      total,
      noReview,
      needsReview,
      pinned: pinnedCount,
      skipped: status?.skipped ?? 0,
      noReviewShare,
      meetsTarget: total > 0 && noReviewShare >= TARGET,
      bySection,
      byReason,
      moves: [...moves.values()].sort((a, b) => b.count - a.count),
      corrections,
      orphanPins,
      tmdb: status ? (JSON.parse(status.tmdb_json) as ClassificationReport['tmdb']) : { enabled: false, ok: true, message: null },
    };
  }

  function load(key: string): { stored: Stored; current: Classification } {
    const row = db.prepare('SELECT json, facts_json FROM classifications WHERE key = ?').get(key) as
      | { json: string; facts_json: string }
      | undefined;
    if (!row) throw new NotFoundError();
    return { stored: JSON.parse(row.facts_json) as Stored, current: JSON.parse(row.json) as Classification };
  }

  function save(c: Classification) {
    db.prepare('UPDATE classifications SET json = ? WHERE key = ?').run(JSON.stringify(c), c.key);
    cache = null;
  }

  function log(who: AdminSession, action: 'pin' | 'unpin', target: string, before: unknown, after: unknown) {
    db.prepare(
      'INSERT INTO change_log (at, who_sub, who_name, action, target, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(now().toISOString(), who.sub, who.name, action, target, JSON.stringify(before), JSON.stringify(after));
  }

  function pin(key: string, section: TargetSection, who: AdminSession): Classification {
    const { stored, current } = load(key);
    if (!fits(stored.item, section)) throw new BadRequestError(`section doesn't fit a ${stored.item.kind}`);
    const next = classify(stored.item, stored.facts, section);
    db.transaction(() => {
      db.prepare(
        `INSERT INTO pins (stable_id, section, pinned_at, pinned_by) VALUES (?, ?, ?, ?)
         ON CONFLICT(stable_id) DO UPDATE SET section = excluded.section, pinned_at = excluded.pinned_at, pinned_by = excluded.pinned_by`,
      ).run(current.stableId, section, now().toISOString(), who.sub);
      save(next);
      log(who, 'pin', current.stableId, { pinned: current.pinned, suggested: current.suggested }, { pinned: section });
    })();
    return next;
  }

  /**
   * A pin for a title that has no classification row yet (just added on the Import screen, R48): the next run uses it,
   * as for a pin made on Review. Logged like any pin.
   */
  function pinStable(stable: string, section: TargetSection, who: AdminSession): void {
    const before = pins().get(stable) ?? null;
    db.transaction(() => {
      db.prepare(
        `INSERT INTO pins (stable_id, section, pinned_at, pinned_by) VALUES (?, ?, ?, ?)
         ON CONFLICT(stable_id) DO UPDATE SET section = excluded.section, pinned_at = excluded.pinned_at, pinned_by = excluded.pinned_by`,
      ).run(stable, section, now().toISOString(), who.sub);
      log(who, 'pin', stable, { pinned: before }, { pinned: section });
    })();
  }

  function unpin(key: string, who: AdminSession): Classification {
    const { stored, current } = load(key);
    if (!current.pinned) return current;
    const next = classify(stored.item, stored.facts, null);
    db.transaction(() => {
      db.prepare('DELETE FROM pins WHERE stable_id = ?').run(current.stableId);
      save(next);
      log(who, 'unpin', current.stableId, { pinned: current.pinned }, { pinned: null });
    })();
    return next;
  }

  /** Pin decisions only: apply runs, batches and layout changes share the table but aren't Review decisions. */
  function changeLog(limit: number): ChangeLogEntry[] {
    const rows = db
      .prepare("SELECT c.at, c.who_name, c.action, c.target, c.before_json, c.after_json, (SELECT k.key FROM classifications k WHERE k.stable_id = c.target ORDER BY k.key LIMIT 1) AS key FROM change_log c WHERE c.action IN ('pin', 'unpin') ORDER BY c.id DESC LIMIT ?")
      .all(limit) as Array<{ at: string; who_name: string; action: 'pin' | 'unpin'; target: string; before_json: string | null; after_json: string | null; key: string | null }>;
    return rows.map((r) => ({
      at: r.at,
      who: r.who_name,
      action: r.action,
      target: r.target,
      key: r.key,
      before: r.before_json ? JSON.parse(r.before_json) : null,
      after: r.after_json ? JSON.parse(r.after_json) : null,
    }));
  }

  return { run, report, all, pin, pinStable, unpin, changeLog };
}

export type ClassificationService = ReturnType<typeof createClassificationService>;
