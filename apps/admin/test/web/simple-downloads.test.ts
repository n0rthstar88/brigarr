import type { FileCheck, HeldJob } from '@brigarr/contracts';
import { describe, expect, it } from 'vitest';
import { simpleFileLine, simpleHeldReason, simpleReasonLines } from '../../src/web/simple/downloads';

const file = (over: Partial<FileCheck> = {}): FileCheck => ({
  path: '/held/x/a.mkv', name: 'a.mkv', verdict: 'pass', reasons: [], language: 'english', audio: ['eng'], subtitles: [],
  resolution: '1920x1080', runtimeMin: 58, expectedMin: 58, notes: [], ...over,
});
const job = (reason: HeldJob['reason'], files: FileCheck[]): HeldJob => ({
  id: 1, nzoId: 'n', name: 'Pack', category: 'tv', app: 'sonarr', downloadId: null, queueId: 1, title: 'Show', reason, status: 'waiting',
  path: '/held/x', files: files.map((f) => ({ ...f, decision: 'none' as const })), heldAt: '2026-11-25T00:00:00Z', approvedAt: null, wouldAutoDelete: false,
});

describe('simpleHeldReason', () => {
  it('subbed names the audio language from the file', () => {
    const f = file({ verdict: 'subbed', language: 'subbed', audio: ['jpn'], subtitles: ['eng'] });
    expect(simpleHeldReason(job('subbed', [f]))).toBe('Japanese audio with English subtitles');
  });
  it('the fixed sentences', () => {
    expect(simpleHeldReason(job('not-verified', []))).toBe("Brigarr couldn't confirm this copy.");
    expect(simpleHeldReason(job('unchecked', []))).toBe("Brigarr couldn't check this when it finished. It will check it again shortly.");
    expect(simpleHeldReason(job('unknown-title', []))).toBe("Brigarr doesn't know what this is yet. Say what it is on the Import screen.");
    expect(simpleHeldReason(job('passed', []))).toBe('Checked ✓ — importing shortly');
  });
  it('bad gives one line per reason', () => {
    const f = file({ verdict: 'bad', reasons: ['length'], runtimeMin: 29, expectedMin: 58 });
    expect(simpleHeldReason(job('bad', [f]))).toBe('Wrong length: 29 min, expected 58');
  });
});

describe('simpleReasonLines', () => {
  it('words every reason', () => {
    expect(simpleReasonLines(file({ verdict: 'bad', reasons: ['resolution'], resolution: '3840x2160' }))).toEqual(['Bigger than 1080p (3840×2160)']);
    expect(simpleReasonLines(file({ name: 'setup.exe', verdict: 'bad', reasons: ['junk'] }))).toEqual(["Leftover files that aren't video (setup.exe)"]);
    expect(simpleReasonLines(file({ verdict: 'bad', reasons: ['sample'] }))).toEqual(['This is a sample']);
    expect(simpleReasonLines(file({ verdict: 'bad', reasons: ['size'] }))).toEqual(['Size looks wrong for its length']);
    expect(simpleReasonLines(file({ verdict: 'bad', reasons: ['other-language'], audio: ['jpn'] }))).toEqual(['Audio is Japanese with no English subtitles']);
  });
});

describe('simpleFileLine', () => {
  it('passes, subbed and not verified', () => {
    expect(simpleFileLine(file())).toBe('Checked ✓');
    expect(simpleFileLine(file({ verdict: 'subbed', language: 'subbed', audio: ['jpn'] }))).toBe('Japanese audio with English subtitles');
    expect(simpleFileLine(file({ verdict: 'not-verified', language: 'not-verified', audio: ['und'] }))).toBe("English audio couldn't be confirmed (the track isn't labelled)");
  });
  it('a bad file also says its language when it is subbed or not confirmed (R21), but not for non-video files', () => {
    const bad = { verdict: 'bad' as const, reasons: ['length' as const], runtimeMin: 29, expectedMin: 58, audio: ['jpn'] };
    expect(simpleFileLine(file({ ...bad, language: 'subbed' }))).toBe('Wrong length: 29 min, expected 58. Also: Japanese audio with English subtitles');
    expect(simpleFileLine(file({ ...bad, language: 'not-verified', audio: ['und'] }))).toBe("Wrong length: 29 min, expected 58. Also: English audio couldn't be confirmed (the track isn't labelled)");
    expect(simpleFileLine(file({ ...bad, language: 'not-verified', name: 'a.iso' }))).toBe('Wrong length: 29 min, expected 58');
  });
});

describe('not-verified says the real reason (final review C2)', () => {
  it('unlabelled audio gets the "isn\'t labelled" line', () => {
    const f = file({ verdict: 'not-verified', language: 'not-verified', audio: ['und'] });
    expect(simpleFileLine(f)).toBe("English audio couldn't be confirmed (the track isn't labelled)");
    expect(simpleHeldReason(job('not-verified', [f]))).toBe("English audio couldn't be confirmed (the track isn't labelled)");
  });
  it('an English file with no picture size says what was missing, not the audio', () => {
    const f = file({ verdict: 'not-verified', language: 'english', notes: ['No video track found'] });
    expect(simpleFileLine(f)).toBe("Couldn't confirm this file: No video track found");
    expect(simpleHeldReason(job('not-verified', [f]))).toBe("Couldn't confirm this file: No video track found");
  });
  it('an original language Brigarr does not know says so', () => {
    const f = file({ verdict: 'not-verified', language: 'not-verified', audio: ['tlh'], notes: ['Original language Klingon is not one Brigarr knows'] });
    expect(simpleFileLine(f)).toBe("Couldn't confirm this file: Original language Klingon is not one Brigarr knows");
  });
  it('a refused or failed import is the headline when every file checked fine', () => {
    const f = file({ notes: ['Import failed — check Radarr'] });
    expect(simpleHeldReason(job('not-verified', [f]))).toBe('Import failed — check Radarr');
    const g = file({ notes: ['Import may be partial — check Sonarr before deciding'] });
    expect(simpleHeldReason(job('not-verified', [g]))).toBe('Import may be partial — check Sonarr before deciding');
  });
});
