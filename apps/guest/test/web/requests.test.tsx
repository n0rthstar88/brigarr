import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { GuestRequest, TitleDetails } from '@brigarr/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RequestsPage } from '../../src/web/pages/Requests';
import { TitlePage } from '../../src/web/pages/Title';
import { bodies, mockFetch, viewer } from './fixtures';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const show = (o: Partial<TitleDetails> = {}): TitleDetails => ({
  kind: 'show', tmdbId: 5, title: 'Bluey', year: 2018, poster: null, available: false, backdrop: null, overview: '', rating: 'TV-Y', runtimeMin: 7,
  seasons: 3, genres: [], cast: [], similar: [], trailer: null, watchUrl: null, requestable: true, seasonNumbers: [1, 2, 3], ...o,
});
const req = (o: Partial<GuestRequest> = {}): GuestRequest => ({
  id: 'r1', kind: 'movie', tmdbId: 2, title: 'Toy Story', poster: null, seasons: null, state: 'requested', progress: null, etaSec: null, reason: null, watchUrl: null, createdAt: '2026-11-26T10:00:00Z', ...o,
});

describe('requesting', () => {
  it('Request button asks for seasons on a show and sends them', async () => {
    const m = mockFetch({
      'GET /api/title/show/5': () => [200, show()],
      'GET /api/requests': () => [200, { requests: [] }],
      'POST /api/requests': () => [200, req({ kind: 'show', tmdbId: 5, title: 'Bluey', seasons: [2, 3] })],
    });
    render(<TitlePage kind="show" id={5} onOpen={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Request…' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Choose seasons' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Season 2' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Season 3' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
    await waitFor(() => expect(bodies(m, '/api/requests')).toEqual([{ kind: 'show', tmdbId: 5, seasons: [2, 3] }]));
    expect(await screen.findByText("Requested — we'll let you know")).toBeTruthy();
  });

  it('a movie is requested with one press; an open request shows its state instead', async () => {
    const m = mockFetch({
      'GET /api/title/movie/2': () => [200, show({ kind: 'movie', tmdbId: 2, title: 'Toy Story', seasonNumbers: [] })],
      'GET /api/requests': () => [200, { requests: [req({ state: 'downloading', progress: 0.5, etaSec: 600 })] }],
    });
    render(<TitlePage kind="movie" id={2} onOpen={() => {}} />);
    expect(await screen.findByText(/Downloading · 50%/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Request' })).toBeNull();
    expect(bodies(m, '/api/requests')).toEqual([]);
  });
});

describe('declines show on the title page (James 2026-12-04: Ponyo looked like nothing happened)', () => {
  const movie = () => show({ kind: 'movie', tmdbId: 2, title: 'Toy Story', seasonNumbers: [] });

  it('a declined request shows its reason, and the button offers to ask again', async () => {
    mockFetch({
      'GET /api/title/movie/2': () => [200, movie()],
      'GET /api/requests': () => [200, { requests: [req({ state: 'declined', reason: 'That is already in the library.' })] }],
    });
    render(<TitlePage kind="movie" id={2} onOpen={() => {}} />);
    expect(await screen.findByText('Declined — That is already in the library.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Request again' })).toBeTruthy();
  });

  it('the newest request wins: an open one after an old decline shows its state', async () => {
    mockFetch({
      'GET /api/title/movie/2': () => [200, movie()],
      'GET /api/requests': () => [200, { requests: [req({ id: 'new', state: 'searching' }), req({ id: 'old', state: 'declined', reason: 'No' })] }],
    });
    render(<TitlePage kind="movie" id={2} onOpen={() => {}} />);
    expect(await screen.findByText(/Searching|Looking/)).toBeTruthy();
    expect(screen.queryByText(/Declined/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Request/ })).toBeNull();
  });

  it('after Request, a decline that comes back a moment later shows without leaving the page', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let answer: GuestRequest[] = [];
      mockFetch({
        'GET /api/title/movie/2': () => [200, movie()],
        'GET /api/requests': () => [200, { requests: answer }],
        'POST /api/requests': () => { answer = [req()]; return [200, req()]; },
      });
      render(<TitlePage kind="movie" id={2} onOpen={() => {}} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Request' }));
      expect(await screen.findByText("Requested — we'll let you know")).toBeTruthy();
      answer = [req({ state: 'declined', reason: 'That is already in the library.' })];
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await screen.findByText('Declined — That is already in the library.')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Request again' })).toBeTruthy();
    } finally { vi.useRealTimers(); }
  });
});

describe('My requests', () => {
  it('My requests shows progress and time left; declined shows the reason; ready links to Jellyfin', async () => {
    mockFetch({
      'GET /api/requests': () => [200, { requests: [
        req({ state: 'downloading', progress: 0.42, etaSec: 750 }),
        req({ id: 'r2', title: 'John Wick', state: 'declined', reason: 'Not on Usenet yet' }),
        req({ id: 'r3', title: 'Lo', state: 'ready', watchUrl: 'https://cinema.example.test/web/#/details?id=x' }),
      ] }],
      'GET /api/approvals': () => [200, { approvals: [] }],
    });
    render(<RequestsPage viewer={viewer} onOpen={() => {}} />);
    const dl = await screen.findByRole('region', { name: 'Toy Story' });
    expect(within(dl).getByText(/Downloading · 42% · 13 min left/)).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'John Wick' })).getByText(/Not on Usenet yet/)).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Lo' })).getByRole('link', { name: 'Watch in Jellyfin' })).toBeTruthy();
  });

  it('owner sees requests to approve and can decline with a reason', async () => {
    const m = mockFetch({
      'GET /api/requests': () => [200, { requests: [] }],
      'GET /api/approvals': () => [200, { approvals: [{ adminId: 7, kind: 'movie', tmdbId: 2, title: 'Toy Story', seasons: null, requester: 'Emily', state: 'requested' }] }],
      'POST /api/approvals/7': () => [200, { ok: true }],
    });
    render(<RequestsPage viewer={{ ...viewer, role: 'owner' }} onOpen={() => {}} />);
    const card = await screen.findByRole('region', { name: 'Approve Toy Story' });
    fireEvent.click(within(card).getByRole('button', { name: 'Decline…' }));
    fireEvent.change(within(card).getByLabelText('Reason'), { target: { value: 'Not yet' } });
    fireEvent.click(within(card).getByRole('button', { name: 'Decline' }));
    await waitFor(() => expect(bodies(m, '/api/approvals/7')).toEqual([{ approve: false, reason: 'Not yet' }]));
  });
});
