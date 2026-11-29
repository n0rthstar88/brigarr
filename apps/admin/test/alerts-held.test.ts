import type { HeldDecision, HeldFile, HeldJob } from '@brigarr/contracts';
import { describe, expect, it } from 'vitest';
import { heldHandlers, heldSources } from '../src/server/alerts/held';
import { openDb } from '../src/server/db';
import { DISCORD_WHO } from '../src/server/discord-actions';

const URL0 = 'https://192.0.2.216:8790';
const TZ = 'America/Los_Angeles';

const file = (name: string, o: Partial<HeldFile> = {}): HeldFile => ({
  path: `/data3/SABNZBD/held/job/${name}`, name, verdict: 'subbed', reasons: [], language: 'subbed', audio: ['jpn'], subtitles: ['eng'],
  resolution: '1080p', runtimeMin: 24, expectedMin: 24, notes: [], decision: 'none', ...o,
});
const job = (id: number, o: Partial<HeldJob> = {}): HeldJob => ({
  id, nzoId: `SABnzbd_nzo_${id}`, name: `Frieren.S01E0${id}.1080p`, category: 'sonarr', app: 'sonarr', downloadId: `d${id}`, queueId: 10 + id,
  title: 'Frieren', reason: 'subbed', status: 'waiting', path: '/data3/SABNZBD/held/job', files: [file(`Frieren.S01E0${id}.mkv`)],
  heldAt: '2026-11-26T20:00:00Z', approvedAt: null, wouldAutoDelete: false, ...o,
});

function world(jobs: HeldJob[], at = new Date('2026-11-26T12:00:00-08:00'), autoDelete = false) {
  const db = openDb(':memory:');
  let clock = at;
  const decided: { id: number; body: HeldDecision; who: string }[] = [];
  const held = {
    list: () => jobs,
    decide: async (id: number, body: HeldDecision, who: { name: string }) => { decided.push({ id, body, who: who.name }); return jobs.find((j) => j.id === id)!; },
    autoDelete: () => autoDelete, setAutoDelete: () => {},
  };
  const make = () => heldSources({ db, held, adminUrl: URL0, tz: TZ, now: () => clock });
  return { db, jobs, held, decided, make, setClock: (d: Date) => { clock = d; } };
}
const firstRun = (w: ReturnType<typeof world>) => { const s = w.make(); for (const x of s) for (const a of x.pending()) x.mark(a.key); return s; };

describe('held alerts', () => {
  it('held buttons need the app and SABnzbd writes', () => {
    const w = world([job(1), job(2, { app: null })]);
    const h = heldHandlers(w.held as never, URL0);
    for (const a of ['held.approve', 'held.anyway', 'held.reject'] as const) {
      expect(h[a].needs!({ type: 'held', id: 1, fingerprint: 'x' })).toEqual(['sonarr', 'sabnzbd']);
      expect(h[a].needs!({ type: 'held', id: 2, fingerprint: 'x' })).toEqual(['sabnzbd', 'sabnzbd']);
    }
  });

  it('first run: copies already waiting are old news', () => {
    const w = world([job(1)]);
    const [held] = w.make();
    expect(held!.pending()).toEqual([]);
    w.jobs.push(job(2));
    expect(held!.pending().map((a) => a.key)).toEqual(['held:2']);
  });

  it('one waiting job, all plain-approvable', () => {
    const w = world([]);
    const [held] = firstRun(w);
    w.jobs.push(job(1, { files: [file('Frieren.S01E01.mkv', { verdict: 'subbed', language: 'subbed' })] }));
    const [a] = held!.pending();
    expect(a).toMatchObject({ key: 'held:1', kind: 'held', group: 'held', content: `⏸️ Held: **Frieren** · subtitled, not dubbed\nFrieren.S01E01.1080p · 1 file`, actions: { about: { type: 'held', id: 1 }, buttons: ['held.approve', 'held.reject'] } });
  });

  it('approve-anyway job', () => {
    const w = world([]);
    const [held] = firstRun(w);
    w.jobs.push(job(1, { reason: 'bad', files: [file('Frieren.S01E01.mkv', { verdict: 'bad', reasons: ['length'], language: 'english' })] }));
    const [a] = held!.pending();
    expect(a!.actions!.buttons).toEqual(['held.anyway', 'held.reject']);
    expect(a!.content).toContain('failed the check: wrong length');
    const h = heldHandlers(w.held as never, URL0);
    const c = h['held.anyway'].confirm;
    expect(typeof c === 'function' ? c(a!.actions!.about) : c).toEqual({ text: 'Import it even though it failed the check (wrong length)?', yes: 'Yes, import it anyway' });
    expect(h['held.anyway'].label).toBe('Approve anyway');
  });

  it('mixed season pack has no buttons', () => {
    const w = world([]);
    const [held] = firstRun(w);
    w.jobs.push(job(1, { files: [file('E01.mkv'), file('E02.mkv', { verdict: 'bad', reasons: ['length'] })] }));
    const [a] = held!.pending();
    expect(a!.actions).toBeUndefined();
    expect(a!.content).toContain(`Open Brigarr to decide: ${URL0}/held`);
  });

  it('a job no app tracks has no buttons', () => {
    const w = world([]);
    const [held] = firstRun(w);
    w.jobs.push(job(1, { queueId: null }));
    expect(held!.pending()[0]!.actions).toBeUndefined();
  });

  it('a job not checked yet waits', () => {
    const w = world([]);
    const [held] = firstRun(w);
    w.jobs.push(job(1, { reason: 'unchecked', files: [] }));
    expect(held!.pending()).toEqual([]);
  });

  it('reject asks first and blocks + searches again', async () => {
    const w = world([job(1, { files: [file('a.mkv'), file('a.nfo', { verdict: 'pass' })] })]);
    const h = heldHandlers(w.held as never, URL0);
    expect(h['held.reject']).toMatchObject({ label: 'Reject and search again', style: 'danger', confirm: { text: 'Reject this copy, block the release and search again?', yes: 'Yes, reject' } });
    const fp = heldSources({ db: w.db, held: w.held as never, adminUrl: URL0, tz: TZ }).length; // sources build fine
    expect(fp).toBe(3);
    const about = { type: 'held' as const, id: 1, fingerprint: 'x' };
    expect(await h['held.reject'].run(about, DISCORD_WHO('1'), {})).toBe('🗑️ Rejected — searching again');
    expect(w.decided).toEqual([{ id: 1, body: { approve: [], approveAnyway: [], reject: ['/data3/SABNZBD/held/job/a.mkv'], blockRelease: true, pickMyself: false }, who: 'The owner (via Discord)' }]);
  });

  it('approve sends every open file', async () => {
    const w = world([job(1, { files: [file('a.mkv'), file('b.mkv', { decision: 'approved' })] })]);
    const h = heldHandlers(w.held as never, URL0);
    expect(await h['held.approve'].run({ type: 'held', id: 1, fingerprint: 'x' }, DISCORD_WHO('1'), {})).toBe('✅ Approved');
    expect(w.decided[0]!.body).toEqual({ approve: ['/data3/SABNZBD/held/job/a.mkv'], approveAnyway: [], reject: [], blockRelease: false, pickMyself: false });
  });

  it('stillValid false when job no longer waiting or files changed', () => {
    const j = job(1);
    const w = world([j]);
    const [held] = firstRun(world([]));
    void held;
    const src = w.make()[0]!;
    w.jobs.length = 0;
    w.jobs.push(job(1));
    const h = heldHandlers(w.held as never, URL0);
    const a = (() => { const s2 = world([]); const [x] = firstRun(s2); s2.jobs.push(job(1)); return x!.pending()[0]!; })();
    expect(h['held.approve'].stillValid(a.actions!.about)).toEqual({ ok: true });
    w.jobs[0] = job(1, { status: 'done' });
    expect(h['held.approve'].stillValid(a.actions!.about)).toEqual({ ok: false, text: 'Already decided in Brigarr.' });
    w.jobs[0] = job(1, { files: [file('Frieren.S01E01.mkv'), file('extra.mkv')] });
    expect(h['held.approve'].stillValid(a.actions!.about)).toEqual({ ok: false, text: `This copy changed — open Brigarr: ${URL0}/held` });
    w.jobs.length = 0;
    expect(h['held.approve'].stillValid(a.actions!.about)).toEqual({ ok: false, text: 'Already decided in Brigarr.' });
    void src;
  });

  it('reminder at 18:00 while any wait', () => {
    const w = world([job(1), job(2), job(3)]);
    const [, reminder] = firstRun(w);
    expect(reminder!.pending()).toEqual([]);
    w.setClock(new Date('2026-11-26T18:00:00-08:00'));
    expect(reminder!.pending()).toEqual([{ key: 'reminder:2026-11-26', kind: 'held-reminder', content: `⏸️ 3 copies still waiting — ${URL0}/held` }]);
    reminder!.mark('reminder:2026-11-26');
    expect(reminder!.pending()).toEqual([]);
    w.setClock(new Date('2026-11-27T18:30:00-08:00'));
    w.jobs.length = 0;
    expect(reminder!.pending()).toEqual([]);
    w.jobs.push(job(4));
    expect(reminder!.pending()[0]!.content).toBe(`⏸️ 1 copy still waiting — ${URL0}/held`);
  });

  it('bad copies the switch deletes post download-failed, not held', () => {
    const w = world([], undefined, true);
    const [held, , failed] = firstRun(w);
    w.jobs.push(job(5, { reason: 'bad', wouldAutoDelete: true, name: 'Movie.2026.2160p', title: 'Movie', files: [file('m.mkv', { verdict: 'bad', reasons: ['size', 'resolution'] })] }));
    expect(held!.pending()).toEqual([]);
    expect(failed!.pending()).toEqual([{ key: 'failed:5', kind: 'download-failed', group: 'download-failed', content: '❌ Check failed: **Movie** · size looks wrong, bigger than 1080p · deleted, searching again' }]);
    expect(failed!.groupText!([1, 2, 3, 4, 5, 6].map(() => failed!.pending()[0]!))).toBe(`❌ 6 downloads failed the check and were searched again — ${URL0}/downloads`);
  });

  it('group text for held', () => {
    const w = world([]);
    const [held] = firstRun(w);
    expect(held!.groupText!(Array.from({ length: 40 }, () => ({ key: 'k', kind: 'held', content: '' })))).toBe(`⏸️ 40 copies held — ${URL0}/held`);
  });
});
