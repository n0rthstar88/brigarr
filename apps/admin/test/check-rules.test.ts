import type { Expectation, FileCheck, ProbeFile, ProbeStream } from '@brigarr/contracts';
import { describe, expect, it } from 'vitest';
import { checkFile, guessEpisodes, isApprovable, isHarmlessName, jobVerdict } from '../src/server/check-rules';

const video = (width = 1920, height = 1080): ProbeStream => ({
  index: 0, type: 'video', codec: 'h264', language: null, title: null, forced: false, width, height,
});
const audio = (language: string | null, index = 1): ProbeStream => ({
  index, type: 'audio', codec: 'aac', language, title: null, forced: false, width: null, height: null,
});
const sub = (language: string | null, extra: Partial<ProbeStream> = {}): ProbeStream => ({
  index: 5, type: 'subtitle', codec: 'subrip', language, title: null, forced: false, width: null, height: null, ...extra,
});
// 58 min, 1.7 GB by default -> about 29 MB/min
const file = (streams: ProbeStream[], extra: Partial<ProbeFile> = {}): ProbeFile => ({
  path: '/d/x.mkv', name: 'x.mkv', bytes: 1_700_000_000, durationSec: 58 * 60, streams, ...extra,
});
const exp = (extra: Partial<Expectation> = {}): Expectation => ({
  kind: 'episode', runtimeMin: 58, episodesInFile: 1, originalLanguage: 'Japanese', ...extra,
});
const fc = (name: string, verdict: FileCheck['verdict'], reasons: FileCheck['reasons'] = []): FileCheck => ({
  path: `/d/${name}`, name, verdict, reasons, language: 'english', audio: [], subtitles: [], resolution: null, runtimeMin: null, expectedMin: null, notes: [],
});

describe('checkFile language', () => {
  it('eng audio passes', () => {
    expect(checkFile(file([video(), audio('eng')]), exp()).verdict).toBe('pass');
  });
  it('en tag counts as English', () => {
    expect(checkFile(file([video(), audio('en')]), exp()).verdict).toBe('pass');
  });
  it('dual audio with eng passes', () => {
    expect(checkFile(file([video(), audio('jpn'), audio('eng', 2)]), exp()).verdict).toBe('pass');
  });
  it('dual audio jpn+und is not-verified', () => {
    expect(checkFile(file([video(), audio('jpn'), audio('und', 2)]), exp()).verdict).toBe('not-verified');
  });
  it('und only is not-verified', () => {
    expect(checkFile(file([video(), audio('und')]), exp()).verdict).toBe('not-verified');
  });
  it('no audio language at all is not-verified', () => {
    expect(checkFile(file([video(), audio(null)]), exp()).verdict).toBe('not-verified');
  });
  it('jpn audio + embedded eng subs on a jpn title is subbed', () => {
    const r = checkFile(file([video(), audio('jpn'), sub('eng')]), exp());
    expect(r.verdict).toBe('subbed');
    expect(r.reasons).toEqual([]);
  });
  it('jpn audio without subs is bad other-language', () => {
    const r = checkFile(file([video(), audio('jpn')]), exp());
    expect(r.verdict).toBe('bad');
    expect(r.reasons).toEqual(['other-language']);
  });
  it('jpn + forced-only eng subs is bad other-language', () => {
    const r = checkFile(file([video(), audio('jpn'), sub('eng', { forced: true })]), exp());
    expect(r.reasons).toEqual(['other-language']);
  });
  it('jpn + eng sub titled "Signs & Songs" is bad other-language', () => {
    const r = checkFile(file([video(), audio('jpn'), sub('eng', { title: 'Signs & Songs' })]), exp());
    expect(r.reasons).toEqual(['other-language']);
  });
  it('jpn audio on a title whose original language is English is bad other-language', () => {
    const r = checkFile(file([video(), audio('jpn'), sub('eng')]), exp({ originalLanguage: 'English' }));
    expect(r.verdict).toBe('bad');
    expect(r.reasons).toEqual(['other-language']);
  });
});

describe('review fixes', () => {
  it('3840x2160 + jpn + eng subs is bad resolution with language subbed', () => {
    const r = checkFile(file([video(3840, 2160), audio('jpn'), sub('eng')]), exp());
    expect(r.verdict).toBe('bad');
    expect(r.reasons).toEqual(['resolution']);
    expect(r.language).toBe('subbed');
  });
  it('4K und-only is bad resolution with language not-verified', () => {
    const r = checkFile(file([video(3840, 2160), audio('und')]), exp());
    expect(r.reasons).toEqual(['resolution']);
    expect(r.language).toBe('not-verified');
  });
  it('other-language is a bad reason and language other-language', () => {
    const r = checkFile(file([video(), audio('jpn')]), exp());
    expect(r.reasons).toEqual(['other-language']);
    expect(r.language).toBe('other-language');
  });
  it("jpn main + eng \"Director's Commentary\" on a jpn title with eng subs is subbed", () => {
    const c = { ...audio('eng', 2), title: "Director's Commentary" };
    const r = checkFile(file([video(), audio('jpn'), c, sub('eng')]), exp());
    expect(r.verdict).toBe('subbed');
  });
  it('jpn main + eng "Commentary" without subs is bad other-language', () => {
    const c = { ...audio('eng', 2), title: 'Commentary' };
    const r = checkFile(file([video(), audio('jpn'), c]), exp());
    expect(r.reasons).toEqual(['other-language']);
  });
  it('Portuguese title + por audio + eng subs is subbed', () => {
    const r = checkFile(file([video(), audio('por'), sub('eng')]), exp({ originalLanguage: 'Portuguese' }));
    expect(r.verdict).toBe('subbed');
  });
  it('unmapped original language "Klingon" with tlh audio is not-verified', () => {
    const r = checkFile(file([video(), audio('tlh'), sub('eng')]), exp({ originalLanguage: 'Klingon' }));
    expect(r.verdict).toBe('not-verified');
    expect(r.reasons).toEqual([]);
  });
  it('app runtime 0 is not checked', () => {
    const r = checkFile(file([video(), audio('eng')], { durationSec: 29 * 60, bytes: 900_000_000 }), exp({ runtimeMin: 0 }));
    expect(r.verdict).toBe('pass');
    expect(r.notes).toContain('Sonarr/Radarr has no runtime');
  });
  it('video file with no video stream is not-verified', () => {
    const r = checkFile(file([audio('eng')]), exp());
    expect(r.verdict).toBe('not-verified');
    expect(r.notes).toContain('No video track found');
  });
  it('video stream without width/height is not-verified', () => {
    const v = { ...video(), width: null, height: null };
    expect(checkFile(file([v, audio('eng')]), exp()).verdict).toBe('not-verified');
  });
});

describe('checkFile resolution', () => {
  const res = (w: number, h: number) => checkFile(file([video(w, h), audio('eng')]), exp());
  it('3840x2160 is bad resolution', () => {
    const r = res(3840, 2160);
    expect(r.verdict).toBe('bad');
    expect(r.reasons).toEqual(['resolution']);
  });
  it('1920x1080 passes', () => expect(res(1920, 1080).verdict).toBe('pass'));
  it('1936x1088 passes (tolerance)', () => expect(res(1936, 1088).verdict).toBe('pass'));
  it('1941x1080 is bad resolution', () => expect(res(1941, 1080).reasons).toEqual(['resolution']));
  // 4:3 PAL upscales (576 x 2) are taller than 1080 but smaller than 1080p (As Told By Ginger, 2026-12-09).
  it('1440x1152 passes (4:3 PAL upscale)', () => expect(res(1440, 1152).verdict).toBe('pass'));
  it('1416x1152 passes', () => expect(res(1416, 1152).verdict).toBe('pass'));
  it('1440x1080 passes', () => expect(res(1440, 1080).verdict).toBe('pass'));
  it('2560x1080 (ultrawide) is bad resolution', () => expect(res(2560, 1080).reasons).toEqual(['resolution']));
  it('1920x1200 is bad resolution', () => expect(res(1920, 1200).reasons).toEqual(['resolution']));
  it('2560x1440 is bad resolution', () => expect(res(2560, 1440).reasons).toEqual(['resolution']));
});

describe('checkFile runtime', () => {
  const st = [video(), audio('eng')];
  it('runtime 52 of expected 58 passes (within 10%)', () => {
    // 52.5 min (shown as 52): 9.5 % short of 58
    const r = checkFile(file(st, { durationSec: 52.5 * 60, bytes: 1_500_000_000 }), exp());
    expect(r.verdict).toBe('pass');
  });
  it('runtime 29 of 58 is bad length', () => {
    const r = checkFile(file(st, { durationSec: 29 * 60, bytes: 900_000_000 }), exp());
    expect(r.verdict).toBe('bad');
    expect(r.reasons).toEqual(['length']);
  });
  it('double episode S01E01E02 at 2x runtime passes', () => {
    const r = checkFile(file(st, { durationSec: 116 * 60, bytes: 3_400_000_000 }), exp({ episodesInFile: 2 }));
    expect(r.verdict).toBe('pass');
    expect(r.expectedMin).toBe(116);
  });
  it('app runtime null is not checked and notes "Sonarr/Radarr has no runtime"', () => {
    const r = checkFile(file(st, { durationSec: 29 * 60, bytes: 900_000_000 }), exp({ runtimeMin: null }));
    expect(r.verdict).toBe('pass');
    expect(r.notes).toContain('Sonarr/Radarr has no runtime');
  });
});

describe('checkFile size', () => {
  const st = [video(), audio('eng')];
  it('1 MB/min is bad size', () => {
    const r = checkFile(file(st, { bytes: 58_000_000 }), exp());
    expect(r.verdict).toBe('bad');
    expect(r.reasons).toEqual(['size']);
  });
  it('a big file passes: 200 MB/min, 11.6 GB (James 2026-11-27: no upper limit below 30 GB)', () => {
    const r = checkFile(file(st, { bytes: 11_600_000_000 }), exp());
    expect(r.verdict).toBe('pass');
    expect(r.reasons).toEqual([]);
  });
  it('Home Alone live case passes: 16.35 GB for 103 min', () => {
    const r = checkFile(file(st, { bytes: 16_350_223_280, durationSec: 103 * 60 }), exp({ runtimeMin: 103 }));
    expect(r.reasons).not.toContain('size');
  });
  it('over 30 GB is bad size', () => {
    const r = checkFile(file(st, { bytes: 30_000_000_001 }), exp());
    expect(r.reasons).toEqual(['size']);
  });
  it('null duration skips length and size with a note', () => {
    const r = checkFile(file(st, { durationSec: null, bytes: 58_000_000 }), exp());
    expect(r.verdict).toBe('pass');
    expect(r.notes.length).toBeGreaterThan(0);
  });
});

describe('checkFile sample and junk', () => {
  it('a file named x.sample.mkv is bad sample and not approvable even with anyway', () => {
    const r = checkFile(file([video(), audio('eng')], { name: 'x.sample.mkv' }), exp());
    expect(r.verdict).toBe('bad');
    expect(r.reasons).toContain('sample');
    expect(isApprovable(r, true)).toBe(false);
  });
  it('job with setup.exe is bad junk', () => {
    const r = checkFile(file([], { name: 'setup.exe', path: '/d/setup.exe' }), exp());
    expect(r.reasons).toEqual(['junk']);
    const j = jobVerdict([fc('a.mkv', 'pass'), r]);
    expect(j).toEqual({ verdict: 'held', reason: 'bad' });
    expect(isApprovable(r, true)).toBe(false);
  });
  it('job with only .nfo files is bad junk', () => {
    expect(jobVerdict([fc('info.nfo', 'pass')])).toEqual({ verdict: 'held', reason: 'bad' });
    expect(jobVerdict([])).toEqual({ verdict: 'held', reason: 'bad' });
  });
  it('treats the word sample inside another word as fine', () => {
    expect(checkFile(file([video(), audio('eng')], { name: 'Samplerate.Show.S01E01.mkv' }), exp()).verdict).toBe('pass');
  });
  it('zip, 7z and executables stay junk', () => {
    for (const name of ['x.zip', 'x.7z', 'x.exe', 'x.lnk']) expect(checkFile(file([], { name }), exp()).reasons, name).toEqual(['junk']);
  });
});

describe('leftover RAR parts (old-style .rNN sets SABnzbd keeps after unpacking)', () => {
  const parts = ['z.nation.s03e14.rar', 'z.nation.s03e14.r00', 'z.nation.s03e14.r02', 'z.nation.s03e14.r69', 'big.r100', 'x.part01.rar', 'X.R05'];
  it('a RAR part is a harmless side file with a leftover note, not junk', () => {
    for (const name of parts) {
      const r = checkFile(file([], { name }), exp());
      expect(r.verdict, name).toBe('pass');
      expect(r.reasons, name).toEqual([]);
      expect(r.notes, name).toContain('Leftover archive part');
      expect(isHarmlessName(name), name).toBe(true);
    }
  });
  it('an unpacked episode next to its RAR parts passes (the Z Nation S03E14 case)', () => {
    const files = [fc('Z.Nation.S03E14.mkv', 'pass'), ...parts.map((n) => checkFile(file([], { name: n, path: `/d/${n}` }), exp()))];
    expect(jobVerdict(files)).toEqual({ verdict: 'pass', reason: null });
  });
  it('RAR parts with no video (unpack failed) are still held bad', () => {
    const files = parts.map((n) => checkFile(file([], { name: n, path: `/d/${n}` }), exp()));
    expect(jobVerdict(files)).toEqual({ verdict: 'held', reason: 'bad' });
  });
  it('not every r-something extension is a RAR part', () => {
    for (const name of ['x.rm', 'x.r', 'x.r0', 'x.rmvb']) expect(isHarmlessName(name), name).toBe(false);
  });
});

describe('checkFile file kinds (R32: fail closed on unknown extensions)', () => {
  it('known-harmless files pass with a note and are not treated as video', () => {
    for (const name of ['info.nfo', 'a.srt', 'a.ass', 'a.ssa', 'a.sub', 'a.idx', 'a.sup', 'a.vtt', 'a.txt', 'a.jpg', 'a.jpeg', 'a.png', 'a.sfv', 'a.md5', 'a.nzb', 'a.par2', 'a.url', 'A.NFO']) {
      const r = checkFile(file([], { name }), exp());
      expect(r.verdict, name).toBe('pass');
      expect(r.notes, name).toContain('Not a video file');
    }
  });
  it('a .mpg episode with English audio is checked as video', () => {
    const r = checkFile(file([video(3840, 2160), audio('eng')], { name: 'Show.S01E02.mpg' }), exp());
    expect(r.verdict).toBe('bad');
    expect(r.reasons).toEqual(['resolution']);
  });
  it('a .wmv with a video stream passes like any video', () => {
    expect(checkFile(file([video(), audio('eng')], { name: 'Movie.wmv' }), exp()).verdict).toBe('pass');
  });
  it('a non-video extension is never bad for length/size/resolution, only not-verified', () => {
    const poster = checkFile(file([video(2000, 3000)], { name: 'poster.webp', bytes: 2_000_000, durationSec: null }), exp());
    expect(poster.verdict).toBe('not-verified');
    const song = checkFile(file([video(600, 600), audio('eng')], { name: 'theme.mp3', bytes: 8_000_000, durationSec: 240 }), exp());
    expect(song.verdict).toBe('not-verified');
    // Junk and samples stay bad whatever the extension.
    expect(checkFile(file([video(), audio('eng')], { name: 'x.sample.mpg' }), exp()).verdict).toBe('bad');
    // Known video extensions are still bad.
    expect(checkFile(file([video(3840, 2160), audio('eng')], { name: 'x.mkv' }), exp()).verdict).toBe('bad');
  });
  it('an unknown extension with no video stream is not-verified', () => {
    for (const name of ['Show.S01E02.iso', 'track.mp3', 'thing.xyz', 'noext']) {
      const r = checkFile(file([audio('eng')], { name, bytes: 1_000, durationSec: 58 * 60 }), exp());
      expect(r.verdict, name).toBe('not-verified');
      expect(r.reasons, name).toEqual([]);
      expect(r.language, name).toBe('not-verified');
    }
  });
});

describe('jobVerdict', () => {
  it('a .wmv with a video stream counts as video for jobVerdict', () => {
    expect(jobVerdict([fc('Movie.wmv', 'pass'), fc('info.nfo', 'pass')])).toEqual({ verdict: 'pass', reason: null });
  });
  it('an .iso the probe could not read is not-verified, not bad', () => {
    expect(jobVerdict([fc('Movie.iso', 'not-verified')])).toEqual({ verdict: 'held', reason: 'not-verified' });
  });
  it('only harmless files is still bad (no video)', () => {
    expect(jobVerdict([fc('a.srt', 'pass'), fc('b.jpg', 'pass')])).toEqual({ verdict: 'held', reason: 'bad' });
  });
  it('3 pass + 1 subbed = held subbed', () => {
    const f = [fc('1.mkv', 'pass'), fc('2.mkv', 'pass'), fc('3.mkv', 'pass'), fc('4.mkv', 'subbed')];
    expect(jobVerdict(f)).toEqual({ verdict: 'held', reason: 'subbed' });
  });
  it('pass + bad = held bad', () => {
    expect(jobVerdict([fc('1.mkv', 'pass'), fc('2.mkv', 'bad', ['size'])])).toEqual({ verdict: 'held', reason: 'bad' });
  });
  it('not-verified outranks subbed', () => {
    expect(jobVerdict([fc('1.mkv', 'subbed'), fc('2.mkv', 'not-verified')])).toEqual({ verdict: 'held', reason: 'not-verified' });
  });
  it('all pass = pass', () => {
    expect(jobVerdict([fc('1.mkv', 'pass'), fc('2.mkv', 'pass')])).toEqual({ verdict: 'pass', reason: null });
  });
});

describe('isApprovable', () => {
  it('length/resolution/size only with anyway; subbed and not-verified without', () => {
    for (const r of ['length', 'resolution', 'size'] as const) {
      expect(isApprovable(fc('a.mkv', 'bad', [r]), false)).toBe(false);
      expect(isApprovable(fc('a.mkv', 'bad', [r]), true)).toBe(true);
    }
    expect(isApprovable(fc('a.mkv', 'bad', ['other-language']), true)).toBe(false);
    expect(isApprovable(fc('a.mkv', 'bad', ['size', 'junk']), true)).toBe(false);
    expect(isApprovable(fc('a.mkv', 'subbed'), false)).toBe(true);
    expect(isApprovable(fc('a.mkv', 'not-verified'), false)).toBe(true);
    expect(isApprovable(fc('a.mkv', 'pass'), false)).toBe(true);
  });
});

describe('guessEpisodes', () => {
  it('guessEpisodes S01E01E02', () => {
    expect(guessEpisodes('Show.S01E01E02.1080p.mkv')).toEqual({ season: 1, episodes: [1, 2], absolute: null });
    expect(guessEpisodes('Show S01E01-E02 1080p')).toEqual({ season: 1, episodes: [1, 2], absolute: null });
  });
  // A dash is a range (As Told By Ginger S01E14-E16, a TV movie, was read as E14 + E16 on 2026-12-09).
  it('guessEpisodes S01E14-E16 is a range', () => {
    expect(guessEpisodes('As.Told.By.Ginger.S01E14-E16.The.Summer.Of.Camp.Caprice.576p.mp4')).toEqual({ season: 1, episodes: [14, 15, 16], absolute: null });
    expect(guessEpisodes('Show.S03E18-E20.mkv').episodes).toEqual([18, 19, 20]);
  });
  it('guessEpisodes without a dash is a list, not a range', () => {
    expect(guessEpisodes('Show.S01E01E03.mkv').episodes).toEqual([1, 3]);
  });
  it('guessEpisodes ignores a backwards or huge range', () => {
    expect(guessEpisodes('Show.S01E05-E03.mkv').episodes).toEqual([5, 3]);
    expect(guessEpisodes('Show.S01E01-E99.mkv').episodes).toEqual([1, 99]);
  });
  it('guessEpisodes 1x02', () => {
    expect(guessEpisodes('Show 1x02 720p')).toEqual({ season: 1, episodes: [2], absolute: null });
  });
  it('guessEpisodes " - 29 " absolute', () => {
    expect(guessEpisodes('[SubsPlease] Sousou no Frieren - 29 (1080p)')).toEqual({ season: null, episodes: [], absolute: 29 });
  });
  it('guessEpisodes no match', () => {
    expect(guessEpisodes('Some.Movie.2019.1920x1080.x264')).toEqual({ season: null, episodes: [], absolute: null });
  });
});

describe('checkFile length with the episode runtime', () => {
  // Live 2026-11-29: The Punisher S02E13 runs 57.7 min, series runtime 52, Sonarr's own episode runtime 57.
  const finale = file([video(), audio('eng')], { durationSec: 57.7 * 60 });
  it('the series runtime alone holds a long finale for length', () => {
    expect(checkFile(finale, exp({ runtimeMin: 52, originalLanguage: 'English' })).reasons).toEqual(['length']);
  });
  it('the episode runtime wins over the series runtime', () => {
    const r = checkFile(finale, exp({ runtimeMin: 52, fileRuntimeMin: 57, originalLanguage: 'English' }));
    expect(r.reasons).toEqual([]);
    expect(r.expectedMin).toBe(57);
  });
  it('a null or zero episode runtime falls back to the series runtime', () => {
    for (const fileRuntimeMin of [null, 0]) {
      expect(checkFile(finale, exp({ runtimeMin: 52, fileRuntimeMin, originalLanguage: 'English' })).expectedMin).toBe(52);
    }
  });
  it('a wrong episode runtime still holds', () => {
    expect(checkFile(finale, exp({ runtimeMin: 52, fileRuntimeMin: 30, originalLanguage: 'English' })).reasons).toEqual(['length']);
  });
});
