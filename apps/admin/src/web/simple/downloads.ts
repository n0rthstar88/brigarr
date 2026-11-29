// Plain wording for held copies (Simple mode). Pure: no I/O.
import { LANGUAGE_CODES, type FileCheck, type HeldJob } from '@brigarr/contracts';

/** Held jobs that wait for James (the sidebar badge): "passed" rows import by themselves. */
export const heldCount = (jobs: readonly HeldJob[]): number => jobs.filter((j) => j.status === 'waiting' && j.reason !== 'passed').length;

export const NOT_VERIFIED_LINE = "English audio couldn't be confirmed (the track isn't labelled)";
export const UNCHECKED_LINE = "Brigarr couldn't check this when it finished. It will check it again shortly.";
export const UNKNOWN_TITLE_LINE = "Brigarr doesn't know what this is yet. Say what it is on the Import screen.";
export const PASSED_LINE = 'Checked ✓ — importing shortly';
export const WOULD_AUTO_DELETE_LINE = 'Would be deleted automatically if that was turned on.';

const VIDEO_EXT = /\.(mkv|mk3d|mp4|m4v|avi|ts|m2ts|mts|webm|wmv|asf|mov|mpg|mpeg|m2v|vob|flv|ogm|divx|xvid|3gp|rmvb)$/i;
/** Side files (subtitles, pictures, checksums...) need no decision. Mirrors the server's list. */
const SIDE_EXT = /\.(nfo|srt|ass|ssa|sub|idx|sup|vtt|txt|jpg|jpeg|png|sfv|md5|nzb|par2|url)$/i;
export const isVideoFile = (name: string): boolean => VIDEO_EXT.test(name);
export const isSideFile = (name: string): boolean => SIDE_EXT.test(name);

const ENGLISH = new Set(LANGUAGE_CODES.English);

/** "jpn" -> "Japanese"; a code Brigarr doesn't know stays as it is. */
export function languageName(code: string): string {
  const lower = code.toLowerCase();
  return Object.entries(LANGUAGE_CODES).find(([, codes]) => codes.includes(lower))?.[0] ?? code;
}

/** The audio languages of a file that aren't English or unlabelled, as names. */
function otherAudio(f: FileCheck): string[] {
  return [...new Set(f.audio.filter((c) => !ENGLISH.has(c.toLowerCase()) && c.toLowerCase() !== 'und').map(languageName))];
}

/** Audio with no language label at all (ffprobe gives no tag, or `und`): the one case the "isn't labelled" line fits. */
const unlabelledAudio = (f: FileCheck): boolean =>
  f.audio.length === 0 || f.audio.every((c) => c.toLowerCase() === 'und' || c === '');

/** A not-verified file in plain words: the unlabelled-audio sentence only when that is the cause, else the check's own note. */
function notVerifiedLine(f: FileCheck): string {
  if (f.language === 'not-verified' && unlabelledAudio(f)) return NOT_VERIFIED_LINE;
  const note = f.notes.find((n) => n.trim() !== '');
  return note ? `Couldn't confirm this file: ${note}` : "Brigarr couldn't confirm this file.";
}

const subbedLine = (f: FileCheck): string => {
  const langs = otherAudio(f);
  return `${langs.length ? `${langs.join(' and ')} audio` : 'Audio in another language'} with English subtitles`;
};

/** One line per reason a file is bad. */
export function simpleReasonLines(f: FileCheck): string[] {
  return f.reasons.map((r) => {
    switch (r) {
      case 'length': return `Wrong length: ${Math.round(f.runtimeMin ?? 0)} min, expected ${Math.round(f.expectedMin ?? 0)}`;
      case 'resolution': return `Bigger than 1080p (${(f.resolution ?? '?').replace('x', '×')})`;
      case 'junk': return `Leftover files that aren't video (${f.name})`;
      case 'sample': return 'This is a sample';
      case 'size': return 'Size looks wrong for its length';
      case 'other-language': {
        const langs = otherAudio(f);
        return `Audio is ${langs.length ? langs.join(' and ') : 'in another language'} with no English subtitles`;
      }
    }
  });
}

/** The language result as a sentence, or null when English (or a non-video file, where `language` is a placeholder). */
export function simpleLanguageLine(f: FileCheck): string | null {
  if (!isVideoFile(f.name)) return null;
  if (f.language === 'subbed') return subbedLine(f);
  if (f.language === 'not-verified') return notVerifiedLine(f);
  return null;
}

/** What to say about one file: its checks in plain words. */
export function simpleFileLine(f: FileCheck): string {
  if (f.verdict === 'bad') {
    const also = simpleLanguageLine(f);
    return `${simpleReasonLines(f).join('. ')}${also ? `. Also: ${also}` : ''}`;
  }
  if (f.verdict === 'subbed') return subbedLine(f);
  if (f.verdict === 'not-verified') return notVerifiedLine(f);
  return 'Checked ✓';
}

/** Why the job is held, in plain words. */
export function simpleHeldReason(job: HeldJob): string {
  switch (job.reason) {
    case 'subbed': {
      const f = job.files.find((x) => x.language === 'subbed') ?? job.files.find((x) => x.verdict === 'subbed');
      return f ? subbedLine(f) : 'Audio in another language with English subtitles';
    }
    case 'not-verified': {
      // A file that couldn't be confirmed, else the note that made the whole job wait (a refused or failed import).
      const f = job.files.find((x) => x.verdict === 'not-verified');
      if (f) return notVerifiedLine(f);
      const note = job.files.flatMap((x) => x.notes).find((n) => n.trim() !== '');
      return note ?? "Brigarr couldn't confirm this copy.";
    }
    case 'unchecked': return UNCHECKED_LINE;
    case 'unknown-title': return UNKNOWN_TITLE_LINE;
    case 'passed': return PASSED_LINE;
    case 'bad': {
      const lines = job.files.filter((f) => f.verdict === 'bad').flatMap(simpleReasonLines);
      return [...new Set(lines)].join('; ');
    }
  }
}
