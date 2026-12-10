import {
  BRIGARR_PROFILE_NAME, SECTION_APP, TargetSection,
  type DeletePreview, type DeleteRequest, type FixId, type FixPreview, type FixRequest, type FixTouch, type Problem, type ProblemFile, type ProblemFinding,
} from '@brigarr/contracts';
import { sectionFromRoot, type ArrWriter, type HelperClient, type JellyfinWriter, type LookupResult } from '@brigarr/clients';
import { ConflictError, type ApplyService, type Lock } from './apply-service';
import type { AdminSession } from './auth-types';
import { runChecks } from './checks';
import { baseName, dirName, isEpisodeName } from './checks/common';
import { BadRequestError } from './classification-service';
import type { Database } from './db';
import { normPath } from './disk-scan';
import type { ProblemsService } from './problems-service';
import type { Snapshot } from './snapshot';
import { WRITES_OFF, type WritesOn } from './writes';

type App = 'sonarr' | 'radarr';
const APP_NAME: Record<App, string> = { sonarr: 'Sonarr', radarr: 'Radarr' };

export type FixArr = Pick<ArrWriter, 'backup' | 'removeTitle' | 'repoint' | 'rescan' | 'files' | 'deleteFiles' | 'lookup' | 'addTitleAt' | 'qualityProfiles'>;

export interface ProblemFixesDeps {
  db: Database;
  problems: Pick<ProblemsService, 'get' | 'recheck' | 'afterFix' | 'vanished'>;
  snapshot: () => Promise<Snapshot>;
  arr: Record<App, FixArr>;
  /** The managed Jellyfin, or null. */
  jellyfin: Pick<JellyfinWriter, 'refreshItem' | 'reidentify' | 'scan'> | null;
  helper: Pick<HelperClient, 'removeMetadata'> | null;
  apply: Pick<ApplyService, 'qualityPreview' | 'apply' | 'whenIdle'>;
  lock: Lock;
  writesOn: () => WritesOn;
  /** Copies admin.db aside; answers the backup's name. */
  backupDb: () => Promise<string>;
  now?: () => Date;
}

const STILL_THERE = 'Brigarr checked again after the fix and still finds this problem.';
const DELETE_WARNING = "This deletes the files for good. Unless Sonarr's recycle bin is on, a snapshot of the media drive is the only way back.";
const LABEL = 'Fixing a problem';

/** A size people can type back: whole bytes below 1 KB, else one decimal (1000-based, like the apps show). */
export function sizeText(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = bytes / 1000;
  let i = 0;
  while (v >= 1000 && i < units.length - 1) { v /= 1000; i++; }
  return `${v.toFixed(1)} ${units[i]}`;
}

/** "5 B", "5b" and "5  B" all confirm the same size. */
export const sameSizeText = (a: string, b: string): boolean => a.replace(/\s+/g, '').toLowerCase() === b.replace(/\s+/g, '').toLowerCase();

/** title:sonarr:7 → { app, id } */
function entryOf(p: Pick<ProblemFinding, 'subject' | 'evidence'>): { app: App; id: number } {
  const key = typeof p.evidence.entry === 'string' ? p.evidence.entry : p.subject.replace(/^title:/, '');
  const m = /^(sonarr|radarr):(\d+)$/.exec(key);
  if (!m) throw new BadRequestError('This problem is not about one title.');
  return { app: m[1] as App, id: Number(m[2]) };
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

export function createProblemFixes(deps: ProblemFixesDeps) {
  const now = deps.now ?? (() => new Date());
  const insertLog = deps.db.prepare('INSERT INTO change_log (at, who_sub, who_name, action, target, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const log = (who: AdminSession, action: string, p: Problem, after: unknown) =>
    insertLog.run(now().toISOString(), who.sub, who.name, action, p.subject, JSON.stringify({ kind: p.kind, evidence: p.evidence }), JSON.stringify(after));

  /** The problem now, refusing when its check can't run or the facts moved since `expected`. */
  async function fresh(p: Problem, expected: string): Promise<ProblemFinding> {
    const r = await deps.problems.recheck(p.id);
    if (r.skipped) throw new ConflictError(`Brigarr can't check this right now: ${r.skipped}`);
    if (r.fingerprint !== expected) {
      if (r.finding) deps.problems.afterFix(p.id, r.finding, 'This changed since the check. Brigarr checked it again.');
      else deps.problems.vanished(p.id);
      throw new ConflictError('changed');
    }
    return r.finding!;
  }

  function pickFix(p: Problem, fix: FixId, targetIndex = 0) {
    const same = p.fixes.filter((f) => f.id === fix);
    const chosen = same[targetIndex];
    if (!chosen) throw new BadRequestError('That fix is not offered for this problem.');
    return chosen;
  }

  function appForFolder(f: ProblemFinding): App {
    const path = str(f.evidence.path) ?? '';
    const section = sectionFromRoot(dirName(path), 'movie');
    if (TargetSection.safeParse(section).success) return SECTION_APP[section as TargetSection];
    const vids = Array.isArray(f.evidence.videos) ? (f.evidence.videos as string[]) : [];
    return vids.some((v) => isEpisodeName(v.replace(/:\d+$/, ''))) ? 'sonarr' : 'radarr';
  }

  /** Which app a folder should be added to, and the lookup hits for its name. */
  async function lookupFor(f: ProblemFinding, fix: FixId): Promise<{ app: App; path: string; hits: LookupResult[] }> {
    const path = str(f.evidence.path);
    if (!path) throw new BadRequestError('This problem has no folder to add.');
    const app = fix === 'add-to-app' ? (entryOf(f).app === 'sonarr' ? 'radarr' : 'sonarr') : appForFolder(f);
    const term = baseName(path).replace(/[()[\]]/g, ' ').replace(/\s+/g, ' ').trim();
    return { app, path, hits: (await deps.arr[app].lookup(term)).slice(0, 10) };
  }

  /** Wrong-kind metadata files and the Jellyfin items for this title's folder, from a fresh look. */
  async function jellyfinPlan(f: ProblemFinding): Promise<{ files: string[]; items: { id: string; type: 'Movie' | 'Series' }[]; reidentify: boolean; tmdb: number | null; tvdb: number | null; kind: 'movie' | 'show' }> {
    const snap = await deps.snapshot();
    const e = entryOf(f);
    const item = snap.items.find((i) => i.source === e.app && i.sourceId === e.id);
    if (!item) throw new ConflictError('changed');
    // Exactly the files the check found (they are in the fingerprint), never a fresh listing.
    const files = Array.isArray(f.evidence.files) ? (f.evidence.files as string[]) : [];
    const key = normPath(item.path);
    const items = (snap.jellyfin ?? [])
      .filter((j) => j.path && [j.type === 'Series' ? j.path : dirName(j.path), dirName(j.type === 'Series' ? j.path : dirName(j.path))].some((p) => normPath(p) === key))
      .map((j) => ({ id: j.id, type: j.type }));
    const all = Array.isArray(f.evidence.all) ? (f.evidence.all as string[]) : [];
    return { files, items, reidentify: all.some((a) => a.startsWith('id:')), tmdb: item.tmdbId, tvdb: item.tvdbId, kind: item.kind };
  }

  async function plan(p: Problem, f: ProblemFinding, req: Pick<FixRequest, 'fix' | 'targetIndex' | 'choice'>): Promise<{ steps: string[]; touches: FixTouch[]; choices?: string[]; run?: (who: AdminSession) => Promise<unknown> }> {
    const fix = pickFix(p, req.fix, req.targetIndex);
    switch (req.fix) {
      case 'unlink': {
        const t = fix.target!;
        const name = /"(.*)"/.exec(fix.label)?.[1];
        return {
          steps: [`${APP_NAME[t.app]}: remove ${name ? `"${name}" (entry ${t.id})` : `entry ${t.id}`} — keeps its files on disk, and adds an import exclusion so it isn't added again.`],
          touches: [t.app],
          run: () => deps.arr[t.app].removeTitle(t.id, { exclude: true }),
        };
      }
      case 'add-to-app':
      case 'link-folder': {
        const { app, path, hits } = await lookupFor(f, req.fix);
        const choices = hits.map((h) => `${h.title}${h.year ? ` (${h.year})` : ''} — ${APP_NAME[app]}`);
        if (hits.length === 0) throw new BadRequestError(`${APP_NAME[app]} found no title named like "${baseName(path)}".`);
        return {
          steps: [`${APP_NAME[app]}: add the title you pick at exactly ${path} (profile ${BRIGARR_PROFILE_NAME}, no search, nothing moved).`],
          touches: [app], choices,
          run: async () => {
            const hit = req.choice === undefined ? undefined : hits[req.choice];
            if (!hit) throw new BadRequestError('Pick one of the titles first.');
            const profile = (await deps.arr[app].qualityProfiles()).find((q) => q.name === BRIGARR_PROFILE_NAME)?.id;
            if (profile === undefined) throw new ConflictError(`The quality profile ${BRIGARR_PROFILE_NAME} is missing in ${APP_NAME[app]}; apply Quality first.`);
            return deps.arr[app].addTitleAt(hit, { path, qualityProfileId: profile });
          },
        };
      }
      case 'jellyfin-clean': {
        if (!deps.jellyfin) throw new BadRequestError('No managed Jellyfin is set up.');
        const jp = await jellyfinPlan(f);
        if (jp.files.length && !deps.helper) throw new BadRequestError('Removing metadata files needs the Brigarr helper, which is not set up.');
        const jf = deps.jellyfin;
        return {
          // A wrong match is only re-identified: Jellyfin runs a refresh queued before it afterwards, and that
          // re-guesses the title from the file name (Talk to Me, 2026-12-04). A scan only follows removed files.
          steps: [
            ...jp.files.map((x) => `Helper: remove ${x} (a copy is kept)`),
            ...(jp.reidentify
              ? jp.items.map((i) => `Jellyfin: match item ${i.id} to ${jp.kind === 'movie' ? `TMDB ${jp.tmdb}` : `TVDB ${jp.tvdb}`} (its metadata and poster are replaced)`)
              : jp.items.map((i) => `Jellyfin: full metadata refresh of item ${i.id}`)),
            ...(jp.files.length || !jp.reidentify ? ['Jellyfin: scan the libraries'] : []),
          ],
          touches: [...(jp.files.length ? (['helper'] as const) : []), 'jellyfin'],
          run: async () => {
            if (jp.files.length) await deps.helper!.removeMetadata(jp.files);
            for (const i of jp.items) {
              if (jp.reidentify) await jf.reidentify(i.id, i.type, jp.kind === 'movie' ? { tmdb: jp.tmdb ?? undefined } : { tvdb: jp.tvdb ?? undefined });
              else await jf.refreshItem(i.id);
            }
            if (jp.files.length || !jp.reidentify) await jf.scan();
            return { removed: jp.files, items: jp.items.map((i) => i.id) };
          },
        };
      }
      case 'remove-metadata': {
        if (!deps.helper) throw new BadRequestError('Removing metadata files needs the Brigarr helper, which is not set up.');
        const files = Array.isArray(f.evidence.files) ? (f.evidence.files as string[]) : [];
        const helper = deps.helper;
        return {
          steps: [...files.map((x) => `Helper: remove ${x} (a copy is kept)`), ...(deps.jellyfin ? ['Jellyfin: scan the libraries'] : [])],
          touches: ['helper', ...(deps.jellyfin ? (['jellyfin'] as const) : [])],
          run: async () => {
            const r = await helper.removeMetadata(files);
            if (deps.jellyfin) await deps.jellyfin.scan();
            return r;
          },
        };
      }
      case 'repoint-found': {
        const e = entryOf(f);
        const found = str(f.evidence.found);
        if (!found) throw new BadRequestError('No other folder was found for this title.');
        return {
          steps: [`${APP_NAME[e.app]}: point entry ${e.id} at ${found} (nothing is moved).`],
          touches: [e.app],
          run: () => deps.arr[e.app].repoint(e.id, found),
        };
      }
      case 'rescan': {
        const e = entryOf(f);
        return { steps: [`${APP_NAME[e.app]}: rescan entry ${e.id} (it forgets files that are gone).`], touches: [e.app], run: () => deps.arr[e.app].rescan(e.id) };
      }
      case 'apply-quality':
        return { steps: ["Quality: apply Brigarr's quality rules to Sonarr and Radarr (the same change as the Quality page)."], touches: ['sonarr', 'radarr'] };
      default:
        throw new BadRequestError('That fix is not offered for this problem.');
    }
  }

  function requireWrites(touches: FixTouch[]): void {
    const w = deps.writesOn();
    if (touches.some((t) => (t === 'helper' ? !w.helper : !w[t]))) throw new BadRequestError(WRITES_OFF);
  }

  async function backups(touches: FixTouch[]): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const app of ['sonarr', 'radarr'] as const) if (touches.includes(app)) out[app] = (await deps.arr[app].backup()).name;
    out.db = await deps.backupDb();
    return out;
  }

  async function preview(id: number, fix: FixId, targetIndex?: number): Promise<FixPreview> {
    const p = deps.problems.get(id);
    pickFix(p, fix, targetIndex);
    const r = await deps.problems.recheck(id);
    if (r.skipped) throw new ConflictError(`Brigarr can't check this right now: ${r.skipped}`);
    if (!r.finding || r.fingerprint !== p.fingerprint) {
      if (r.finding) deps.problems.afterFix(id, r.finding, 'This changed since the check. Brigarr checked it again.');
      else deps.problems.vanished(id);
      throw new ConflictError('changed');
    }
    const pl = await plan(p, r.finding, { fix, targetIndex });
    return { problemId: id, fix, fingerprint: r.fingerprint, steps: pl.steps, touches: [...pl.touches].sort(), ...(pl.choices ? { choices: pl.choices } : {}) };
  }

  async function apply(id: number, req: FixRequest, who: AdminSession): Promise<Problem> {
    const p = deps.problems.get(id);
    pickFix(p, req.fix, req.targetIndex);
    if (req.fix === 'apply-quality') {
      // Hand-off: the Quality apply takes the lock, makes the backups and logs itself.
      requireWrites(['sonarr', 'radarr']);
      await fresh(p, req.fingerprint);
      const q = await deps.apply.qualityPreview({ assignProfile: false });
      const run = await deps.apply.apply('quality', { fingerprint: q.plan.fingerprint, options: { assignProfile: false } }, who);
      // The Quality apply runs in the background: check again only once it has finished.
      await deps.apply.whenIdle();
      log(who, 'problems.fix.apply-quality', p, { run: (run as { id?: number }).id ?? null });
      const after = await deps.problems.recheck(id);
      return deps.problems.afterFix(id, after.finding, after.finding ? STILL_THERE : undefined);
    }
    const release = deps.lock.tryAcquire({ kind: 'problems', planKind: null, label: LABEL });
    if (!release) throw new ConflictError('Another change is still running.', deps.lock.holder());
    try {
      const f = await fresh(p, req.fingerprint);
      const pl = await plan(p, f, req);
      requireWrites(pl.touches);
      if ((req.fix === 'add-to-app' || req.fix === 'link-folder') && (req.choice === undefined || !pl.choices?.[req.choice])) {
        throw new BadRequestError('Pick one of the titles first.');
      }
      const saved = await backups(pl.touches);
      let answer: unknown;
      try {
        answer = await pl.run!(who);
      } catch (e) {
        // Part of it may have happened: the log says what was tried, the backups, and that it failed.
        log(who, `problems.fix.${req.fix}`, p, { steps: pl.steps, backups: saved, failed: e instanceof Error ? e.message : 'failed' });
        throw e;
      }
      log(who, `problems.fix.${req.fix}`, p, { steps: pl.steps, backups: saved, answer: answer ?? null });
      const after = await deps.problems.recheck(id);
      return deps.problems.afterFix(id, after.finding, after.finding ? STILL_THERE : undefined);
    } finally {
      release();
    }
  }

  /** The files "Delete these files…" would delete, with the app's own file ids looked up now. */
  async function deleteList(f: ProblemFinding): Promise<{ app: App; files: ProblemFile[] }> {
    if (f.deletable.length === 0 || f.deletable.some((d) => d.app === null || d.titleId === null)) {
      throw new BadRequestError("Brigarr can't delete files for this problem; only files Sonarr or Radarr own can be deleted, through them.");
    }
    const app = f.deletable[0]!.app!;
    const titleId = f.deletable[0]!.titleId!;
    if (f.deletable.some((d) => d.app !== app || d.titleId !== titleId)) throw new BadRequestError("Brigarr can't delete files for this problem in one step.");
    const owned = new Map((await deps.arr[app].files(titleId)).map((x) => [normPath(x.path), x.id]));
    const files = f.deletable.map((d) => {
      const fileId = owned.get(normPath(d.path));
      if (fileId === undefined) throw new BadRequestError(`${APP_NAME[app]} no longer tracks ${d.path}, so Brigarr won't delete it.`);
      return { ...d, fileId };
    });
    return { app, files };
  }

  async function deletePreview(id: number): Promise<DeletePreview> {
    const p = deps.problems.get(id);
    const f = await fresh(p, p.fingerprint);
    const { files } = await deleteList(f);
    const totalBytes = files.reduce((n, x) => n + x.bytes, 0);
    return { problemId: id, fingerprint: p.fingerprint, files, totalBytes, totalText: sizeText(totalBytes), warning: DELETE_WARNING };
  }

  async function deleteFiles(id: number, req: DeleteRequest, who: AdminSession): Promise<Problem> {
    const p = deps.problems.get(id);
    const release = deps.lock.tryAcquire({ kind: 'problems', planKind: null, label: 'Deleting files' });
    if (!release) throw new ConflictError('Another change is still running.', deps.lock.holder());
    try {
      const f = await fresh(p, req.fingerprint);
      const { app, files } = await deleteList(f);
      requireWrites([app]);
      const totalText = sizeText(files.reduce((n, x) => n + x.bytes, 0));
      if (!sameSizeText(req.confirm, totalText)) throw new BadRequestError(`Type ${totalText} to confirm.`);
      const saved = await backups([app]);
      try {
        await deps.arr[app].deleteFiles(files.map((x) => x.fileId!));
      } catch (e) {
        log(who, 'problems.delete-files', p, { app, files: files.map((x) => ({ path: x.path, bytes: x.bytes })), backups: saved, failed: e instanceof Error ? e.message : 'failed' });
        throw e;
      }
      log(who, 'problems.delete-files', p, { app, files: files.map((x) => ({ path: x.path, bytes: x.bytes })), backups: saved });
      const after = await deps.problems.recheck(id);
      return deps.problems.afterFix(id, after.finding, after.finding ? STILL_THERE : undefined);
    } finally {
      release();
    }
  }

  return { preview, apply, deletePreview, deleteFiles };
}

export type ProblemFixes = ReturnType<typeof createProblemFixes>;
