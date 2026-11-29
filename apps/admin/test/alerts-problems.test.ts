import type { Problem } from '@brigarr/contracts';
import { describe, expect, it } from 'vitest';
import { indexersSource, problemHandlers, problemsSource } from '../src/server/alerts/problems';
import { openDb } from '../src/server/db';
import { DISCORD_WHO } from '../src/server/discord-actions';

const URL0 = 'https://192.0.2.216:8790';
const prob = (id: number, o: Partial<Problem> = {}): Problem => ({
  id, kind: 'unowned-folder', subject: `folder:${id}`, title: `Folder ${id}`, summary: 'Empty folder left behind', why: '', evidence: {}, fixes: [], deletable: [], manualSteps: [],
  state: 'open', fingerprint: `fp${id}`, firstSeen: '', lastSeen: '', reopened: false, dismissedBy: null, dismissNote: null, note: null, ...o,
} as Problem);

function world(list: Problem[]) {
  const db = openDb(':memory:');
  const dismissed: { id: number; note: string | undefined; who: string }[] = [];
  const problems = {
    list: (f: string) => (f === 'open' ? list.filter((p) => p.state === 'open') : list),
    get: (id: number) => { const p = list.find((x) => x.id === id); if (!p) throw new Error('not found'); return p; },
    dismiss: (id: number, note: string | undefined, who: { name: string }) => { dismissed.push({ id, note, who: who.name }); return list.find((x) => x.id === id)!; },
  };
  const src = problemsSource({ db, problems, adminUrl: URL0 });
  src.pending(); // first run: already open = old news
  return { list, src, dismissed, h: problemHandlers(problems)['problem.fine'] };
}

describe('problem alerts', () => {
  it('new problems get This is fine', () => {
    const w = world([prob(1)]);
    w.list.push(prob(2));
    expect(w.src.pending()).toEqual([{ key: 'problem:2', kind: 'problems', group: 'problems', content: '🔎 Problem: **Folder 2** · Empty folder left behind', actions: { about: { type: 'problem', id: 2, fingerprint: 'fp2' }, buttons: ['problem.fine'] } }]);
    expect(w.h.label).toBe('This is fine');
  });

  it('group text for more than 5', () => {
    const w = world([]);
    expect(w.src.groupText!(Array.from({ length: 12 }, () => ({ key: 'k', kind: 'problems', content: '' })))).toBe(`🔎 12 new problems — ${URL0}/problems`);
  });

  it("This is fine dismisses with note 'via Discord'", async () => {
    const w = world([prob(1)]);
    expect(await w.h.run({ type: 'problem', id: 1, fingerprint: 'fp1' }, DISCORD_WHO('1'), {})).toBe('👍 Marked fine');
    expect(w.dismissed).toEqual([{ id: 1, note: 'via Discord', who: 'The owner (via Discord)' }]);
  });

  it('problem fixed or changed meanwhile', () => {
    const w = world([prob(1)]);
    const about = { type: 'problem' as const, id: 1, fingerprint: 'fp1' };
    expect(w.h.stillValid(about)).toEqual({ ok: true });
    w.list[0] = prob(1, { state: 'fixed' });
    expect(w.h.stillValid(about)).toEqual({ ok: false, text: 'Already fixed in Brigarr.' });
    w.list[0] = prob(1, { state: 'dismissed', dismissedBy: 'Robin' });
    expect(w.h.stillValid(about)).toEqual({ ok: false, text: 'Already marked fine in Brigarr by Robin.' });
    w.list[0] = prob(1, { fingerprint: 'other' });
    expect(w.h.stillValid(about)).toEqual({ ok: false, text: 'This problem changed — open Brigarr.' });
  });
});

describe('indexer failing alerts (phase 8c)', () => {
  it('a failing indexer goes under its own switch, not Problems found', () => {
    const db = openDb(':memory:');
    const list: Problem[] = [];
    const problems = { list: (f: string) => (f === 'open' ? list.filter((p) => p.state === 'open') : list) };
    const general = problemsSource({ db, problems, adminUrl: URL0 });
    const ix = indexersSource({ db, problems, adminUrl: URL0 });
    general.pending(); ix.pending(); // first runs
    list.push(prob(5, { kind: 'indexer-failing', subject: 'indexer:3', title: 'NzbPlanet', summary: 'Prowlarr has stopped using this indexer' }), prob(6));
    expect(ix.kind).toBe('indexers');
    expect(ix.pending()).toEqual([{ key: 'problem:5:', kind: 'indexers', group: 'indexers', content: `🔌 Indexer failing: **NzbPlanet** · Prowlarr has stopped using this indexer — ${URL0}/settings/indexers`, actions: { about: { type: 'problem', id: 5, fingerprint: 'fp5' }, buttons: ['problem.fine'] } }]);
    expect(general.pending().map((a) => a.key)).toEqual(['problem:6']);
  });
});
