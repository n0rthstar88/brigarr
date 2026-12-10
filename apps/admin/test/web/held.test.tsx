import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { FileCheck, HeldFile, HeldJob } from '@brigarr/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppSidebar } from '../../src/web/components/AppSidebar';
import { HeldPage } from '../../src/web/pages/Held';
import { HeldCountProvider } from '../../src/web/running';
import { mockFetch, renderSimple } from './fixtures';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const file = (name: string, over: Partial<HeldFile> = {}): HeldFile => ({
  path: `/held/pack/${name}`, name, verdict: 'pass', reasons: [], language: 'english', audio: ['eng'], subtitles: [],
  resolution: '1920x1080', runtimeMin: 58, expectedMin: 58, notes: [], decision: 'none', ...over,
});
const badLength = (name: string, over: Partial<HeldFile> = {}): HeldFile =>
  file(name, { verdict: 'bad', reasons: ['length'], runtimeMin: 29, expectedMin: 58, ...over });
const job = (over: Partial<HeldJob> = {}): HeldJob => ({
  id: 4, nzoId: 'abc', name: 'Show.S01.1080p', category: 'tv', app: 'sonarr', downloadId: 'dl', queueId: 9, title: 'Show', reason: 'bad',
  status: 'waiting', path: '/held/pack', files: [file('e1.mkv'), file('e2.mkv'), file('e3.mkv'), file('setup.exe', { verdict: 'bad', reasons: ['junk'] })],
  heldAt: '2026-11-25T10:00:00Z', approvedAt: null, wouldAutoDelete: false, ...over,
});
const decideBodies = (m: ReturnType<typeof mockFetch>, id = 4) =>
  m.mock.calls.filter(([u, i]) => u === `/api/held/${id}/decide` && i?.method === 'POST').map((c) => JSON.parse((c[1] as RequestInit).body as string));

function routes(jobs: HeldJob[], over: Record<string, (init?: RequestInit) => [number, unknown]> = {}) {
  return {
    'GET /api/held': () => [200, { jobs }] as [number, unknown],
    'GET /api/settings/auto-delete': () => [200, { on: false }] as [number, unknown],
    ...over,
  };
}

describe('held page', () => {
  it('lists a held pack with per-file checkboxes and Approve 3 / Reject 1', async () => {
    mockFetch(routes([job()]));
    render(<HeldPage />);
    expect(await screen.findByRole('button', { name: 'Approve 3' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reject 1' })).toBeTruthy();
    expect(screen.getAllByRole('checkbox').filter((c) => (c as HTMLInputElement).checked)).toHaveLength(3);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Keep e3.mkv' }));
    expect(screen.getByRole('button', { name: 'Approve 2' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reject 2' })).toBeTruthy();
  });

  it('Approve sends the checked files', async () => {
    const m = mockFetch(routes([job()], { 'POST /api/held/4/decide': () => [200, job({ status: 'waiting' })] }));
    render(<HeldPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Approve 3' }));
    await waitFor(() => expect(decideBodies(m)).toHaveLength(1));
    expect(decideBodies(m)[0]).toEqual({
      approve: ['/held/pack/e1.mkv', '/held/pack/e2.mkv', '/held/pack/e3.mkv'], approveAnyway: [], reject: [], blockRelease: false,
    });
  });

  it('Approve anyway appears only for length/resolution/size', async () => {
    mockFetch(routes([job({ files: [badLength('short.mkv'), file('junk.exe', { verdict: 'bad', reasons: ['junk'] }), file('lang.mkv', { verdict: 'bad', reasons: ['other-language'] }), file('mixed.mkv', { verdict: 'bad', reasons: ['length', 'sample'] })] })]));
    render(<HeldPage />);
    await screen.findByText('short.mkv');
    expect(screen.getAllByRole('button', { name: /^Approve anyway/ })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Approve anyway' }).closest('li')?.textContent).toContain('short.mkv');
  });

  it('Approve anyway on a subbed file says it is also subtitled (R21), and sends approveAnyway after asking', async () => {
    const files = [badLength('a.mkv', { language: 'subbed', audio: ['jpn'] }), badLength('b.mkv', { language: 'not-verified' })];
    const m = mockFetch(routes([job({ files })], { 'POST /api/held/4/decide': () => [200, job()] }));
    render(<HeldPage />);
    await screen.findByText('a.mkv');
    expect(screen.getByRole('button', { name: 'Approve anyway (English not confirmed)' })).toBeTruthy();
    expect(screen.getByText(/Also: Japanese audio with English subtitles/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Approve anyway (also subtitled)' }));
    expect(decideBodies(m)).toHaveLength(0);
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, import it anyway' }));
    await waitFor(() => expect(decideBodies(m)).toHaveLength(1));
    expect(decideBodies(m)[0]).toEqual({ approve: [], approveAnyway: ['/held/pack/a.mkv'], reject: [], blockRelease: false });
  });

  it('reject asks "Block this release and search again?" vs "Only delete these files"', async () => {
    const m = mockFetch(routes([job()], { 'POST /api/held/4/decide': () => [200, job()] }));
    render(<HeldPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Reject 1' }));
    expect(decideBodies(m)).toHaveLength(0);
    expect(screen.getByText('Block this release and search again?')).toBeTruthy();
    expect(within(screen.getByTestId('held-confirm')).getByText(/setup\.exe/)).toBeTruthy();
    // Task 15 added the third choice (spec 6.8).
    expect(within(screen.getByTestId('held-confirm')).getByRole('button', { name: 'Block this release and let me pick another' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Only delete these files' }));
    await waitFor(() => expect(decideBodies(m)).toHaveLength(1));
    expect(decideBodies(m)[0]).toEqual({ approve: [], approveAnyway: [], reject: ['/held/pack/setup.exe'], blockRelease: false });
  });

  it('Only delete says it also takes the download off the queue when nothing of it is kept (final review I2)', async () => {
    const one = job({ files: [file('e1.mkv', { verdict: 'subbed', language: 'subbed', audio: ['jpn'], subtitles: ['eng'] })] });
    mockFetch(routes([one]));
    render(<HeldPage />);
    fireEvent.click(await screen.findByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Reject 1' }));
    expect(within(screen.getByTestId('held-confirm')).getByText("Only delete also removes the download from Sonarr's queue and blocks this release, so Sonarr won't grab it again; it won't search for another.")).toBeTruthy();
  });

  it('Only delete says nothing about the queue while other files are kept', async () => {
    mockFetch(routes([job()]));
    render(<HeldPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Reject 1' }));
    expect(within(screen.getByTestId('held-confirm')).queryByText(/removes the download from/)).toBeNull();
  });

  it('block and search again sends blockRelease, and Try again after a failure resends the same body', async () => {
    let n = 0;
    const m = mockFetch(routes([job()], {
      'POST /api/held/4/decide': () => (++n === 1 ? [409, { error: 'Sonarr did not take it out of its queue (boom); try again.' }] : [200, job()]),
    }));
    render(<HeldPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Reject 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Block this release and search again' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(decideBodies(m)).toHaveLength(2));
    expect(decideBodies(m)[1]).toEqual(decideBodies(m)[0]);
    expect(decideBodies(m)[1].blockRelease).toBe(true);
    expect(decideBodies(m)[1].reject).toEqual(['/held/pack/setup.exe']);
  });

  it('a lock 409 shows the held notice, not an error', async () => {
    mockFetch(routes([job()], { 'POST /api/held/4/decide': () => [409, { error: 'Another change is still running.', running: { kind: 'move', planKind: null, label: 'Batch 3', id: 3 } }] }));
    render(<HeldPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Approve 3' }));
    expect(await screen.findByText(/Batch 3/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('the auto-delete switch asks first and says what it will do', async () => {
    let on = false;
    const m = mockFetch(routes([], {
      'GET /api/settings/auto-delete': () => [200, { on }],
      'POST /api/settings/auto-delete': () => { on = true; return [200, { on: true }]; },
    }));
    render(<HeldPage />);
    const turnOn = await screen.findByRole('button', { name: 'Turn on automatic deletes' });
    await waitFor(() => expect((turnOn as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(turnOn);
    expect(screen.getByText("From now on Brigarr deletes downloads it marks bad, blocks that release and searches again. Downloads you've started deciding are never deleted.")).toBeTruthy();
    expect(m.mock.calls.filter(([, i]) => i?.method === 'POST')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, turn it on' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Turn off automatic deletes' })).toBeTruthy());
    expect(JSON.parse((m.mock.calls.find(([, i]) => i?.method === 'POST')![1] as RequestInit).body as string)).toEqual({ on: true });
  });

  it('Simple shows the plain reason lines above; Advanced also shows paths', async () => {
    mockFetch(routes([job({ files: [badLength('short.mkv')], wouldAutoDelete: true })]));
    const { unmount } = renderSimple(<HeldPage />);
    expect(await screen.findByText('Wrong length: 29 min, expected 58')).toBeTruthy();
    expect(screen.getByText('Would be deleted automatically if that was turned on.')).toBeTruthy();
    expect(screen.queryByText('/held/pack/short.mkv')).toBeNull();
    unmount();
    cleanup();
    mockFetch(routes([job({ files: [badLength('short.mkv')] })]));
    render(<HeldPage />);
    expect(await screen.findByText('/held/pack/short.mkv')).toBeTruthy();
    expect(screen.getByText(/Sonarr/)).toBeTruthy();
  });

  it('nothing waiting says "No held copies ✓" only after the list loaded', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/held') await gate;
      const body = url === '/api/held' ? { jobs: [] } : { on: false };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    }));
    render(<HeldPage />);
    expect(screen.queryByText('No held copies ✓')).toBeNull();
    release();
    expect(await screen.findByText('No held copies ✓')).toBeTruthy();
  });

  it('an import that failed shows its note, is not shown as imported, and can be approved again', async () => {
    const note = 'Import failed — check Sonarr before approving again';
    const m = mockFetch(routes([job({ files: [file('e1.mkv', { decision: 'approved', notes: [note] })] })], { 'POST /api/held/4/decide': () => [200, job()] }));
    render(<HeldPage />);
    expect(await screen.findByText(note)).toBeTruthy();
    expect(screen.queryByText(/Imported/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Approve 1' }));
    await waitFor(() => expect(decideBodies(m)).toHaveLength(1));
    expect(decideBodies(m)[0].approve).toEqual(['/held/pack/e1.mkv']);
  });

  it('a partial import note shows at the top of the row', async () => {
    const note = 'Import may be partial — check Sonarr before deciding';
    mockFetch(routes([job({ files: [file('e1.mkv', { notes: [note] })] })]));
    render(<HeldPage />);
    const el = await screen.findByText(note);
    const panel = el.closest('[data-testid="held-job"]')!;
    expect(panel.firstElementChild?.textContent).toContain(note);
  });

  it('a "passed" row has no decision buttons', async () => {
    mockFetch(routes([job({ reason: 'passed', files: [file('e1.mkv')] })]));
    render(<HeldPage />);
    expect(await screen.findByText('Checked ✓ — importing shortly')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Approve/ })).toBeNull();
  });
});

describe('sidebar held count', () => {
  it('shows the held count', async () => {
    mockFetch({ 'GET /api/held': () => [200, { jobs: [job(), job({ id: 5 }), job({ id: 6, status: 'done' })] }] });
    render(<HeldCountProvider><AppSidebar active="library" onSelect={() => {}} /></HeldCountProvider>);
    const item = await screen.findByRole('button', { name: /Held copies/ });
    await waitFor(() => expect(within(item).getByText('2')).toBeTruthy());
    expect((item as HTMLButtonElement).disabled).toBe(false);
  });
});
