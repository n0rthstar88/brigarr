import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { DeletePreview, Problem, ProblemRun } from '@brigarr/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProblemsPage } from '../../src/web/pages/Problems';
import { mockFetch, renderSimple } from './fixtures';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const problem = (over: Partial<Problem> = {}): Problem => ({
  id: 3, kind: 'unowned-folder', subject: 'folder:/data/media-server/anime/akira (1988)', title: 'Akira (1988)',
  summary: 'A folder no app knows about', why: '/data/Media-Server/Anime/Akira (1988) holds 1 video file, but neither Sonarr nor Radarr has an entry for it.',
  evidence: { folder: '/data/media-server/anime/akira (1988)', path: '/data/Media-Server/Anime/Akira (1988)', videos: ['Akira.ITA.mkv:20400000000'] },
  fixes: [{ id: 'link-folder', label: 'Add this folder to Sonarr or Radarr' }], deletable: [], manualSteps: ['Delete it by hand on the media server.', '/data/Media-Server/Anime/Akira (1988)'],
  state: 'open', fingerprint: 'f1', firstSeen: '2026-11-25T04:00:00.000Z', lastSeen: '2026-11-25T04:00:00.000Z', reopened: false,
  dismissedBy: null, dismissNote: null, note: null, ...over,
});
const wrongShow = problem({
  id: 5, kind: 'wrong-type', subject: 'title:sonarr:4', title: 'War of the Worlds (1988)', summary: 'A different show\'s episodes are in "Grave of the Fireflies (1988)"',
  why: 'Sonarr show "War of the Worlds (1988)" points at a folder named after another title.', evidence: { entry: 'sonarr:4', path: '/data/Media-Server/Anime/Grave of the Fireflies (1988)' },
  fixes: [{ id: 'unlink', label: 'Remove Sonarr show "War of the Worlds (1988)" from Sonarr (keeps its files)', target: { app: 'sonarr', id: 4 } }],
  deletable: [{ path: '/data/x/S01E01.mkv', bytes: 700, app: 'sonarr', titleId: 4, fileId: null }, { path: '/data/x/S01E02.mkv', bytes: 800, app: 'sonarr', titleId: 4, fileId: null }],
  manualSteps: [], fingerprint: 'f5',
});
const metadata = problem({ id: 7, kind: 'metadata', subject: 'title:radarr:1', title: 'Spirited Away', summary: 'Show metadata files in a film folder', why: 'Its folder has 1 Jellyfin show file.', evidence: { entry: 'radarr:1', files: ['/data/Media-Server/Anime/Spirited Away (2001)/tvshow.nfo'] }, fixes: [{ id: 'remove-metadata', label: 'Remove that file (a copy is kept)' }], manualSteps: [], fingerprint: 'f7' });
const run: ProblemRun = { id: 1, startedAt: '2026-11-25T04:00:00.000Z', finishedAt: '2026-11-25T04:02:00.000Z', trigger: 'nightly', counts: { 'unowned-folder': 1, 'wrong-type': 1, metadata: 1 }, skipped: [{ check: 'jellyfin-type', why: "Jellyfin couldn't be read" }] };

const list = (problems: Problem[], openCount = problems.length) => () => [200, { problems, run, running: false, openCount }] as [number, unknown];
const bodies = (m: ReturnType<typeof mockFetch>, url: string) =>
  m.mock.calls.filter(([u, i]) => u === url && i?.method === 'POST').map((c) => JSON.parse((c[1] as RequestInit).body as string));

describe('problems page', () => {
  it('shows cards grouped by kind with counts', async () => {
    mockFetch({ 'GET /api/problems?state=open': list([wrongShow, problem(), metadata]) });
    render(<ProblemsPage />);
    expect(await screen.findByRole('heading', { name: /A title in the wrong kind of folder \(1\)/ })).toBeTruthy();
    expect(screen.getByRole('heading', { name: /Folders no app knows about \(1\)/ })).toBeTruthy();
    expect(screen.getByRole('heading', { name: /Wrong metadata files \(1\)/ })).toBeTruthy();
    expect(screen.getByText(/Last check:/).textContent).toContain('2 min');
    expect(screen.getByText(/Skipped: .*Jellyfin couldn't be read/)).toBeTruthy();
    const card = screen.getByRole('region', { name: 'Akira (1988)' });
    expect(within(card).getByText('Delete it by hand on the media server.')).toBeTruthy();
    expect(within(card).queryByRole('button', { name: /Delete these files/ })).toBeNull();
  });

  it('delete button disabled until the typed total matches', async () => {
    const preview: DeletePreview = { problemId: 5, fingerprint: 'f5', files: wrongShow.deletable.map((d, i) => ({ ...d, fileId: 501 + i })), totalBytes: 1500, totalText: '1.5 KB', warning: "This deletes the files for good. Sonarr's recycle bin is off, so a snapshot of the media drive is the only way back." };
    const m = mockFetch({
      'GET /api/problems?state=open': list([wrongShow]),
      'GET /api/problems/5/delete-preview': () => [200, preview],
      'POST /api/problems/5/delete-files': () => [200, { ...wrongShow, state: 'fixed' }],
    });
    render(<ProblemsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete these files…' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('/data/x/S01E01.mkv')).toBeTruthy();
    expect(within(dialog).getByText(/snapshot of the media drive is the only way back/)).toBeTruthy();
    const go = within(dialog).getByRole('button', { name: 'Delete 2 files' }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Type 1.5 KB to confirm'), { target: { value: '1.5 GB' } });
    expect(go.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Type 1.5 KB to confirm'), { target: { value: '1.5 KB' } });
    expect(go.disabled).toBe(false);
    fireEvent.click(go);
    await waitFor(() => expect(bodies(m, '/api/problems/5/delete-files')).toEqual([{ fingerprint: 'f5', confirm: '1.5 KB' }]));
  });

  it('the typed size matches however it is spaced or capitalised, says when it does not, and Enter confirms', async () => {
    const preview: DeletePreview = { problemId: 5, fingerprint: 'f5', files: wrongShow.deletable.map((d, i) => ({ ...d, fileId: 501 + i })), totalBytes: 5, totalText: '5 B', warning: 'w' };
    const m = mockFetch({
      'GET /api/problems?state=open': list([wrongShow]),
      'GET /api/problems/5/delete-preview': () => [200, preview],
      'POST /api/problems/5/delete-files': () => [200, { ...wrongShow, state: 'fixed' }],
    });
    render(<ProblemsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete these files…' }));
    const dialog = await screen.findByRole('dialog');
    const box = within(dialog).getByLabelText('Type 5 B to confirm');
    fireEvent.change(box, { target: { value: '6b' } });
    expect(within(dialog).getByText("That doesn't match 5 B yet.")).toBeTruthy();
    fireEvent.change(box, { target: { value: '5b' } });
    expect((within(dialog).getByRole('button', { name: 'Delete 2 files' }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(bodies(m, '/api/problems/5/delete-files')).toEqual([{ fingerprint: 'f5', confirm: '5b' }]));
  });

  it('Delete these files… says Checking… while the preview loads', async () => {
    let answer: (v: [number, unknown]) => void = () => {};
    mockFetch({ 'GET /api/problems?state=open': list([wrongShow]) });
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => url === '/api/problems/5/delete-preview'
      ? new Promise((r) => { answer = ([s, b]) => r(new Response(JSON.stringify(b), { status: s })); })
      : real(url, init));
    render(<ProblemsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete these files…' }));
    expect(await screen.findByRole('button', { name: 'Checking…' })).toBeTruthy();
    answer([200, { problemId: 5, fingerprint: 'f5', files: [], totalBytes: 0, totalText: '0 B', warning: 'w' }]);
    expect(await screen.findByRole('dialog')).toBeTruthy();
  });

  it('a fix previews first, then applies with the preview fingerprint', async () => {
    const m = mockFetch({
      'GET /api/problems?state=open': list([wrongShow]),
      'GET /api/problems/5/preview?fix=unlink&targetIndex=0': () => [200, { problemId: 5, fix: 'unlink', fingerprint: 'f5b', steps: ['Sonarr: remove entry 4 — keeps its files on disk'], touches: ['sonarr'] }],
      'POST /api/problems/5/fix': () => [200, { ...wrongShow, state: 'fixed' }],
    });
    render(<ProblemsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /Remove Sonarr show/ }));
    expect(await screen.findByText(/keeps its files on disk/)).toBeTruthy();
    expect(bodies(m, '/api/problems/5/fix')).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(bodies(m, '/api/problems/5/fix')).toEqual([{ fix: 'unlink', fingerprint: 'f5b', targetIndex: 0 }]));
  });

  it('dismiss then show dismissed filter lists it', async () => {
    const m = mockFetch({
      'GET /api/problems?state=open': list([problem()]),
      'POST /api/problems/3/dismiss': () => [200, problem({ state: 'dismissed' })],
      'GET /api/problems?state=dismissed': list([problem({ state: 'dismissed', dismissedBy: 'James' })], 0),
    });
    render(<ProblemsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'This is fine' }));
    await waitFor(() => expect(bodies(m, '/api/problems/3/dismiss')).toEqual([{}]));
    fireEvent.click(screen.getByRole('button', { name: 'Marked fine' }));
    expect(await screen.findByRole('button', { name: 'Show again' })).toBeTruthy();
    expect(screen.getByText(/Marked fine by James/)).toBeTruthy();
  });

  it('409 changed reloads the card with the message', async () => {
    let calls = 0;
    mockFetch({
      'GET /api/problems?state=open': () => { calls++; return list([wrongShow])(); },
      'GET /api/problems/5/preview?fix=unlink&targetIndex=0': () => [409, { error: 'changed' }],
    });
    render(<ProblemsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /Remove Sonarr show/ }));
    expect(await screen.findByText('This changed since the check. Brigarr checked it again.')).toBeTruthy();
    await waitFor(() => expect(calls).toBeGreaterThanOrEqual(2));
  });

  it('Simple and Advanced both show the evidence paths', async () => {
    mockFetch({ 'GET /api/problems?state=open': list([metadata]) });
    renderSimple(<ProblemsPage />);
    expect(await screen.findByText(/Spirited Away \(2001\)\/tvshow\.nfo/)).toBeTruthy();
    cleanup();
    mockFetch({ 'GET /api/problems?state=open': list([metadata]) });
    render(<ProblemsPage />);
    expect(await screen.findByText(/Spirited Away \(2001\)\/tvshow\.nfo/)).toBeTruthy();
    expect(screen.getByText(/title:radarr:1/)).toBeTruthy();
  });

  it('Simple shows file sizes and the entries, in plain form', async () => {
    mockFetch({ 'GET /api/problems?state=open': list([problem(), wrongShow]) });
    renderSimple(<ProblemsPage />);
    expect(await screen.findByText('Akira.ITA.mkv (20.4 GB)')).toBeTruthy();
    expect(screen.getByText('sonarr:4')).toBeTruthy();
  });

  it('Check now runs and reloads', async () => {
    const m = mockFetch({
      'GET /api/problems?state=open': list([]),
      'POST /api/problems/run': () => [200, { run }],
    });
    render(<ProblemsPage />);
    expect(await screen.findByText('No problems found ✓')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Check now' }));
    await waitFor(() => expect(bodies(m, '/api/problems/run')).toHaveLength(1));
  });
});
