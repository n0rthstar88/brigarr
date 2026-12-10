// The movie page: Radarr's movie page inside Brigarr.
import type { MovieDetails } from '@brigarr/contracts';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MoviePage } from '../../src/web/pages/Movie';
import { ViewModeProvider } from '../../src/web/view-mode';
import { mockFetch } from './fixtures';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function movie(over: Partial<MovieDetails> = {}): MovieDetails {
  return {
    id: 5, title: 'Lo', year: 2019, status: 'released', studio: 'A24', runtimeMin: 101, certification: 'PG-13', overview: 'A film.',
    path: '/data3/Movies/Lo (2019)', qualityProfile: 'HD-1080p', monitored: true, sizeBytes: 2e9, posterUrl: null, section: 'Movies',
    file: { id: 77, relativePath: 'Lo.mkv', path: '/data3/Movies/Lo (2019)/Lo.mkv', sizeBytes: 2e9, quality: 'WEBDL-1080p', resolution: '1920x1080', videoCodec: 'x265', audio: ['English'], subtitles: ['English'], releaseGroup: 'BRIGTEST' },
    download: null, writes: true, ...over,
  };
}
const GET = 'GET /api/movies/5';
const posts = (f: ReturnType<typeof mockFetch>, url: string) => f.mock.calls.filter(([u, i]) => u === url && i?.method === 'POST');
const advanced = (ui: React.ReactElement) => render(<ViewModeProvider initial="advanced">{ui}</ViewModeProvider>);

describe('movie page', () => {
  it('shows the header and the file like Radarr', async () => {
    mockFetch({ [GET]: () => [200, movie()] });
    advanced(<MoviePage movieId={5} onNavigate={() => {}} />);
    expect(await screen.findByRole('heading', { name: 'Lo (2019)' })).toBeTruthy();
    const head = screen.getByTestId('movie-head');
    expect(within(head).getByText('Movies')).toBeTruthy();
    expect(within(head).getByText(/HD-1080p/)).toBeTruthy();
    expect(screen.getByText(/WEBDL-1080p · 1920x1080/)).toBeTruthy();
    expect(screen.getByText('/data3/Movies/Lo (2019)/Lo.mkv')).toBeTruthy();
  });

  it('no file is a red Missing; a download shows its percent; held links to Held copies', async () => {
    mockFetch({ [GET]: () => [200, movie({ file: null, download: { kind: 'downloading', percent: 40, etaSec: null } })] });
    advanced(<MoviePage movieId={5} onNavigate={() => {}} />);
    expect(await screen.findByText('Missing')).toBeTruthy();
    expect(screen.getByText('Downloading 40%')).toBeTruthy();
    cleanup();
    const nav = vi.fn();
    mockFetch({ [GET]: () => [200, movie({ download: { kind: 'held', heldJobId: 3 } })] });
    advanced(<MoviePage movieId={5} onNavigate={nav} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Held in Brigarr' }));
    expect(nav).toHaveBeenCalledWith('held-copies');
  });

  it('monitor posts; Search shows Searching… until Radarr is done', async () => {
    let state = 'running';
    const f = mockFetch({
      [GET]: () => [200, movie()],
      'POST /api/movies/5/monitor': () => [200, { ok: true }],
      'POST /api/movies/5/search': () => [200, { commandId: 88 }],
      'GET /api/movies/5/commands/88': () => [200, { id: 88, state, message: null }],
    });
    advanced(<MoviePage movieId={5} onNavigate={() => {}} commandPollMs={20} />);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Monitor the movie' }));
    await waitFor(() => expect(posts(f, '/api/movies/5/monitor')).toHaveLength(1));
    expect(JSON.parse((posts(f, '/api/movies/5/monitor')[0]![1] as RequestInit).body as string)).toEqual({ monitored: false });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByText('Searching…')).toBeTruthy();
    state = 'done';
    expect(await screen.findByText('Search finished')).toBeTruthy();
  });

  it('writes off disables the buttons and says why', async () => {
    mockFetch({ [GET]: () => [200, movie({ writes: false })] });
    advanced(<MoviePage movieId={5} onNavigate={() => {}} />);
    await screen.findByRole('heading', { name: 'Lo (2019)' });
    for (const name of ['Refresh & Scan', 'Search', 'Interactive Search']) {
      expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true);
    }
    expect(screen.getByText(/writes are off/i)).toBeTruthy();
  });

  it('a movie Radarr no longer has says so with a way back; Radarr down offers Try again', async () => {
    mockFetch({ [GET]: () => [404, { error: "This movie isn't in Radarr any more." }] });
    const nav = vi.fn();
    advanced(<MoviePage movieId={5} onNavigate={nav} />);
    expect(await screen.findByText("This movie isn't in Radarr any more.")).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '← Library' }));
    expect(nav).toHaveBeenCalledWith('library');
    cleanup();
    let n = 0;
    mockFetch({ [GET]: () => (++n === 1 ? [409, { error: "Can't reach Radarr. Try again." }] : [200, movie()]) });
    advanced(<MoviePage movieId={5} onNavigate={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'Lo (2019)' })).toBeTruthy();
  });

  it('History tab lists Radarr events; Simple hides the path and group', async () => {
    mockFetch({
      [GET]: () => [200, movie()],
      'GET /api/movies/5/history': () => [200, { events: [{ at: '2026-12-09T07:00:00Z', kind: 'imported', sourceTitle: 'Lo.2019', quality: 'WEBDL-1080p', message: null }] }],
    });
    render(<ViewModeProvider initial="simple"><MoviePage movieId={5} onNavigate={() => {}} /></ViewModeProvider>);
    await screen.findByRole('heading', { name: 'Lo (2019)' });
    expect(screen.queryByText(/data3/)).toBeNull();
    expect(screen.queryByText(/BRIGTEST/)).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'History' }));
    expect(await screen.findByText('Imported')).toBeTruthy();
  });
});
