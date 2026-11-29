import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PathError, heldDirFor, listJob, probeFile, resolveInRoots, type Runner } from '../src/server/probe';

let tmp: string;
beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'brigarr-probe-')));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

describe('probeFile', () => {
  it('maps ffprobe json to ProbeFile', async () => {
    const f = join(tmp, 'ep.mkv');
    writeFileSync(f, 'abc');
    const json = readFileSync(join(__dirname, 'fixtures/ffprobe/episode.json'), 'utf8');
    const p = await probeFile(f, async () => json);
    expect(p).toMatchObject({ path: f, name: 'ep.mkv', bytes: 3, durationSec: 1421.482 });
    expect(p.streams).toEqual([
      { index: 0, type: 'video', codec: 'h264', language: null, title: null, forced: false, width: 1920, height: 1080 },
      { index: 1, type: 'audio', codec: 'aac', language: 'eng', title: 'English 5.1', forced: false, width: null, height: null },
      { index: 2, type: 'audio', codec: 'aac', language: 'jpn', title: null, forced: false, width: null, height: null },
      { index: 3, type: 'audio', codec: 'aac', language: null, title: null, forced: false, width: null, height: null },
      { index: 4, type: 'subtitle', codec: 'subrip', language: 'eng', title: 'Forced', forced: true, width: null, height: null },
      { index: 5, type: 'other', codec: 'ttf', language: null, title: null, forced: false, width: null, height: null },
    ]);
  });

  it('attached_pic stream maps to other', async () => {
    const f = join(tmp, 'song.mp3');
    writeFileSync(f, 'abc');
    const json = JSON.stringify({
      streams: [
        { index: 0, codec_type: 'audio', codec_name: 'mp3', tags: { language: 'eng' }, disposition: { attached_pic: 0 } },
        { index: 1, codec_type: 'video', codec_name: 'mjpeg', width: 600, height: 600, disposition: { attached_pic: 1 } },
        { index: 2, codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, disposition: { attached_pic: 0 } },
      ],
      format: { duration: '240.0' },
    });
    const p = await probeFile(f, async () => json);
    expect(p.streams.map((s) => s.type)).toEqual(['audio', 'other', 'video']);
  });

  it('probes a file whose name starts with a dash and has brackets', async () => {
    const dir = join(tmp, 'r');
    mkdirSync(dir);
    const f = join(dir, '-[SubsPlease] x (1080p).mkv');
    writeFileSync(f, 'abc');
    let seen: { file: string; args: string[]; timeoutMs: number } | undefined;
    const run: Runner = async (file, args, opts) => {
      seen = { file, args, timeoutMs: opts.timeoutMs };
      return '{"streams":[],"format":{}}';
    };
    const p = await probeFile(f, run);
    expect(seen?.file).toBe('ffprobe');
    expect(seen?.args.slice(-2)).toEqual(['--', f]);
    // Downloads are untrusted: a playlist or concat file may only ever read local files (final review).
    expect(seen?.args.slice(0, 4)).toEqual(['-v', 'error', '-protocol_whitelist', 'file']);
    expect(seen?.args).toContain('json');
    expect(seen?.timeoutMs).toBe(30_000);
    expect(p.name).toBe('-[SubsPlease] x (1080p).mkv');
    expect(p.durationSec).toBeNull();
  });
});

describe('resolveInRoots', () => {
  it('refuses paths outside the roots and symlinks out', async () => {
    const root = join(tmp, 'root');
    mkdirSync(join(root, 'sub'), { recursive: true });
    symlinkSync('/etc', join(root, 'escape'));
    symlinkSync(join(tmp, 'sibling'), join(root, 'dangling'));
    mkdirSync(join(tmp, 'root-evil'));
    await expect(resolveInRoots(join(root, '..', 'x'), [root])).rejects.toBeInstanceOf(PathError);
    await expect(resolveInRoots(join(root, 'escape'), [root])).rejects.toBeInstanceOf(PathError);
    await expect(resolveInRoots(join(root, 'escape', 'passwd'), [root])).rejects.toBeInstanceOf(PathError);
    await expect(resolveInRoots(join(root, 'dangling'), [root])).rejects.toBeInstanceOf(PathError);
    await expect(resolveInRoots(join(tmp, 'root-evil'), [root])).rejects.toBeInstanceOf(PathError);
    await expect(resolveInRoots(join(root, 'sub'), [root])).resolves.toBe(join(root, 'sub'));
    await expect(resolveInRoots(root, [root])).resolves.toBe(root);
  });
});

describe('listJob', () => {
  it('reports symlinks and special files without following them', async () => {
    const job = join(tmp, 'job');
    mkdirSync(join(job, 'Subs'), { recursive: true });
    writeFileSync(join(job, '-[A] b.mkv'), '12345');
    writeFileSync(join(job, 'Subs', 'x.srt'), '12');
    symlinkSync('/etc/passwd', join(job, 'link.mkv'));
    symlinkSync('/etc', join(job, 'linkdir'));
    execFileSync('mkfifo', [join(job, 'pipe')]);
    const files = (await listJob(job)).sort((a, b) => a.path.localeCompare(b.path));
    expect(files).toEqual([
      { path: join(job, '-[A] b.mkv'), name: '-[A] b.mkv', bytes: 5, kind: 'file' },
      { path: join(job, 'link.mkv'), name: 'link.mkv', bytes: 0, kind: 'link' },
      { path: join(job, 'linkdir'), name: 'linkdir', bytes: 0, kind: 'link' },
      { path: join(job, 'pipe'), name: 'pipe', bytes: 0, kind: 'other' },
      { path: join(job, 'Subs', 'x.srt'), name: 'x.srt', bytes: 2, kind: 'file' },
    ]);
  });
});

describe('heldDirFor', () => {
  const roots = {
    complete: ['/data3/SABNZBD/complete', '/data1/SABNZBD/complete'],
    held: { '/data3/SABNZBD/complete': '/data3/SABNZBD/held', '/data1/SABNZBD/complete': '/data1/SABNZBD/held' },
  };
  it('maps /data3/SABNZBD/complete/shows/job to /data3/SABNZBD/held', () => {
    expect(heldDirFor('/data3/SABNZBD/complete/shows/job', roots)).toBe('/data3/SABNZBD/held');
    expect(heldDirFor('/data1/SABNZBD/complete/job', roots)).toBe('/data1/SABNZBD/held');
  });
  it('throws PathError outside every complete root', () => {
    expect(() => heldDirFor('/data3/SABNZBD/held/job', roots)).toThrow(PathError);
    expect(() => heldDirFor('/data3/SABNZBD/complete/../x', roots)).toThrow(PathError);
    expect(() => heldDirFor('/data3/SABNZBD/complete-evil/job', roots)).toThrow(PathError);
  });
});
