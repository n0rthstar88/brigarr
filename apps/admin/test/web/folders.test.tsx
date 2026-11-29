import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FP, FP2, change, foldersView, mockFetch, renderSimple, run } from './fixtures';
import { FoldersPage } from '../../src/web/pages/Folders';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const BLOCKED = 'data3 is not visible to Sonarr yet. Add the mount first.';
const sixChanges = () => Array.from({ length: 6 }, (_, i) => change({ id: `sonarr:add-root:/data${i}`, summary: `Add root ${i}` }));

describe('folders page', () => {
  it('draws sections by drives with a labelled mark for each of the three places', async () => {
    mockFetch({ 'GET /api/folders': () => [200, foldersView()] });
    const { container } = render(<FoldersPage />);
    await screen.findByText('Add /data3/Media-Server/Anime Shows as a root folder in Sonarr');
    expect(container.querySelectorAll('td[data-cell]')).toHaveLength(18);
    expect(screen.getByLabelText('Anime Shows on data3: folder missing').textContent).toBe('✗');
    expect(screen.getByLabelText('Anime Shows on data3: Sonarr root missing')).toBeTruthy();
    expect(screen.getByLabelText('Movies on data: folder ok').textContent).toBe('✓');
    expect(screen.getByText("Old shared Anime folder: 32 shows, 15 movies still there. It's removed once empty.")).toBeTruthy();
  });

  it('shows "—" for Jellyfin when there is no managed Jellyfin', async () => {
    const view = foldersView();
    view.cells = view.cells.map((c) => ({ ...c, jellyfin: null as unknown as boolean }));
    mockFetch({ 'GET /api/folders': () => [200, view] });
    render(<FoldersPage />);
    const mark = await screen.findByLabelText('Movies on data: no managed Jellyfin');
    expect(mark.textContent).toBe('—');
  });

  it('shows a blocked change with its reason and cannot apply when all are blocked', async () => {
    mockFetch({ 'GET /api/folders': () => [200, foldersView({ changes: [change({ id: 'a', summary: 'Add root', blockedBy: BLOCKED })], manualSteps: ['Create the folder /data3/Media-Server/Anime Shows'], notes: ['A note'] })] });
    render(<FoldersPage />);
    expect(await screen.findByText(BLOCKED)).toBeTruthy();
    const button = screen.getByRole('button', { name: 'Apply 0 changes' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.getByText('Steps to do by hand')).toBeTruthy();
    expect(screen.getByText('Create the folder /data3/Media-Server/Anime Shows')).toBeTruthy();
    expect(screen.getByText('A note')).toBeTruthy();
  });

  it('confirms, then applies with the preview fingerprint', async () => {
    const fetchMock = mockFetch({
      'GET /api/folders': () => [200, foldersView({ changes: sixChanges() })],
      'POST /api/apply/folders': () => [202, run()],
      'GET /api/runs/7': () => [200, run({ status: 'done', finishedAt: 'x', done: sixChanges().map((c) => c.id), backups: [{ app: 'sonarr', name: 'sonarr_backup.zip' }] })],
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<FoldersPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Apply 6 changes' }));
    expect(screen.getByText('Brigarr will back up Sonarr and Radarr first, then make these 6 changes in order. It stops at the first problem.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Yes, apply' }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([u, i]) => u === '/api/apply/folders' && i?.method === 'POST')).toBe(true));
    const call = fetchMock.mock.calls.find(([u]) => u === '/api/apply/folders')!;
    expect((call[1]!.headers as Record<string, string>)['X-Brigarr']).toBe('1');
    expect(JSON.parse(call[1]!.body as string)).toMatchObject({ fingerprint: FP });
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(await screen.findByText('sonarr_backup.zip')).toBeTruthy();
    expect(screen.getAllByText('Done').length).toBe(6);
  });

  it('shows where a run failed, what was skipped, and the backup', async () => {
    const ids = sixChanges().map((c) => c.id);
    mockFetch({
      'GET /api/folders': () => [200, foldersView({ changes: [...sixChanges(), change({ id: 'blocked-one', blockedBy: BLOCKED })] })],
      'POST /api/apply/folders': () => [202, run()],
      'GET /api/runs/7': () => [200, run({
        status: 'failed', finishedAt: 'x', done: [ids[0]!], skipped: ['blocked-one'], failed: { id: ids[1]!, message: 'Sonarr refused the folder' },
        backups: [{ app: 'sonarr', name: 'sonarr_backup_v4.0.20_2026.11.22.zip' }],
      })],
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<FoldersPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Apply 6 changes' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, apply' }));
    await screen.findByText('Working…');
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(await screen.findByText('Sonarr refused the folder')).toBeTruthy();
    expect(screen.getByText('Nothing after this was changed. The backup is sonarr_backup_v4.0.20_2026.11.22.zip.')).toBeTruthy();
    expect(screen.getByText('Failed')).toBeTruthy();
    expect(screen.getByText('Skipped')).toBeTruthy();
  });

  it("after 3 failed polls says it can't reach the server instead of Working…, and recovers", async () => {
    let up = false;
    mockFetch({
      'GET /api/folders': () => [200, foldersView({ changes: sixChanges() })],
      'POST /api/apply/folders': () => [202, run()],
      'GET /api/runs/7': () => (up ? [200, run()] : [502, { error: 'bad gateway' }]),
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<FoldersPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Apply 6 changes' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, apply' }));
    await screen.findByText('Working…');
    await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
    expect(screen.queryByText("Can't reach the server. Still trying…")).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(await screen.findByText("Can't reach the server. Still trying…")).toBeTruthy();
    expect(screen.queryByText('Working…')).toBeNull();
    up = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(await screen.findByText('Working…')).toBeTruthy();
    expect(screen.queryByText("Can't reach the server. Still trying…")).toBeNull();
  });

  it('on 409 shows the message and Preview again reloads the plan', async () => {
    let views = 0;
    const fetchMock = mockFetch({
      'GET /api/folders': () => [200, foldersView({ changes: sixChanges(), fingerprint: views++ === 0 ? FP : FP2 })],
      'POST /api/apply/folders': () => [409, { error: 'Things changed since the preview. Preview again.' }],
    });
    render(<FoldersPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Apply 6 changes' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, apply' }));
    expect(await screen.findByText('Things changed since the preview. Preview again.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Preview again' }));
    await waitFor(() => expect(fetchMock.mock.calls.filter(([u]) => u === '/api/folders')).toHaveLength(2));
    await waitFor(() => expect(screen.queryByText('Things changed since the preview. Preview again.')).toBeNull());
  });

  it('refuses a drive name that does not look like data4 and sends nothing', async () => {
    const fetchMock = mockFetch({ 'GET /api/folders': () => [200, foldersView()] });
    render(<FoldersPage />);
    await screen.findByLabelText('New drive');
    fireEvent.change(screen.getByLabelText('New drive'), { target: { value: 'disk2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add a drive' }));
    expect(screen.getByText('Drive names look like data4.')).toBeTruthy();
    expect(fetchMock.mock.calls.some(([, i]) => i?.method === 'PUT')).toBe(false);
  });

  it('saves a new drive with PUT /api/layout and reloads the preview', async () => {
    const fetchMock = mockFetch({
      'GET /api/folders': () => [200, foldersView()],
      'PUT /api/layout': () => [200, { drives: ['data', 'data2', 'data3', 'data4'], defaultDrive: 'data3' }],
    });
    render(<FoldersPage />);
    await screen.findByLabelText('New drive');
    fireEvent.change(screen.getByLabelText('New drive'), { target: { value: 'data4' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add a drive' }));
    await waitFor(() => expect(fetchMock.mock.calls.filter(([u]) => u === '/api/folders')).toHaveLength(2));
    const put = fetchMock.mock.calls.find(([, i]) => i?.method === 'PUT')!;
    expect((put[1]!.headers as Record<string, string>)['X-Brigarr']).toBe('1');
    expect(JSON.parse(put[1]!.body as string)).toEqual({ drives: ['data', 'data2', 'data3', 'data4'], defaultDrive: 'data3' });
  });

  it('saves the default drive when changed', async () => {
    const fetchMock = mockFetch({
      'GET /api/folders': () => [200, foldersView()],
      'PUT /api/layout': () => [200, { drives: ['data', 'data2', 'data3'], defaultDrive: 'data2' }],
    });
    render(<FoldersPage />);
    fireEvent.change(await screen.findByLabelText('Default drive'), { target: { value: 'data2' } });
    await waitFor(() => expect(fetchMock.mock.calls.some(([, i]) => i?.method === 'PUT')).toBe(true));
    const put = fetchMock.mock.calls.find(([, i]) => i?.method === 'PUT')!;
    expect(JSON.parse(put[1]!.body as string)).toEqual({ drives: ['data', 'data2', 'data3'], defaultDrive: 'data2' });
  });
});

describe('folders page in Simple', () => {
  const animeView = () => {
    const v = foldersView({
      changes: [
        change({ id: 'radarr:add-root:/data/Media-Server/Anime Movies', target: 'radarr', detail: { path: '/data/Media-Server/Anime Movies' } }),
        change({ id: 'radarr:add-root:/data2/Media-Server/Anime Movies', target: 'radarr', detail: { path: '/data2/Media-Server/Anime Movies' } }),
        change({ id: 'jellyfin:add-library:Anime Movies', target: 'jellyfin', action: 'add-library', detail: { name: 'Anime Movies', collectionType: 'movies', paths: [] } }),
      ],
      manualSteps: ['Create the folder /data3/Media-Server/Anime Movies on the media share (owner 1000:1000).'],
    });
    v.cells = v.cells.map((c) => (c.section.startsWith('anime') ? { ...c, folder: false, root: false, jellyfin: false } : c));
    return v;
  };

  it('shows plain status lines instead of the grid, and no /data path outside the folders to make', async () => {
    mockFetch({ 'GET /api/folders': () => [200, animeView()] });
    const { container } = renderSimple(<FoldersPage />);
    expect(await screen.findByText('Movies, Shows and Kids are set up on all 3 drives')).toBeTruthy();
    expect(screen.getByText('Anime needs its own folders on 3 drives')).toBeTruthy();
    expect(container.querySelectorAll('td[data-cell]')).toHaveLength(0);
    expect(screen.getByText('Anime Movies gets its own folders on 2 drives')).toBeTruthy();
    expect(screen.getByText('1 new Jellyfin library: Anime Movies')).toBeTruthy();
    expect(screen.getByText('First make these folders on your media drives (owner 1000:1000):')).toBeTruthy();
    const manual = container.querySelector('[data-testid="manual-steps"]')!;
    const outside = (container.textContent ?? '').replace(manual.textContent ?? '', '');
    expect(outside).not.toMatch(/\/data\d?\//);
    expect(outside).not.toContain('Sonarr');
    expect(outside).not.toContain('Radarr');
    expect(screen.getByRole('button', { name: 'Add a drive (its name, like data4)' })).toBeTruthy();
  });

  it('a partly set-up section says how many drives it still needs', async () => {
    mockFetch({ 'GET /api/folders': () => [200, foldersView()] });
    renderSimple(<FoldersPage />);
    expect(await screen.findByText('Anime Shows needs its own folders on 1 drive')).toBeTruthy();
    expect(screen.getByText('Movies, Shows, Anime Movies and Kids are set up on all 3 drives')).toBeTruthy();
  });

  it('applies with the same request as Advanced', async () => {
    const fetchMock = mockFetch({
      'GET /api/folders': () => [200, animeView()],
      'POST /api/apply/folders': () => [202, run()],
      'GET /api/runs/7': () => [200, run({ status: 'done', finishedAt: 'x', done: animeView().plan.changes.map((c) => c.id) })],
    });
    renderSimple(<FoldersPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Apply 3 changes' }));
    expect(screen.getByText('Brigarr backs up first. If anything goes wrong it stops and nothing after it changes.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Yes, apply' }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([u, i]) => u === '/api/apply/folders' && i?.method === 'POST')).toBe(true));
    const call = fetchMock.mock.calls.find(([u]) => u === '/api/apply/folders')!;
    expect(JSON.parse(call[1]!.body as string)).toEqual({ fingerprint: FP });
  });

  it('all blocked: one amber line and a disabled "Apply 0 changes"', async () => {
    mockFetch({ 'GET /api/folders': () => [200, foldersView({ changes: [change({ id: 'a', summary: 'Add root', blockedBy: BLOCKED }), change({ id: 'b', summary: 'Add root 2', blockedBy: BLOCKED })] })] });
    renderSimple(<FoldersPage />);
    expect(await screen.findByText(`2 things can't be done yet: ${BLOCKED}`)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Apply 0 changes' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('folders page: a run already going', () => {
  it('reattaches to a running folders run on load and shows its progress', async () => {
    const changes = Array.from({ length: 9 }, (_, i) => change({ id: `c${i}`, summary: `Change ${i}` }));
    mockFetch({
      'GET /api/folders': () => [200, foldersView({ changes: changes.slice(2) })],
      'GET /api/runs?limit=5': () => [200, { runs: [run({ id: 3, kind: 'tags', status: 'running' }), run({ id: 7, status: 'running', done: ['c0', 'c1'], total: 9 })] }],
      'GET /api/runs/7': () => [200, run({ id: 7, status: 'running', done: ['c0', 'c1'], total: 9 })],
    });
    render(<FoldersPage />);
    expect(await screen.findByText('2 of 9')).toBeTruthy();
    expect((screen.getByRole('progressbar') as HTMLProgressElement).value).toBe(2);
    expect(screen.getByText(/Working on: Change 2/)).toBeTruthy();
    expect((screen.getByRole('button', { name: /^Apply/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});
