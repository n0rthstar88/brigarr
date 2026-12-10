// The show page: Sonarr's series page inside Brigarr.
import type { EpisodeView, ShowDetails } from '@brigarr/contracts';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ShowPage } from '../../src/web/pages/Show';
import { ViewModeProvider } from '../../src/web/view-mode';
import { mockFetch } from './fixtures';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const ep = (id: number, season: number, episode: number, over: Partial<EpisodeView> = {}): EpisodeView => ({
  id, season, episode, title: `Episode ${episode}`, airDate: '2001-01-01T00:00:00Z', aired: true, monitored: true, overview: null,
  fileId: null, status: null, ...over,
});

function show(over: Partial<ShowDetails> = {}): ShowDetails {
  return {
    id: 243, title: 'As Told By Ginger', year: 2000, status: 'ended', network: 'Nickelodeon', runtimeMin: 25, certification: 'TV-Y7',
    overview: 'Ginger Foutley…', path: '/data2/Kids/As Told By Ginger', qualityProfile: 'HD-1080p', monitored: true, sizeBytes: 8e9,
    posterUrl: null, section: 'Kids Shows', writes: true,
    seasons: [
      { season: 4, monitored: true, aired: 0, onDisk: 0, total: 1, sizeBytes: 0, episodes: [ep(41, 4, 1, { aired: false })] },
      { season: 1, monitored: true, aired: 4, onDisk: 3, total: 4, sizeBytes: 4e9, episodes: [
        ep(11, 1, 13, { fileId: 51 }), ep(12, 1, 14, { fileId: 60 }), ep(13, 1, 15, { fileId: 60 }), ep(14, 1, 16, { fileId: 60 }),
        ep(15, 1, 17, { status: { kind: 'downloading', percent: 45, etaSec: 60 } }),
      ] },
      { season: 0, monitored: false, aired: 1, onDisk: 1, total: 1, sizeBytes: 1e8, episodes: [ep(100, 0, 1, { fileId: 70, title: 'The Party' })] },
    ],
    files: [
      { id: 51, relativePath: 'S01E13.mp4', path: '/d/S01E13.mp4', sizeBytes: 2e8, quality: 'WEBDL-480p', resolution: '768x576', videoCodec: 'x264', audio: ['English'], subtitles: [], releaseGroup: 'AndreMor', episodeIds: [11] },
      { id: 60, relativePath: 'S01E14-E16.mp4', path: '/d/S01E14-E16.mp4', sizeBytes: 6e8, quality: 'WEBDL-480p', resolution: '768x576', videoCodec: 'x264', audio: ['English'], subtitles: [], releaseGroup: 'AndreMor', episodeIds: [12, 13, 14] },
      { id: 70, relativePath: 'S00E01.avi', path: '/d/S00E01.avi', sizeBytes: 1e8, quality: 'DVD', resolution: '512x384', videoCodec: 'XviD', audio: [], subtitles: [], releaseGroup: 'OSiTV', episodeIds: [100] },
    ],
    ...over,
  };
}

const GET = 'GET /api/shows/243';
const posts = (f: ReturnType<typeof mockFetch>, url: string) => f.mock.calls.filter(([u, i]) => u === url && i?.method === 'POST');
const body = (f: ReturnType<typeof mockFetch>, url: string, n = 0) => JSON.parse((posts(f, url)[n]![1] as RequestInit).body as string);
const advanced = (ui: React.ReactElement) => render(<ViewModeProvider initial="advanced">{ui}</ViewModeProvider>);

describe('show page', () => {
  it('lays the show out like Sonarr: header, seasons newest first, specials last', async () => {
    mockFetch({ [GET]: () => [200, show()] });
    advanced(<ShowPage showId={243} onNavigate={() => {}} />);
    expect(await screen.findByRole('heading', { name: 'As Told By Ginger (2000)' })).toBeTruthy();
    const head = screen.getByTestId('show-head');
    expect(within(head).getByText('Kids Shows')).toBeTruthy();
    expect(within(head).getByText(/HD-1080p/)).toBeTruthy();
    const seasons = screen.getAllByTestId('season').map((s) => s.getAttribute('data-season'));
    expect(seasons).toEqual(['4', '1', '0']);
    expect(within(screen.getAllByTestId('season')[0]!).getByText('Not aired yet')).toBeTruthy();
    expect(within(screen.getAllByTestId('season')[1]!).getByText('3 of 4')).toBeTruthy();
  });

  it('a multi-episode file shows once with its range; the other episodes say they are part of it', async () => {
    mockFetch({ [GET]: () => [200, show()] });
    advanced(<ShowPage showId={243} onNavigate={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: /Season 1/ }));
    const rows = screen.getAllByTestId('episode');
    const byId = (id: string) => rows.find((r) => r.getAttribute('data-episode') === id)!;
    expect(within(byId('12')).getByText(/E14–E16/)).toBeTruthy();
    expect(within(byId('12')).getByText(/WEBDL-480p · 768x576/)).toBeTruthy();
    expect(within(byId('13')).getByText('Part of E14–E16')).toBeTruthy();
    expect(within(byId('15')).getByText('Downloading 45%')).toBeTruthy();
  });

  it('a monitor switch posts the change', async () => {
    const f = mockFetch({ [GET]: () => [200, show()], 'POST /api/shows/243/monitor': () => [200, { ok: true }] });
    advanced(<ShowPage showId={243} onNavigate={() => {}} />);
    const season1 = (await screen.findAllByTestId('season'))[1]!;
    fireEvent.click(within(season1).getByRole('checkbox', { name: 'Monitor Season 1' }));
    await waitFor(() => expect(posts(f, '/api/shows/243/monitor')).toHaveLength(1));
    expect(body(f, '/api/shows/243/monitor')).toEqual({ scope: 'season', season: 1, monitored: false });
  });

  it('Search shows Searching… until Sonarr is done, then the result', async () => {
    let state = 'running';
    const f = mockFetch({
      [GET]: () => [200, show()],
      'POST /api/shows/243/search': () => [200, { commandId: 77 }],
      'GET /api/shows/243/commands/77': () => [200, { id: 77, state, message: state === 'done' ? 'Completed' : null }],
    });
    advanced(<ShowPage showId={243} onNavigate={() => {}} commandPollMs={20} />);
    const season1 = (await screen.findAllByTestId('season'))[1]!;
    fireEvent.click(within(season1).getByRole('button', { name: 'Search' }));
    expect(await within(season1).findByText('Searching…')).toBeTruthy();
    expect(body(f, '/api/shows/243/search')).toEqual({ scope: 'season', season: 1 });
    state = 'done';
    expect(await within(season1).findByText('Search finished')).toBeTruthy();
  });

  it('writes off disables the buttons and says why', async () => {
    mockFetch({ [GET]: () => [200, show({ writes: false })] });
    advanced(<ShowPage showId={243} onNavigate={() => {}} />);
    await screen.findByRole('heading', { name: 'As Told By Ginger (2000)' });
    expect((screen.getByRole('button', { name: 'Refresh & Scan' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Search Monitored' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/writes are off/i)).toBeTruthy();
  });

  it('a show Sonarr no longer has says so with a way back', async () => {
    mockFetch({ [GET]: () => [404, { error: "This show isn't in Sonarr any more." }] });
    const nav = vi.fn();
    advanced(<ShowPage showId={243} onNavigate={nav} />);
    expect(await screen.findByText("This show isn't in Sonarr any more.")).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '← Library' }));
    expect(nav).toHaveBeenCalledWith('library');
  });

  it('Sonarr down says so and Try again asks again', async () => {
    let n = 0;
    mockFetch({ [GET]: () => (++n === 1 ? [409, { error: "Can't reach Sonarr. Try again." }] : [200, show()]) });
    advanced(<ShowPage showId={243} onNavigate={() => {}} />);
    expect(await screen.findByText("Can't reach Sonarr. Try again.")).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'As Told By Ginger (2000)' })).toBeTruthy();
  });

  it('clicking an episode opens its details with Summary and History', async () => {
    mockFetch({
      [GET]: () => [200, show()],
      'GET /api/shows/243/episodes/11/history': () => [200, { events: [{ at: '2026-12-09T07:33:00Z', kind: 'failed', sourceTitle: 'x', quality: null, message: 'Repair failed' }] }],
    });
    advanced(<ShowPage showId={243} onNavigate={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: /Season 1/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Episode 13 details' }));
    const d = screen.getByRole('dialog', { name: /Episode 13/ });
    expect(within(d).getByText('/d/S01E13.mp4')).toBeTruthy();
    fireEvent.click(within(d).getByRole('tab', { name: 'History' }));
    expect(await within(d).findByText(/Repair failed/)).toBeTruthy();
  });

  it('Simple view hides paths and release groups', async () => {
    mockFetch({ [GET]: () => [200, show()] });
    render(<ViewModeProvider initial="simple"><ShowPage showId={243} onNavigate={() => {}} /></ViewModeProvider>);
    await screen.findByRole('heading', { name: 'As Told By Ginger (2000)' });
    expect(screen.queryByText('/data2/Kids/As Told By Ginger')).toBeNull();
    expect(screen.queryByText(/AndreMor/)).toBeNull();
  });

  it('polls faster while something of the show is downloading', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const f = mockFetch({ [GET]: () => [200, show()] });
    advanced(<ShowPage showId={243} onNavigate={() => {}} />);
    await screen.findByRole('heading', { name: 'As Told By Ginger (2000)' });
    const before = f.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(10_500); });
    expect(f.mock.calls.length).toBeGreaterThan(before);
  });
});

describe('show page step 2: the rest of the header', () => {
  const EDIT = { monitored: true, monitorNewItems: 'all', qualityProfileId: 7, seriesType: 'standard', seasonFolder: true, tags: [] };

  it('Manage Episodes: pick files, type the total size, then delete', async () => {
    const f = mockFetch({ [GET]: () => [200, show()], 'POST /api/shows/243/delete-files': () => [200, { ok: true }] });
    advanced(<ShowPage showId={243} onNavigate={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Manage Episodes' }));
    const d = screen.getByRole('dialog', { name: 'Manage Episodes' });
    fireEvent.click(within(d).getByRole('checkbox', { name: /S01E14–E16/ }));
    fireEvent.click(within(d).getByRole('checkbox', { name: /S01E13/ }));
    const del = within(d).getByRole('button', { name: 'Delete 2 files' }) as HTMLButtonElement;
    expect(del.disabled).toBe(true);
    fireEvent.change(within(d).getByLabelText(/Type 800\.0 MB to confirm/), { target: { value: '800.0 mb' } });
    expect(del.disabled).toBe(false);
    fireEvent.click(del);
    await waitFor(() => expect(posts(f, '/api/shows/243/delete-files')).toHaveLength(1));
    expect(body(f, '/api/shows/243/delete-files')).toEqual({ fileIds: [51, 60], confirm: '800.0 mb' });
  });

  it('Delete: type the title, choose about the files, then back to the Library', async () => {
    const f = mockFetch({ [GET]: () => [200, show()], 'POST /api/shows/243/delete': () => [200, { ok: true }] });
    const nav = vi.fn();
    advanced(<ShowPage showId={243} onNavigate={nav} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    const d = screen.getByRole('dialog', { name: 'Delete As Told By Ginger' });
    fireEvent.click(within(d).getByRole('checkbox', { name: /Delete the files too/ }));
    const go = within(d).getByRole('button', { name: 'Delete the show' }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    fireEvent.change(within(d).getByLabelText(/Type the show's title/), { target: { value: 'as told by ginger' } });
    fireEvent.click(go);
    await waitFor(() => expect(nav).toHaveBeenCalledWith('library'));
    expect(body(f, '/api/shows/243/delete')).toEqual({ deleteFiles: true, addExclusion: false, confirm: 'as told by ginger' });
  });

  it("Edit: loads Sonarr's values and saves the change", async () => {
    const f = mockFetch({
      [GET]: () => [200, show()],
      'GET /api/shows/243/edit': () => [200, { edit: EDIT, qualityProfiles: [{ id: 7, name: 'HD-1080p' }, { id: 8, name: 'SD' }], tags: [{ id: 3, label: 'kids' }] }],
      'PUT /api/shows/243/edit': () => [200, { ok: true }],
      'GET /api/layout': () => [200, { drives: ['data'], defaultDrive: 'data' }],
    });
    advanced(<ShowPage showId={243} onNavigate={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    const d = await screen.findByRole('dialog', { name: 'Edit As Told By Ginger' });
    fireEvent.change(await within(d).findByLabelText('Quality profile'), { target: { value: '8' } });
    fireEvent.click(within(d).getByRole('checkbox', { name: 'kids' }));
    fireEvent.click(within(d).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(f.mock.calls.some(([u, i]) => u === '/api/shows/243/edit' && i?.method === 'PUT')).toBe(true));
    const put = f.mock.calls.find(([u, i]) => u === '/api/shows/243/edit' && i?.method === 'PUT')!;
    expect(JSON.parse((put[1] as RequestInit).body as string)).toEqual({ ...EDIT, qualityProfileId: 8, tags: [3] });
    expect(within(d).getByRole('button', { name: 'Move…' })).toBeTruthy();
  });

  it('Preview Rename lists old → new and renames the picked files', async () => {
    const f = mockFetch({
      [GET]: () => [200, show()],
      'GET /api/shows/243/rename': () => [200, { items: [{ fileId: 60, season: 1, episodes: [14, 15, 16], existing: 'Season 1/old.mp4', renamed: 'Season 1/New S01E14-E16.mp4' }] }],
      'POST /api/shows/243/rename': () => [200, { commandId: 79 }],
      'GET /api/shows/243/commands/79': () => [200, { id: 79, state: 'done', message: null }],
    });
    advanced(<ShowPage showId={243} onNavigate={() => {}} commandPollMs={20} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Preview Rename' }));
    const d = screen.getByRole('dialog', { name: 'Preview Rename' });
    expect(await within(d).findByText('Season 1/New S01E14-E16.mp4')).toBeTruthy();
    fireEvent.click(within(d).getByRole('button', { name: 'Rename 1 file' }));
    await waitFor(() => expect(posts(f, '/api/shows/243/rename')).toHaveLength(1));
    expect(body(f, '/api/shows/243/rename')).toEqual({ fileIds: [60] });
    expect(await within(d).findByText('Rename finished')).toBeTruthy();
  });

  it('History lists the whole show with episodes', async () => {
    mockFetch({
      [GET]: () => [200, show()],
      'GET /api/shows/243/history': () => [200, { events: [{ at: '2026-12-09T07:00:00Z', kind: 'failed', sourceTitle: 'x', quality: null, message: 'Repair failed', episode: 'S01E14' }] }],
    });
    advanced(<ShowPage showId={243} onNavigate={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'History' }));
    const d = screen.getByRole('dialog', { name: 'History' });
    expect(await within(d).findByText('S01E14')).toBeTruthy();
    expect(within(d).getByText('Repair failed')).toBeTruthy();
  });

  it('writes off: the changing buttons are disabled, History still works', async () => {
    mockFetch({ [GET]: () => [200, show({ writes: false })] });
    advanced(<ShowPage showId={243} onNavigate={() => {}} />);
    await screen.findByRole('heading', { name: 'As Told By Ginger (2000)' });
    for (const name of ['Preview Rename', 'Manage Episodes', 'Edit', 'Delete']) {
      expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true);
    }
    expect((screen.getByRole('button', { name: 'History' }) as HTMLButtonElement).disabled).toBe(false);
  });
});
