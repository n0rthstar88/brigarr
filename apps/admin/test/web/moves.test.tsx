import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FP, FP2, backfillView, batch, change, mockFetch, movePlan, moveRow, plan, renderSimple, run, steps, stoppedBatch, WATCH_SENTENCE } from './fixtures';
import { MovesPage } from '../../src/web/pages/Moves';
import { RunningProvider } from '../../src/web/running';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); localStorage.clear(); });

const posts = (fetchMock: ReturnType<typeof mockFetch>, url: string) => fetchMock.mock.calls.filter(([u, i]) => u === url && i?.method === 'POST');
const body = (call: unknown[]) => JSON.parse((call[1] as RequestInit).body as string);

function routes(over: Record<string, (init?: RequestInit) => [number, unknown]> = {}, batches = [batch()]) {
  return {
    'GET /api/batches?limit=20': () => [200, { batches }] as [number, unknown],
    'GET /api/backfill': () => [200, backfillView()] as [number, unknown],
    'GET /api/tags': () => [200, plan({ kind: 'tags', changes: [change({ id: 't1', summary: 'Tag 12 titles' })] })] as [number, unknown],
    ...over,
  };
}

async function typeNote(text = 'snap-2026-11-23') {
  fireEvent.change(await screen.findByLabelText('Backup note: which snapshot covers this?'), { target: { value: text } });
}

describe('moves page: banner', () => {
  it('shows the watch-history sentence for a stopped batch, acknowledges it, and hides the banner', async () => {
    let acked = false;
    const fetchMock = mockFetch(routes({
      'GET /api/batches?limit=20': () => [200, { batches: [acked ? { ...stoppedBatch(), acknowledgedBy: 'James' } : stoppedBatch()] }],
      'POST /api/batches/9/ack': () => { acked = true; return [200, { ...stoppedBatch(), acknowledgedBy: 'James' }]; },
    }));
    render(<MovesPage />);
    const banner = await screen.findByRole('alert');
    expect(banner.textContent).toContain(WATCH_SENTENCE);
    await typeNote();
    expect((screen.getByRole('button', { name: 'Run this batch' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: "I've checked it" }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(posts(fetchMock, '/api/batches/9/ack')).toHaveLength(1);
    expect((screen.getByRole('button', { name: 'Run this batch' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('shows a failed batch message with its backup name so it can be restored', async () => {
    const failed = batch({
      id: 8, status: 'failed', steps: steps(['ok', 'ok', 'failed'], [null, null, 'Radarr refused to move Akira, Heat.']),
      backups: [{ app: 'radarr', name: 'radarr_backup_v5_2026.11.22.zip' }],
    });
    mockFetch(routes({}, [failed]));
    render(<MovesPage />);
    const banner = await screen.findByRole('alert');
    expect(banner.textContent).toContain('Radarr refused to move Akira, Heat.');
    expect(banner.textContent).toContain('radarr_backup_v5_2026.11.22.zip');
  });

  it('separates the backup names in the banner', async () => {
    const failed = batch({
      id: 8, status: 'failed', steps: steps(['ok', 'ok', 'failed'], [null, null, 'Radarr refused.']),
      backups: [{ app: 'sonarr', name: 'sonarr_backup.zip' }, { app: 'radarr', name: 'radarr_backup.zip' }],
    });
    mockFetch(routes({}, [failed]));
    render(<MovesPage />);
    const banner = await screen.findByRole('alert');
    expect(banner.textContent).toContain('sonarr_backup.zip, radarr_backup.zip');
  });
});

describe('moves page: backfill', () => {
  it('renders the numbers and the next batch table', async () => {
    mockFetch(routes());
    render(<MovesPage />);
    expect(await screen.findByText('60 titles are in the wrong folder (3 batches of 25, same drive only). 4 wait for Folders & drives. 2 need review first.')).toBeTruthy();
    expect(screen.getAllByText("Kiki's Delivery Service").length).toBeGreaterThan(0);
  });

  it('keeps Run this batch disabled until a snapshot note is typed, then posts the fingerprint and note', async () => {
    const fetchMock = mockFetch(routes({ 'POST /api/backfill/run': () => [202, batch({ id: 10, status: 'running', steps: steps(['running']) })] }));
    render(<MovesPage />);
    const btn = await screen.findByRole('button', { name: 'Run this batch' }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(screen.getByText('Type the backup note above to turn this on.')).toBeTruthy();
    await typeNote('snap-1');
    expect(btn.disabled).toBe(false);
    fireEvent.click(btn);
    await waitFor(() => expect(posts(fetchMock, '/api/backfill/run')).toHaveLength(1));
    expect(body(posts(fetchMock, '/api/backfill/run')[0]!)).toEqual({ fingerprint: FP, snapshotNote: 'snap-1' });
    expect(localStorage.getItem('brigarr.snapshotNote')).toBe('snap-1');
  });

  it('shows "Another change is still running." on 409', async () => {
    mockFetch(routes({ 'POST /api/backfill/run': () => [409, { error: 'Another change is still running.' }] }));
    render(<MovesPage />);
    await typeNote();
    fireEvent.click(await screen.findByRole('button', { name: 'Run this batch' }));
    expect(await screen.findByText('Another change is still running.')).toBeTruthy();
  });

  it('on "Things changed" offers Preview again, which reloads the plan and clears the message', async () => {
    let n = 0;
    const fetchMock = mockFetch(routes({
      'GET /api/backfill': () => [200, backfillView({ next: movePlan({ fingerprint: n++ === 0 ? FP : FP2 }) })],
      'POST /api/backfill/run': () => [409, { error: 'Things changed since the preview. Preview again.' }],
    }));
    render(<MovesPage />);
    await typeNote();
    fireEvent.click(await screen.findByRole('button', { name: 'Run this batch' }));
    await screen.findByText('Things changed since the preview. Preview again.');
    fireEvent.click(screen.getByRole('button', { name: 'Preview again' }));
    await waitFor(() => expect(fetchMock.mock.calls.filter(([u]) => u === '/api/backfill')).toHaveLength(2));
    await waitFor(() => expect(screen.queryByText('Things changed since the preview. Preview again.')).toBeNull());
  });

  it('shows blocked rows with their reason', async () => {
    const reason = 'Brigarr can\'t see how much space is free on data2, so it won\'t copy there.';
    mockFetch(routes({
      'GET /api/backfill': () => [200, backfillView({ next: movePlan({ rows: [{ ...movePlan().rows[0]!, blocked: reason }] }) })],
    }));
    render(<MovesPage />);
    expect(await screen.findByText(reason)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Run this batch' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('moves page: batch view and history', () => {
  it('renders step statuses, backups, note, watch line and titles', async () => {
    const b = batch({
      id: 6, mode: 'manual', titles: ['Akira', 'Heat'], backups: [{ app: 'radarr', name: 'radarr_backup.zip' }],
      steps: steps(['ok', 'ok', 'ok', 'ok', 'ok', 'ok'], ['Backed up.', 'Saved 3 watch entries for 2 users.']),
      watch: { saved: 3, restored: 3, users: 2, missing: [] },
    });
    mockFetch(routes({}, [b]));
    render(<MovesPage />);
    expect(await screen.findByText('Saved 3 entries for 2 users → restored 3')).toBeTruthy();
    expect(screen.getByLabelText('Back up Sonarr and Radarr: ok')).toBeTruthy();
    expect(screen.getByLabelText('Check the watch history: ok')).toBeTruthy();
    expect(screen.getByText('radarr_backup.zip')).toBeTruthy();
    expect(screen.getByText('Backup note: snap-2026-11-22')).toBeTruthy();
    expect(screen.getByText('Saved 3 watch entries for 2 users.')).toBeTruthy();
    expect(screen.getByText('Akira, Heat')).toBeTruthy();
  });

  it('polls a running batch every 2 seconds until it finishes, then reloads', async () => {
    let polls = 0;
    const running = batch({ id: 11, status: 'running', steps: steps(['ok', 'running']) });
    const fetchMock = mockFetch(routes({
      'GET /api/batches/11': () => [200, ++polls < 2 ? running : batch({ id: 11 })],
      'GET /api/batches?limit=20': () => [200, { batches: [polls >= 2 ? batch({ id: 11 }) : running] }],
    }, [running]));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<MovesPage />);
    await screen.findByLabelText('Back up Sonarr and Radarr: ok');
    expect(screen.getByLabelText('Save the watch history: running')).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    await waitFor(() => expect(screen.getByLabelText('Check the watch history: ok')).toBeTruthy());
    expect(fetchMock.mock.calls.filter(([u]) => u === '/api/batches/11')).toHaveLength(2);
    await waitFor(() => expect(fetchMock.mock.calls.filter(([u]) => u === '/api/batches?limit=20').length).toBeGreaterThan(1));
  });

  it('says it cannot reach the server after a few failed polls', async () => {
    const running = batch({ id: 12, status: 'running', steps: steps(['running']) });
    mockFetch(routes({ 'GET /api/batches/12': () => [500, {}] }, [running]));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<MovesPage />);
    await screen.findByLabelText('Back up Sonarr and Radarr: running');
    for (let i = 0; i < 3; i++) await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(await screen.findByText(/Can't reach the server/)).toBeTruthy();
  });

  it('lists history and shows a batch when its row is opened', async () => {
    const older = batch({ id: 3, mode: 'manual', who: 'Sam', titles: ['A', 'B'], status: 'done', createdAt: '2026-11-20T10:00:00Z' });
    mockFetch(routes({}, [batch({ id: 4, titles: ['Zed'] }), older]));
    render(<MovesPage />);
    const row = (await screen.findByText('Sam')).closest('tr')!;
    expect(row.textContent).toContain('manual');
    expect(row.textContent).toContain('2');
    expect(row.textContent).toContain('done');
    fireEvent.click(row.querySelector('button')!);
    expect(await screen.findByText('A, B')).toBeTruthy();
  });
});

describe('moves page: tags push', () => {
  it('previews tag changes and applies with the fingerprint', async () => {
    const fetchMock = mockFetch(routes({ 'POST /api/apply/tags': () => [202, run({ kind: 'tags' })] }));
    render(<MovesPage />);
    expect(await screen.findByText('Write tags to Sonarr, Radarr and Jellyfin')).toBeTruthy();
    expect(await screen.findByText('Tag 12 titles')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Apply 1 change' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, apply' }));
    await waitFor(() => expect(posts(fetchMock, '/api/apply/tags')).toHaveLength(1));
    expect(body(posts(fetchMock, '/api/apply/tags')[0]!)).toMatchObject({ fingerprint: FP });
  });
});

describe('moves page under StrictMode', () => {
  it('still loads batches, backfill and tags after the dev double-mount', async () => {
    mockFetch(routes());
    render(<StrictMode><MovesPage /></StrictMode>);
    expect(await screen.findByText('60 titles are in the wrong folder (3 batches of 25, same drive only). 4 wait for Folders & drives. 2 need review first.')).toBeTruthy();
    expect(await screen.findByText('Tag 12 titles')).toBeTruthy();
    expect(screen.getByText('Batch 5')).toBeTruthy();
  });

  it('stops polling once a batch is seen finished even if the reload fails', async () => {
    const running = batch({ id: 13, status: 'running', steps: steps(['running']) });
    let lists = 0;
    const fetchMock = mockFetch(routes({
      'GET /api/batches/13': () => [200, batch({ id: 13 })],
      'GET /api/batches?limit=20': () => (lists++ === 0 ? [200, { batches: [running] }] : [500, {}]),
    }, [running]));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<MovesPage />);
    await screen.findByLabelText('Back up Sonarr and Radarr: running');
    for (let i = 0; i < 4; i++) await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(fetchMock.mock.calls.filter(([u]) => u === '/api/batches/13')).toHaveLength(1);
    expect(await screen.findByText('Could not load the moves.')).toBeTruthy();
  });
});

describe('move table', () => {
  it('labels the destination as expected, since the app may rename the folder', async () => {
    const { MoveTable } = await import('../../src/web/components/MoveDialog');
    render(<MoveTable rows={movePlan().rows} />);
    expect(screen.getByRole('columnheader', { name: 'From → to (expected; the app may rename the folder)' })).toBeTruthy();
  });
});

describe('moves page in Simple', () => {
  const NOTE = 'Where is your backup of these files? (a snapshot name, or "none")';

  it('says how many titles are in the wrong folder and fixes the next ones with the same request', async () => {
    const fetchMock = mockFetch(routes({ 'POST /api/backfill/run': () => [202, batch({ id: 10, status: 'running', steps: steps(['running']) })] }));
    const { container } = renderSimple(<MovesPage />);
    expect(await screen.findByText('60 titles are in the wrong folder. Fix the next 1 now (same drive, watch history saved and put back).')).toBeTruthy();
    fireEvent.change(screen.getByLabelText(NOTE), { target: { value: 'snap-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Fix 1 now' }));
    await waitFor(() => expect(posts(fetchMock, '/api/backfill/run')).toHaveLength(1));
    expect(body(posts(fetchMock, '/api/backfill/run')[0]!)).toEqual({ fingerprint: FP, snapshotNote: 'snap-1' });
    expect(container.textContent).not.toMatch(/\/data\d?\//);
  });

  it('says why Fix is greyed out until the backup box is filled', async () => {
    mockFetch(routes());
    renderSimple(<MovesPage />);
    const btn = await screen.findByRole('button', { name: 'Fix 1 now' }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(screen.getByText('Fill in the backup box above (or type "none") to turn this on.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText(NOTE), { target: { value: 'none' } });
    expect(btn.disabled).toBe(false);
    expect(screen.queryByText('Fill in the backup box above (or type "none") to turn this on.')).toBeNull();
  });

  it('nothing to move', async () => {
    mockFetch(routes({ 'GET /api/backfill': () => [200, backfillView({ next: null, titlesLeft: 0, batchesLeft: 0 })] }));
    renderSimple(<MovesPage />);
    expect(await screen.findByText('Nothing needs moving ✓')).toBeTruthy();
  });

  it('history rows say what moved, with the status as a tile', async () => {
    mockFetch(routes({}, [
      batch({ id: 6, titles: ['A', 'B', 'C'], keys: ['radarr:1', 'radarr:2', 'radarr:3'] }),
      batch({ id: 5, mode: 'manual' }),
    ]));
    renderSimple(<MovesPage />);
    expect(await screen.findByText('Moved 3 titles')).toBeTruthy();
    expect(screen.getByText("Moved Kiki's Delivery Service")).toBeTruthy();
    expect(screen.getAllByRole('img', { name: 'done' }).length).toBeGreaterThanOrEqual(2);
  });

  it('a stopped batch gets a plain banner and keeps "I\'ve checked it"', async () => {
    mockFetch(routes({}, [stoppedBatch()]));
    renderSimple(<MovesPage />);
    const banner = await screen.findByRole('alert');
    expect(banner.textContent).toContain("Batch 9 didn't finish. Check it, then tell Brigarr you've looked.");
    expect(screen.getByRole('button', { name: "I've checked it" })).toBeTruthy();
  });

  it('tags are a plain "Labels" list', async () => {
    mockFetch(routes({ 'GET /api/tags': () => [200, plan({ kind: 'tags', changes: [change({ id: 'jellyfin:jellyfin-tags', target: 'jellyfin', action: 'jellyfin-tags', detail: { matched: 12, unmatched: 0 } })] })] }));
    renderSimple(<MovesPage />);
    expect(await screen.findByRole('heading', { name: 'Labels' })).toBeTruthy();
    expect(await screen.findByText('Label every title (12 titles) so your apps agree')).toBeTruthy();
  });
});

describe('moves page: who holds the lock', () => {
  const held = { kind: 'move', id: 4, planKind: null, label: 'Moving 1000 Men and Me' };
  const SENTENCE = 'Batch 4 is still running (Moving 1000 Men and Me, step 4 of 6: Jellyfin rescanning). Try again when it finishes.';

  it('a 409 with running names the batch and its step; Show it opens that batch', async () => {
    // The page's list is stale (batch 4 started elsewhere after it loaded): the 409 is how it finds out.
    let listed = 0;
    mockFetch(routes({
      'POST /api/backfill/run': () => [409, { error: 'Another change is still running.', running: held }],
      'GET /api/lock': () => [200, { running: { ...held, step: 'rescan' } }],
      'GET /api/batches?limit=20': () => [200, { batches: listed++ === 0
        ? [batch({ id: 5 })]
        : [batch({ id: 4, status: 'running', titles: ['1000 Men and Me'], steps: steps(['ok', 'ok', 'ok', 'running']) }), batch({ id: 5 })] }],
    }));
    render(<RunningProvider><MovesPage /></RunningProvider>);
    await typeNote();
    fireEvent.click(await screen.findByRole('button', { name: 'Run this batch' }));
    expect(await screen.findByText(SENTENCE)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show it' }));
    await waitFor(() => expect(within(screen.getByTestId('batch-view')).getByRole('heading', { name: 'Batch 4' })).toBeTruthy());
    expect(within(screen.getByTestId('batch-view')).getByRole('progressbar')).toBeTruthy();
  });

  it('the message clears and Run re-enables when the lock frees', async () => {
    let free = false;
    mockFetch(routes({
      'POST /api/backfill/run': () => [409, { error: 'Another change is still running.', running: held }],
      'GET /api/lock': () => [200, { running: free ? null : { ...held, step: 'rescan' } }],
    }));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<RunningProvider><MovesPage /></RunningProvider>);
    await typeNote();
    fireEvent.click(await screen.findByRole('button', { name: 'Run this batch' }));
    expect(await screen.findByText(SENTENCE)).toBeTruthy();
    free = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
    await waitFor(() => expect(screen.queryByText(SENTENCE)).toBeNull());
    expect((screen.getByRole('button', { name: 'Run this batch' }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('moves page: the lock check fails once', () => {
  it('keeps checking and still clears the notice when the lock frees', async () => {
    const held = { kind: 'move', id: 4, planKind: null, label: 'Moving 1000 Men and Me' };
    let calls = 0;
    mockFetch(routes({
      'POST /api/backfill/run': () => [409, { error: 'Another change is still running.', running: held }],
      // Free before the page asks; the first answer after the 409 fails.
      'GET /api/lock': () => (calls++ === 1 ? [500, { error: 'internal error' }] : [200, { running: null }]),
    }));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<RunningProvider><MovesPage /></RunningProvider>);
    await typeNote();
    fireEvent.click(await screen.findByRole('button', { name: 'Run this batch' }));
    expect(await screen.findByText(/^Batch 4 is still running/)).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    await waitFor(() => expect(screen.queryByText(/^Batch 4 is still running/)).toBeNull());
    expect((screen.getByRole('button', { name: 'Run this batch' }) as HTMLButtonElement).disabled).toBe(false);
  });
});
