import { z } from 'zod';
import { TargetSection } from './library';

export const ProbeStream = z.object({
  index: z.number().int(),
  type: z.enum(['video', 'audio', 'subtitle', 'other']),
  codec: z.string(),
  language: z.string().nullable(),
  title: z.string().nullable(),
  forced: z.boolean(),
  width: z.number().nullable(),
  height: z.number().nullable(),
});
export type ProbeStream = z.infer<typeof ProbeStream>;

export const ProbeFile = z.object({
  path: z.string(),
  name: z.string(),
  bytes: z.number(),
  durationSec: z.number().nullable(),
  streams: z.array(ProbeStream),
});
export type ProbeFile = z.infer<typeof ProbeFile>;

export const Expectation = z.object({
  kind: z.enum(['movie', 'episode']),
  runtimeMin: z.number().nullable(),
  episodesInFile: z.number().int(),
  /** The app's own runtime for the episodes in this file, summed (Sonarr per episode); wins over runtimeMin x episodesInFile. */
  fileRuntimeMin: z.number().nullable().optional(),
  originalLanguage: z.string().nullable(),
});
export type Expectation = z.infer<typeof Expectation>;

export const FileVerdict = z.enum(['pass', 'subbed', 'not-verified', 'bad']);
export type FileVerdict = z.infer<typeof FileVerdict>;

export const BadReason = z.enum(['other-language', 'resolution', 'length', 'size', 'sample', 'junk']);
export type BadReason = z.infer<typeof BadReason>;

export const OVERRIDABLE: ReadonlySet<BadReason> = new Set<BadReason>(['resolution', 'length', 'size']);

export const FileLanguage = z.enum(['english', 'subbed', 'not-verified', 'other-language']);
export type FileLanguage = z.infer<typeof FileLanguage>;

export const FileCheck = z.object({
  path: z.string(),
  name: z.string(),
  verdict: FileVerdict,
  reasons: z.array(BadReason),
  /** Language result, kept even when the file is bad for another reason. */
  language: FileLanguage,
  audio: z.array(z.string()),
  subtitles: z.array(z.string()),
  resolution: z.string().nullable(),
  runtimeMin: z.number().nullable(),
  expectedMin: z.number().nullable(),
  notes: z.array(z.string()),
});
export type FileCheck = z.infer<typeof FileCheck>;

export const JobVerdict = z.enum(['pass', 'held']);
export type JobVerdict = z.infer<typeof JobVerdict>;

export const HeldReason = z.enum(['subbed', 'not-verified', 'bad', 'unchecked', 'unknown-title', 'passed']);
export type HeldReason = z.infer<typeof HeldReason>;

const ArrApp = z.enum(['sonarr', 'radarr']);

export const HeldFile = FileCheck.extend({
  decision: z.enum(['none', 'approved', 'approved-anyway', 'rejected']),
});
export type HeldFile = z.infer<typeof HeldFile>;

export const HeldJob = z.object({
  id: z.number().int(),
  nzoId: z.string(),
  name: z.string(),
  category: z.string(),
  app: ArrApp.nullable(),
  downloadId: z.string().nullable(),
  queueId: z.number().int().nullable(),
  title: z.string().nullable(),
  reason: HeldReason,
  status: z.enum(['waiting', 'ready', 'importing', 'done', 'deleted']),
  path: z.string(),
  files: z.array(HeldFile),
  heldAt: z.string(),
  approvedAt: z.string().nullable(),
  wouldAutoDelete: z.boolean(),
  /** The title James named on the Import screen (final review I1): Approve imports to it. Episode ids per file path. */
  named: z
    .object({ app: ArrApp, titleId: z.number().int().min(1), season: z.number().int().min(0).optional(), episodes: z.record(z.string(), z.array(z.number().int())) })
    .nullable()
    .optional(),
});
export type HeldJob = z.infer<typeof HeldJob>;

const HeldPaths = z.array(z.string().min(1).max(4096)).max(1000);
/** James's decision on some files of one held job (POST /api/held/:id/decide). Paths are the job's file paths. */
export const HeldDecision = z.object({
  approve: HeldPaths.default([]),
  approveAnyway: HeldPaths.default([]),
  reject: HeldPaths.default([]),
  blockRelease: z.boolean().default(false),
  /** Block this release but don't let the app search: James picks another himself (implies blockRelease). */
  pickMyself: z.boolean().default(false),
});
export type HeldDecision = z.infer<typeof HeldDecision>;
/** What the browser sends: pickMyself may be left out (false). */
export type HeldDecisionBody = Omit<HeldDecision, 'pickMyself'> & { pickMyself?: boolean };

export const AutoDeleteSetting = z.object({ on: z.boolean() });
export type AutoDeleteSetting = z.infer<typeof AutoDeleteSetting>;

/** SABnzbd's job id (SAB_NZO_ID): a lowercase UUID in SABnzbd 4.x/5.x. It becomes a folder name under held/. */
export const NZO_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const HookRequest = z.object({
  nzoId: z.string().regex(NZO_ID),
  name: z.string().max(1024),
  category: z.string().max(256),
  dir: z.string().max(4096),
  ppStatus: z.number().int(),
});
export type HookRequest = z.infer<typeof HookRequest>;

export const HookResponse = z.object({
  decision: z.enum(['pass', 'held']),
  heldPath: z.string().optional(),
  reason: HeldReason.optional(),
});
export type HookResponse = z.infer<typeof HookResponse>;

export const StuckItem = z.object({
  key: z.string(),
  app: ArrApp.nullable(),
  name: z.string(),
  guess: z
    .object({ title: z.string(), season: z.number().int().optional(), episodes: z.array(z.number().int()).optional() })
    .nullable(),
  why: z.string(),
  appMessages: z.array(z.string()),
  waitingOnItsOwn: z.boolean(),
  files: z.array(FileCheck),
  /** Shows: the episode each video file looks like, from its name (or the app's own match), for the pickers. */
  guesses: z
    .array(z.object({ path: z.string(), season: z.number().int().nullable(), episodes: z.array(z.number().int()), episodeIds: z.array(z.number().int()) }))
    .default([]),
});
export type StuckItem = z.infer<typeof StuckItem>;

export const ImportTarget = z.object({
  app: ArrApp,
  id: z.number().int().positive(),
  files: z
    .array(z.object({ path: z.string().min(1).max(4096), episodeIds: z.array(z.number().int().positive()).max(50).optional() }))
    .max(1000),
});
export type ImportTarget = z.infer<typeof ImportTarget>;

/** What Import all did: each stuck download imported (with files it couldn't place) or skipped, and why. */
export const ImportAllResult = z.object({
  imported: z.array(z.object({ name: z.string(), files: z.number().int(), unmatched: z.array(z.string()) })),
  skipped: z.array(z.object({ name: z.string(), why: z.string() })),
});
export type ImportAllResult = z.infer<typeof ImportAllResult>;

/** One result of the Import screen's search: a title in the library, or one the apps' lookups found. */
export const SearchHit = z.object({
  app: ArrApp,
  /** The app's id; null when the title is not in the app. */
  id: z.number().int().nullable(),
  tmdbId: z.number().int().nullable(),
  tvdbId: z.number().int().nullable(),
  title: z.string(),
  year: z.number().int().nullable(),
  kind: z.enum(['movie', 'show']),
  inLibrary: z.boolean(),
  section: TargetSection.nullable(),
});
export type SearchHit = z.infer<typeof SearchHit>;

/** POST /api/import/add: a not-in-library hit (by its TMDB/TVDB id) and the section James picked, if any. */
export const AddTitleBody = z.object({
  hit: z.object({ app: ArrApp, tmdbId: z.number().int().positive().nullable(), tvdbId: z.number().int().positive().nullable() }),
  section: TargetSection.nullable(),
});
export type AddTitleBody = z.infer<typeof AddTitleBody>;

/** Import screen keys: an app queue item, or a held job Brigarr has a row for. */
export const IMPORT_KEY = /^(queue:(sonarr|radarr):[1-9]\d{0,14}|held:[1-9]\d{0,14})$/;
export const ImportKey = z.string().max(40).regex(IMPORT_KEY);

export const ImportFilesBody = z.object({ key: ImportKey, target: ImportTarget });
export const RemoveBody = z.object({ key: ImportKey, search: z.boolean() });
export const KeyBody = z.object({ key: ImportKey });
/** POST /api/import/downloads (JSON): a link to an NZB. Uploads come as multipart (field `nzb`, optional `intended`). */
export const AddLinkBody = z.object({ url: z.string().min(1).max(4096), intended: ImportTarget.nullable().default(null) });
/** Largest NZB upload Brigarr hands to SABnzbd. */
export const MAX_NZB_BYTES = 2 * 1024 * 1024;

/** One release the app's search found (GET /api/v3/release), as Brigarr shows it. Never carries a download link. */
export const Release = z.object({
  guid: z.string(),
  indexerId: z.number().int(),
  indexer: z.string(),
  /** The release name. */
  title: z.string(),
  ageDays: z.number(),
  sizeBytes: z.number(),
  quality: z.string(),
  languages: z.array(z.string()),
  /** Custom-format score. */
  score: z.number(),
  formats: z.array(z.string()),
  releaseGroup: z.string().nullable(),
  /** The app would download it (no rejection); only these have a Grab button. */
  allowed: z.boolean(),
  rejections: z.array(z.string()),
});
export type Release = z.infer<typeof Release>;

const AppId = z.number().int().min(1).max(1e9);
/** What to search: a movie, or a Sonarr show's season or one episode. */
export const ReleaseTarget = z
  .object({ app: ArrApp, titleId: AppId, season: z.number().int().min(0).max(1000).optional(), episodeId: AppId.optional() })
  .superRefine((t, ctx) => {
    if (t.app === 'sonarr' && t.season === undefined && t.episodeId === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'a season or an episode is needed' });
    }
    if (t.season !== undefined && t.episodeId !== undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'a season or an episode, not both' });
    }
    if (t.app === 'radarr' && (t.season !== undefined || t.episodeId !== undefined)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'a movie has no season or episode' });
    }
  });
export type ReleaseTarget = z.infer<typeof ReleaseTarget>;

/** POST /api/releases/grab. */
/** `anyway`: grab a release the app rejected (never a blocklisted one); the show page's Grab anyway. */
export const GrabBody = z.object({ target: ReleaseTarget, guid: z.string().min(1).max(4096), indexerId: z.number().int().min(1).max(1e9), anyway: z.boolean().default(false) });
export type GrabBody = z.infer<typeof GrabBody>;

/** App language name -> ISO 639-2 (and 639-1) codes as found in file tags. */
export const LANGUAGE_CODES: Record<string, string[]> = {
  English: ['eng', 'en'],
  Japanese: ['jpn', 'ja'],
  Korean: ['kor', 'ko'],
  Chinese: ['chi', 'zho', 'zh'],
  French: ['fre', 'fra', 'fr'],
  German: ['ger', 'deu', 'de'],
  Spanish: ['spa', 'es'],
  Italian: ['ita', 'it'],
  Portuguese: ['por', 'pt'],
  Russian: ['rus', 'ru'],
  Hindi: ['hin', 'hi'],
  Thai: ['tha', 'th'],
  Polish: ['pol', 'pl'],
  Dutch: ['dut', 'nld', 'nl'],
  Swedish: ['swe', 'sv'],
  Norwegian: ['nor', 'nob', 'no'],
  Danish: ['dan', 'da'],
  Finnish: ['fin', 'fi'],
  Turkish: ['tur', 'tr'],
  Arabic: ['ara', 'ar'],
  Hebrew: ['heb', 'he'],
  Vietnamese: ['vie', 'vi'],
  Indonesian: ['ind', 'id'],
  Tagalog: ['tgl', 'tl'],
  Hungarian: ['hun', 'hu'],
  Czech: ['cze', 'ces', 'cs'],
  Greek: ['gre', 'ell', 'el'],
  Ukrainian: ['ukr', 'uk'],
  Cantonese: ['yue'],
  Mandarin: ['cmn'],
};
