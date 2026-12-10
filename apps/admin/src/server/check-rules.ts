import {
  LANGUAGE_CODES,
  OVERRIDABLE,
  type BadReason,
  type Expectation,
  type FileCheck,
  type FileLanguage,
  type HeldReason,
  type JobVerdict,
  type ProbeFile,
  type ProbeStream,
} from '@brigarr/contracts';

/** After-download check rules. Pure: no I/O. */

const VIDEO_EXT = /\.(mkv|mk3d|mp4|m4v|avi|ts|m2ts|mts|webm|wmv|asf|mov|mpg|mpeg|m2v|vob|flv|ogm|divx|xvid|3gp|rmvb)$/i;
const JUNK_EXT = /\.(exe|bat|cmd|scr|msi|com|lnk|js|vbs|ps1|zip|7z)$/i;
/**
 * RAR set parts (.rar, .r00–.r999). SABnzbd keeps them when a category doesn't delete after unpacking, and its cleanup
 * list only knows .rar/.r00/.r01, so old-style sets leave .r02 and up next to the unpacked video. They are side files:
 * a job of only RAR parts (unpack failed) still has no video and is held bad.
 */
const RAR_PART = /\.(rar|r\d{2,3})$/i;
const LEFTOVER_ARCHIVE = 'Leftover archive part';
/** Files known to be harmless side files: not probed, pass with a note. Every other non-junk file is probed (R32). */
const HARMLESS_EXT = /\.(nfo|srt|ass|ssa|sub|idx|sup|vtt|txt|jpg|jpeg|png|sfv|md5|nzb|par2|url)$/i;
const SAMPLE = /(^|[\W_])sample([\W_]|$)/i;
const NOT_A_FULL_SUB = /forced|signs|songs/i;

/** No wider than 1080p, and no more pixels than 1080p (with a little slack): 4:3 PAL upscales at 1440x1152 pass (2026-12-09). */
const MAX_WIDTH = 1940;
const MAX_PIXELS = 1940 * 1100;
const RUNTIME_TOLERANCE = 0.1;
const MIN_MB_PER_MIN = 2;
/** James 2026-11-27: no per-minute upper limit (big remuxes and extra audio are fine); only a file over 30 GB is too big. */
const MAX_FILE_BYTES = 30_000_000_000;
const MB = 1_000_000;

export const isVideoName = (name: string): boolean => VIDEO_EXT.test(name);
export const isHarmlessName = (name: string): boolean => HARMLESS_EXT.test(name) || RAR_PART.test(name);
export const isJunkName = (name: string): boolean => JUNK_EXT.test(name);

const englishCodes = new Set(LANGUAGE_CODES.English);
const isEnglish = (lang: string | null): boolean => lang !== null && englishCodes.has(lang.toLowerCase());
/** ffprobe omits the tag for untagged audio, so null is the same as und. */
const isUnknown = (lang: string | null): boolean => lang === null || lang === '' || lang.toLowerCase() === 'und';

/** Does an audio language tag match the app's language name? null when the name is not in the map. */
function matchesLanguage(tag: string, original: string): boolean | null {
  const key = Object.keys(LANGUAGE_CODES).find((k) => k.toLowerCase() === original.toLowerCase());
  if (!key) return null;
  return LANGUAGE_CODES[key]!.includes(tag.toLowerCase());
}

const COMMENTARY = /commentary/i;

function describeStream(s: ProbeStream): string {
  return isUnknown(s.language) ? 'und' : s.language!.toLowerCase();
}

export function checkFile(file: ProbeFile, exp: Expectation): FileCheck {
  const base: FileCheck = {
    path: file.path,
    name: file.name,
    verdict: 'pass',
    reasons: [],
    language: 'not-verified',
    audio: [],
    subtitles: [],
    resolution: null,
    runtimeMin: file.durationSec === null ? null : round1(file.durationSec / 60),
    expectedMin: null,
    notes: [],
  };

  if (JUNK_EXT.test(file.name)) return { ...base, verdict: 'bad', reasons: ['junk'] };
  if (SAMPLE.test(file.name)) return { ...base, verdict: 'bad', reasons: ['sample'] };
  if (RAR_PART.test(file.name)) return { ...base, language: 'english', notes: [LEFTOVER_ARCHIVE] };
  if (isHarmlessName(file.name)) return { ...base, language: 'english', notes: ['Not a video file'] };

  const reasons: BadReason[] = [];
  let unchecked = false;
  const notes: string[] = [];

  const audioStreams = file.streams.filter((s) => s.type === 'audio');
  const subStreams = file.streams.filter((s) => s.type === 'subtitle');
  const videoStream = file.streams.find((s) => s.type === 'video');
  base.audio = audioStreams.map(describeStream);
  base.subtitles = subStreams.map((s) => describeStream(s) + (s.forced ? ' (forced)' : ''));

  // Not a known video extension and no video track: could be anything (an .iso, a disc image, audio only). Held for James.
  if (!videoStream && !isVideoName(file.name)) {
    return { ...base, verdict: 'not-verified', notes: ['Not a known video file and no video track found, not checked'] };
  }

  // Resolution
  if (videoStream && videoStream.width !== null && videoStream.height !== null) {
    base.resolution = `${videoStream.width}x${videoStream.height}`;
    if (videoStream.width > MAX_WIDTH || videoStream.width * videoStream.height > MAX_PIXELS) reasons.push('resolution');
  } else {
    unchecked = true;
    notes.push(videoStream ? 'Video track has no width/height' : 'No video track found');
  }

  // Length: the file's measured duration against the episodes' own runtimes when known (finales run long), else
  // runtimeMin x episodes in the file.
  if (typeof exp.fileRuntimeMin === 'number' && exp.fileRuntimeMin > 0) {
    base.expectedMin = exp.fileRuntimeMin;
  } else if (exp.runtimeMin === null || exp.runtimeMin <= 0) {
    notes.push('Sonarr/Radarr has no runtime');
  } else {
    base.expectedMin = exp.runtimeMin * Math.max(1, exp.episodesInFile);
  }
  if (file.durationSec === null) {
    notes.push('Length unknown, length and size not checked');
  } else {
    const minutes = file.durationSec / 60;
    if (base.expectedMin !== null && Math.abs(minutes - base.expectedMin) / base.expectedMin > RUNTIME_TOLERANCE) {
      reasons.push('length');
    }
    // Size uses the measured duration (the file's own runtime), not the app's.
    const mbPerMin = file.bytes / MB / minutes;
    if (minutes <= 0 || mbPerMin < MIN_MB_PER_MIN || file.bytes > MAX_FILE_BYTES) reasons.push('size');
  }

  // Language. Commentary tracks never count.
  const mainAudio = audioStreams.filter((s) => !COMMENTARY.test(s.title ?? ''));
  let language: FileLanguage = 'english';
  if (!mainAudio.some((s) => isEnglish(s.language))) {
    if (mainAudio.length === 0 || mainAudio.some((s) => isUnknown(s.language))) {
      language = 'not-verified';
    } else if (exp.originalLanguage === null) {
      language = 'not-verified';
      notes.push('Original language unknown, cannot confirm subtitles are enough');
    } else {
      const matches = mainAudio.map((s) => matchesLanguage(s.language!, exp.originalLanguage!));
      if (matches.includes(null)) {
        language = 'not-verified';
        notes.push(`Original language "${exp.originalLanguage}" is not one Brigarr knows, cannot verify`);
      } else {
        const englishSubs = subStreams.some(
          (s) => isEnglish(s.language) && !s.forced && !NOT_A_FULL_SUB.test(s.title ?? ''),
        );
        if (matches.includes(true) && englishSubs) language = 'subbed';
        else {
          language = 'other-language';
          reasons.push('other-language');
        }
      }
    }
  }

  let verdict: FileCheck['verdict'] = language === 'english' ? 'pass' : language === 'other-language' ? 'bad' : language;
  if (unchecked && verdict === 'pass') verdict = 'not-verified';
  if (reasons.length > 0) verdict = 'bad';
  // Not a known video extension (an .mp3 with art, a .webp poster): its "video" may be a picture, so length, size or
  // resolution can't make it bad (and auto-deleted). It is held for James instead. Junk and samples returned above.
  if (verdict === 'bad' && !isVideoName(file.name)) {
    verdict = 'not-verified';
    notes.push('Not a known video file, so not marked bad; check it by hand');
  }
  return { ...base, verdict, reasons, language, notes };
}

const round1 = (n: number): number => Math.round(n * 10) / 10;

export function jobVerdict(files: FileCheck[]): { verdict: JobVerdict; reason: HeldReason | null } {
  // "Has video" = any file that isn't a known-harmless side file (junk and samples are bad anyway; anything else was
  // probed and is either checked as video or not-verified).
  if (!files.some((f) => !isHarmlessName(f.name)) || files.some((f) => f.verdict === 'bad')) {
    return { verdict: 'held', reason: 'bad' };
  }
  if (files.some((f) => f.verdict === 'not-verified')) return { verdict: 'held', reason: 'not-verified' };
  if (files.some((f) => f.verdict === 'subbed')) return { verdict: 'held', reason: 'subbed' };
  return { verdict: 'pass', reason: null };
}

/** Can this file be imported? Bad files only with "Approve anyway", and only for overridable reasons. */
export function isApprovable(f: FileCheck, anyway: boolean): boolean {
  if (f.verdict !== 'bad') return true;
  return anyway && f.reasons.length > 0 && f.reasons.every((r) => OVERRIDABLE.has(r));
}

/** Longest "E01-E10" range read as every episode between. */
const MAX_RANGE = 10;

export function guessEpisodes(name: string): { season: number | null; episodes: number[]; absolute: number | null } {
  const sxe = /S(\d{1,2})[ ._-]?E(\d{1,3})((?:[ ._-]?-?[ ._-]?E\d{1,3})*)/i.exec(name);
  if (sxe) {
    const episodes = [Number(sxe[2])];
    // "E14-E16" is a range (14, 15, 16); "E01E03" a list. A backwards or very long "range" stays two numbers.
    for (const m of (sxe[3] ?? '').matchAll(/([ ._-]?-?[ ._-]?)E(\d{1,3})/gi)) {
      const n = Number(m[2]);
      const prev = episodes[episodes.length - 1]!;
      if (m[1]!.includes('-') && n > prev && n - prev <= MAX_RANGE) for (let e = prev + 1; e < n; e++) episodes.push(e);
      episodes.push(n);
    }
    return { season: Number(sxe[1]), episodes, absolute: null };
  }
  const nx = /(?<![\dA-Za-z])(\d{1,2})x(\d{2,3})(?![\dA-Za-z])/i.exec(name);
  if (nx) return { season: Number(nx[1]), episodes: [Number(nx[2])], absolute: null };
  const abs = /\s-\s(\d{1,4})(?:v\d+)?(?=[\s[(.]|$)/.exec(name);
  if (abs) return { season: null, episodes: [], absolute: Number(abs[1]) };
  return { season: null, episodes: [], absolute: null };
}
