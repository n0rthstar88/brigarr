import { basename } from 'node:path';
import type { ArrWriter, SabClient } from '@brigarr/clients';
import { NZO_ID, type HeldDecision, type HeldFile, type HeldJob } from '@brigarr/contracts';
import { ConflictError, type Lock } from './apply-service';
import type { AdminSession } from './auth-types';
import { isApprovable, isHarmlessName, isVideoName, jobVerdict } from './check-rules';
import { BadRequestError, NotFoundError } from './classification-service';
import type { Database } from './db';
import { createDownloadsDb } from './downloads-db';
import { APP_NAME, cleanupHeld, deleteHeldFiles, errText, isInsideHeld, planImport, type App } from './held-files';
import type { SabRoots } from './probe';
import { WRITES_OFF, type WritesOn } from './writes';

/** Held copies: James's approve / approve anyway / reject, and the automatic-delete switch. */

export type HeldArr = Pick<ArrWriter, 'backup' | 'queue' | 'manualImportCandidates' | 'manualImport' | 'removeFromQueue' | 'tags' | 'createTag' | 'edit'>;

export interface HeldServiceDeps {
  db: Database;
  arr: Record<App, HeldArr>;
  /** Clears a finished untracked job from SABnzbd history; null when no SABnzbd is configured. */
  sab: Pick<SabClient, 'deleteHistory'> | null;
  roots: SabRoots;
  lock: Lock;
  writesOn: () => WritesOn;
  now?: () => Date;
}

export interface HeldService {
  /** Every held job, newest first (finished ones too: the page's history). */
  list(): HeldJob[];
  decide(jobId: number, body: HeldDecision, who: AdminSession): Promise<HeldJob>;
  setAutoDelete(on: boolean, who: AdminSession): void;
  autoDelete(): boolean;
}

const AUTO_DELETE_KEY = 'downloads.autoDelete';
const LABEL = 'Deciding held copies';
const SUBBED_TAG = 'subbed';

/** Side files need no decision; a job is finished once every other file has one. */
const needsDecision = (f: HeldFile): boolean => !isHarmlessName(f.name);
const isApproved = (f: HeldFile): boolean => f.decision === 'approved' || f.decision === 'approved-anyway';
/** Marks an approval whose import failed: the decision stays on show, and the same approval may be sent again. */
const IMPORT_FAILED = 'Import failed';
const failNote = (appName: string): string => `${IMPORT_FAILED} — check ${appName} before approving again`;
const importFailed = (f: HeldFile): boolean => isApproved(f) && f.notes.some((n) => n.startsWith(IMPORT_FAILED));
/** Still open: no decision yet, or an approval that never reached the app. */
const open = (f: HeldFile): boolean => f.decision === 'none' || importFailed(f);
/** Language is a placeholder on non-video files (R21 note), so it only counts on video files. */
const languageOf = (f: HeldFile): HeldFile['language'] | null => (isVideoName(f.name) ? f.language : null);

function anywayNote(f: HeldFile): string {
  const lang = languageOf(f);
  const also = lang === 'subbed' ? '; also subtitled' : lang === 'not-verified' ? '; English not confirmed' : '';
  return `approved anyway: ${f.reasons.join(', ')}${also}`;
}

export function createHeldService(deps: HeldServiceDeps): HeldService {
  const now = deps.now ?? (() => new Date());
  const db = createDownloadsDb(deps.db);
  const heldRoots = [...new Set(Object.values(deps.roots.held))];
  const allRoots = [...deps.roots.complete, ...heldRoots];
  const insertLog = deps.db.prepare(
    'INSERT INTO change_log (at, who_sub, who_name, action, target, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  const log = (who: AdminSession, action: string, target: string, before: unknown, after: unknown): void => {
    insertLog.run(now().toISOString(), who.sub, who.name, action, target, JSON.stringify(before), JSON.stringify(after));
  };

  function autoDelete(): boolean {
    const row = deps.db.prepare('SELECT json FROM settings WHERE key = ?').get(AUTO_DELETE_KEY) as { json: string } | undefined;
    if (!row) return false;
    try {
      return JSON.parse(row.json) === true;
    } catch {
      return false;
    }
  }

  function setAutoDelete(on: boolean, who: AdminSession): void {
    const before = autoDelete();
    deps.db.transaction(() => {
      deps.db
        .prepare('INSERT INTO settings (key, json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json')
        .run(AUTO_DELETE_KEY, JSON.stringify(on));
      log(who, 'settings.auto-delete', AUTO_DELETE_KEY, before, on);
    })();
  }

  function list(): HeldJob[] {
    // Every writer of a row sets wouldAutoDelete = (reason is bad) (R5); the page shows it as is.
    return db.listHeld().reverse();
  }

  interface Checked {
    approve: HeldFile[];
    anyway: HeldFile[];
    reject: HeldFile[];
    /** After this decision every file that needs one has one. */
    finished: boolean;
    anyApproved: boolean;
    /** Block the release: blockRelease, or pickMyself (block without the app's search). */
    block: boolean;
    queueRemoval: { blocklist: boolean; search: boolean } | null;
    clearHistory: boolean;
  }

  /** Every rule on the body against the row; throws (400/409) before anything changes. */
  function check(row: HeldJob, body: HeldDecision): Checked {
    if (row.status !== 'waiting') throw new ConflictError('This download is not waiting for a decision any more.');
    const byPath = new Map(row.files.map((f) => [f.path, f]));
    const seen = new Set<string>();
    const pick = (paths: readonly string[]): HeldFile[] =>
      paths.map((p) => {
        const f = byPath.get(p);
        if (!f) throw new BadRequestError('That file is not part of this download.');
        if (seen.has(p)) throw new BadRequestError(`${f.name} has more than one decision.`);
        seen.add(p);
        if (!open(f)) throw new BadRequestError(`${f.name} was already decided.`);
        return f;
      });
    const approve = pick(body.approve);
    const anyway = pick(body.approveAnyway);
    const reject = pick(body.reject);
    const decidable = row.files.filter(needsDecision);
    const block = body.blockRelease || body.pickMyself;
    // A row with nothing to decide (not checked yet, or only side files): at most its release can be blocked.
    if (decidable.length === 0 && (approve.length + anyway.length + reject.length > 0 || !block)) {
      throw new BadRequestError('Nothing here to decide yet.');
    }
    for (const f of approve) {
      if (!isApprovable(f, false)) throw new BadRequestError(`${f.name} failed the check (${f.reasons.join(', ')}); only Approve anyway can import it.`);
    }
    for (const f of anyway) {
      if (!isApprovable(f, true)) throw new BadRequestError(`${f.name} can't be approved: ${f.reasons.join(', ')}.`);
    }
    // An empty body is only a retry of a finished job's queue removal.
    const allDecided = decidable.length > 0 && decidable.every((f) => !open(f));
    if (approve.length + anyway.length + reject.length === 0 && !block && !allDecided) throw new BadRequestError('Nothing to decide.');
    if (approve.length + anyway.length > 0 && row.app === null) {
      throw new BadRequestError('No app on record for this download; find it on the Import screen.');
    }
    const tracked = row.queueId !== null && row.app !== null;
    if (block && !tracked) throw new BadRequestError('No app is tracking this download, so there is no release to block.');

    const decided = new Set(seen);
    const finished = decidable.length > 0 && decidable.every((f) => !open(f) || decided.has(f.path));
    const anyApproved = approve.length + anyway.length > 0 || row.files.some((f) => isApproved(f) && !importFailed(f));
    // "Let me pick another" blocks without the app's automatic search: James picks the next release himself.
    const queueRemoval = block
      ? { blocklist: true, search: !body.pickMyself }
      // Every file rejected: blocklisted too, or the app grabs the same release again (2026-12-09); no search.
      : finished && !anyApproved && tracked ? { blocklist: true, search: false } : null;
    const clearHistory = finished && row.downloadId === null && NZO_ID.test(row.nzoId) && deps.sab !== null;
    return { approve, anyway, reject, finished, anyApproved, block, queueRemoval, clearHistory };
  }

  async function ensureSubbedTag(arr: HeldArr, titleId: number): Promise<void> {
    const tags = await arr.tags();
    const tag = tags.find((t) => t.label.toLowerCase() === SUBBED_TAG) ?? (await arr.createTag(SUBBED_TAG));
    await arr.edit({ ids: [titleId], tags: [tag.id], applyTags: 'add' });
  }

  async function decide(jobId: number, body: HeldDecision, who: AdminSession): Promise<HeldJob> {
    if (!db.getHeld(jobId)) throw new NotFoundError();
    const release = deps.lock.tryAcquire({ kind: 'downloads', planKind: null, label: LABEL });
    if (!release) throw new ConflictError('Another change is still running.', deps.lock.holder());
    try {
      const row = db.getHeld(jobId);
      if (!row) throw new NotFoundError();
      const c = check(row, body);
      const app = row.app;
      const target = `held:${row.nzoId}`;
      const writes = deps.writesOn();
      // R44: every decision (each can delete) needs writes on: the job's app, or SABnzbd for a job with no app.
      if ((app !== null ? !writes[app] : !writes.sabnzbd) || (c.clearHistory && !writes.sabnzbd)) throw new BadRequestError(WRITES_OFF);
      const appName = app ? APP_NAME[app] : '';

      // Re-read what the app sees before anything changes (R42: the worker's own safe plan).
      const approved = [...c.approve, ...c.anyway];
      let plan: { files: Parameters<HeldArr['manualImport']>[0]; titleId: number } | null = null;
      if (approved.length) {
        // A title James named on the Import screen (I1): import to it, with his episode picks.
        const explicit = row.named ? {
          titleId: row.named.titleId, episodes: new Map(Object.entries(row.named.episodes)),
          withDownloadId: row.downloadId !== null && row.app === row.named.app,
          ...(row.named.season !== undefined ? { season: row.named.season } : {}),
        } : null;
        const p = await planImport({ arr: deps.arr, db, allRoots }, row, app!, approved, explicit);
        if (p.ok !== true) {
          // James asked to keep these files: from now on the switch never deletes this job (and it isn't "bad" any more).
          const reason = p.ok === false && p.queueGone ? 'unknown-title' : 'not-verified';
          db.updateHeld({ ...row, reason, wouldAutoDelete: false });
          const why = p.ok === 'later' ? p.why : p.note;
          log(who, p.ok === false && p.queueGone ? 'downloads.unknown-title' : 'downloads.approve', target, { reason: row.reason },
            { reason, refused: why, files: approved.map((f) => f.name) });
          if (p.ok === 'later') throw new ConflictError(`${appName} could not be reached (${p.why}). Nothing was imported; try again.`);
          if (p.queueGone) throw new ConflictError(`${appName} no longer tracks this download; find it on the Import screen.`);
          // R40: a file already imported isn't offered any more; never import the rest of the selection alone.
          const names = p.names?.length ? `: ${p.names.join(', ')}` : '';
          throw new ConflictError(`${p.note}${names}. Nothing was imported.`);
        }
        plan = { files: p.files, titleId: p.titleId };
      }

      // Brigarr only deletes what it holds: a rejected file outside held/ (or reached through a link) stops it all.
      for (const f of c.reject) {
        if (!(await isInsideHeld(f.path, heldRoots))) {
          throw new ConflictError(`${f.name} is not in a held folder, so Brigarr won't delete it. Nothing was changed.`);
        }
      }

      let backup: string | null = null;
      if (app !== null) {
        try {
          backup = (await deps.arr[app].backup()).name;
        } catch (e: unknown) {
          throw new ConflictError(`${appName} backup failed (${errText(e)}), so nothing was changed.`);
        }
      }

      let files = row.files;
      const mark = (list: HeldFile[], decision: HeldFile['decision'], note?: (f: HeldFile) => string | null) => {
        const paths = new Set(list.map((f) => f.path));
        files = files.map((f) => {
          if (!paths.has(f.path)) return f;
          const n = note?.(f) ?? null;
          return { ...f, decision, ...(n ? { notes: [...f.notes, n] } : {}) };
        });
      };

      let approvedAt = row.approvedAt;
      if (plan) {
        // Before the import: a crash or a failure must never leave this job to the auto-delete switch.
        db.updateHeld({ ...row, status: 'importing', wouldAutoDelete: false });
        mark(c.approve, 'approved');
        mark(c.anyway, 'approved-anyway');
        try {
          await deps.arr[app!].manualImport(plan.files);
        } catch (e: unknown) {
          // James's approvals stay on show with the note; the same approval can be sent again after checking the app.
          const note = failNote(appName);
          const paths = new Set(approved.map((f) => f.path));
          const failed = files.map((f) => (paths.has(f.path) ? { ...f, notes: [...f.notes.filter((n) => !n.startsWith(IMPORT_FAILED)), note] } : f));
          db.updateHeld({ ...row, status: 'waiting', reason: 'not-verified', wouldAutoDelete: false, files: failed });
          log(who, 'downloads.approve', target, { status: row.status }, { failed: errText(e), files: approved.map((f) => f.name) });
          throw new ConflictError(`${appName} import failed; check ${appName} before trying again.`);
        }
        approvedAt = now().toISOString();
        // Imported now: an earlier failure note no longer holds.
        const done = new Set(approved.map((f) => f.path));
        files = files.map((f) => (done.has(f.path) ? { ...f, notes: f.notes.filter((n) => !n.startsWith(IMPORT_FAILED)) } : f));
        // R21: approving a subtitled copy (also by Approve anyway) puts the subbed tag on the title.
        let tagged: string | null = null;
        let tagFailed: string | null = null;
        if (approved.some((f) => languageOf(f) === 'subbed')) {
          try {
            await ensureSubbedTag(deps.arr[app!], plan.titleId);
            tagged = SUBBED_TAG;
          } catch (e: unknown) {
            tagFailed = errText(e);
            const paths = new Set(approved.filter((f) => languageOf(f) === 'subbed').map((f) => f.path));
            files = files.map((f) => (paths.has(f.path)
              ? { ...f, notes: [...f.notes, `Imported, but the subbed tag could not be added in ${appName}; add it by hand`] }
              : f));
          }
        }
        const common = { app, backup, ...(tagged ? { tagged } : {}), ...(tagFailed ? { tagFailed } : {}) };
        if (c.approve.length) log(who, 'downloads.approve', target, { status: row.status }, { ...common, files: c.approve.map((f) => f.name) });
        if (c.anyway.length) {
          log(who, 'downloads.approve-anyway', target, { status: row.status }, { ...common, files: c.anyway.map((f) => ({ name: f.name, note: anywayNote(f) })) });
        }
      }

      if (c.reject.length) {
        const res = await deleteHeldFiles(c.reject.map((f) => f.path), row.path, heldRoots);
        const kept = new Set(res.kept);
        mark(c.reject, 'rejected', (f) => (kept.has(f.path) ? 'Could not be deleted; delete it by hand' : null));
        log(who, 'downloads.reject', target, { status: row.status }, {
          ...(backup ? { backup } : {}), deleted: res.deleted.map((p) => basename(p)), ...(res.kept.length ? { kept: res.kept.map((p) => basename(p)) } : {}),
        });
      }

      const remaining = files.filter(open);
      const v = remaining.length ? jobVerdict(remaining) : null;
      const reason = c.finished ? row.reason : (v?.reason ?? row.reason);
      let next: HeldJob = {
        ...row, files, approvedAt, reason,
        status: c.finished ? (c.anyApproved ? 'done' : 'deleted') : 'waiting',
        // A job James has started deciding is his to finish: the switch never deletes it. Once off it stays off (R45):
        // only the hook or the worker's re-check of a fresh, undecided row sets it.
        wouldAutoDelete: row.wouldAutoDelete && !c.finished && reason === 'bad' && files.every((f) => f.decision === 'none'),
      };
      // Blocking a release on a job with nothing decided yet deletes nothing: it stays waiting and listed.
      db.updateHeld(next);

      if (c.queueRemoval) {
        const action = c.block ? 'downloads.block-release' : 'downloads.remove-queue';
        try {
          await deps.arr[app!].removeFromQueue(row.queueId!, c.queueRemoval);
          log(who, action, target, { queueId: row.queueId }, { app, ...c.queueRemoval });
          // The queue item is gone: never removed twice, and the switch no longer deletes this job.
          next = { ...next, queueId: null, wouldAutoDelete: false };
          db.updateHeld(next);
        } catch (e: unknown) {
          // Decisions so far stay; the job waits so a second try with the same block choice (blockRelease or pickMyself,
          // no files) can finish it.
          const note = `${appName} did not take it out of its queue (${errText(e)}); try again`;
          next = { ...next, status: 'waiting', files: next.files.map((f) => (needsDecision(f) ? { ...f, notes: [...f.notes, note] } : f)) };
          db.updateHeld(next);
          log(who, action, target, { queueId: row.queueId }, { app, ...c.queueRemoval, failed: errText(e) });
          throw new ConflictError(`${note}.`);
        }
      }

      if (c.finished) {
        await cleanupHeld(row, heldRoots).catch(() => {});
        if (c.clearHistory) {
          await deps.sab!.deleteHistory(row.nzoId, false).catch((e: unknown) => {
            log(who, 'downloads.sab-history', target, null, { failed: errText(e) });
          });
        }
      }
      return next;
    } finally {
      release();
    }
  }

  return { list, decide, setAutoDelete, autoDelete };
}
