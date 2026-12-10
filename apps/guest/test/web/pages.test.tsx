import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { TitleDetails } from '@brigarr/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountPage } from '../../src/web/pages/Account';
import { HomePage } from '../../src/web/pages/Home';
import { SignInPage } from '../../src/web/pages/SignIn';
import { TitlePage } from '../../src/web/pages/Title';
import { bodies, mockFetch, viewer } from './fixtures';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const title = (o: Partial<TitleDetails> = {}): TitleDetails => ({
  kind: 'movie', tmdbId: 671, title: 'Harry Potter', year: 2001, poster: '/img/w342/pppppppppp.jpg?k=movie&id=671', available: true,
  backdrop: null, overview: 'A boy wizard.', rating: 'PG', runtimeMin: 152, seasons: null, genres: ['Fantasy'],
  cast: [{ personId: 7, name: 'Daniel', character: 'Harry', photo: null }], similar: [],
  trailer: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', watchUrl: 'https://cinema.example.test/web/#/details?id=abc', requestable: false, seasonNumbers: [], ...o,
});

describe('sign in', () => {
  it("sign-in shows the server's message on 401 and 429", async () => {
    let status = 401;
    mockFetch({ 'POST /api/signin': () => [status, { error: status === 401 ? "That username and password didn't work." : 'Too many tries. Wait a few minutes and try again.' }] });
    const onSignedIn = vi.fn();
    render(<SignInPage onSignedIn={onSignedIn} />);
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'emily' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText("That username and password didn't work.")).toBeTruthy();
    status = 429;
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Too many tries. Wait a few minutes and try again.')).toBeTruthy();
    expect(onSignedIn).not.toHaveBeenCalled();
  });
});

describe('home', () => {
  it('home renders rows and a row error', async () => {
    mockFetch({ 'GET /api/home': () => [200, { rows: [
      { id: 'trending', title: 'Trending this week', items: [{ kind: 'movie', tmdbId: 1, title: 'Lo', year: 2009, poster: null, available: true }], error: null },
      { id: 'upcoming', title: 'Coming soon', items: [], error: "Couldn't load this row." },
    ] }] });
    render(<HomePage onOpen={() => {}} />);
    expect(await screen.findByRole('heading', { name: 'Trending this week' })).toBeTruthy();
    expect(screen.getByText('Lo')).toBeTruthy();
    expect(screen.getByText('In your library')).toBeTruthy();
    expect(screen.getByText("Couldn't load this row.")).toBeTruthy();
  });
});

describe('title', () => {
  it('title shows Watch in Jellyfin when available and no trailer iframe', async () => {
    mockFetch({ 'GET /api/title/movie/671': () => [200, title()] });
    const { container } = render(<TitlePage kind="movie" id={671} onOpen={() => {}} />);
    const watch = await screen.findByRole('link', { name: 'Watch in Jellyfin' });
    expect(watch.getAttribute('href')).toBe('https://cinema.example.test/web/#/details?id=abc');
    const trailer = screen.getByRole('link', { name: 'Trailer' });
    expect(trailer.getAttribute('target')).toBe('_blank');
    expect(trailer.getAttribute('rel')).toBe('noopener noreferrer');
    expect(container.querySelector('iframe')).toBeNull();
  });

  it('a title that cannot be requested says so; not in library says so', async () => {
    mockFetch({ 'GET /api/title/movie/671': () => [200, title({ available: false, watchUrl: null, trailer: null })], 'GET /api/requests': () => [200, { requests: [] }] });
    render(<TitlePage kind="movie" id={671} onOpen={() => {}} />);
    expect(await screen.findByText("This can't be requested on this account.")).toBeTruthy();
    expect(screen.getByText('Not in the library yet')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Request' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Trailer' })).toBeNull();
  });

  it('a hidden or unknown title says not found', async () => {
    mockFetch({ 'GET /api/title/movie/5': () => [404, { error: 'not found' }] });
    render(<TitlePage kind="movie" id={5} onOpen={() => {}} />);
    expect(await screen.findByText("We couldn't find that title.")).toBeTruthy();
  });
});

describe('title: on the server', () => {
  const show = title({ kind: 'show', tmdbId: 1622, title: 'As Told By Ginger', seasons: 3 });
  const ep = (episode: number, state: string, percent: number | null = null) => ({ episode, title: `E${episode}`, airDate: '2001-01-01T00:00:00Z', state, percent });

  it('a show lists seasons "x of y" and folds open to episode states', async () => {
    mockFetch({
      'GET /api/title/show/1622': () => [200, show],
      'GET /api/title/show/1622/progress': () => [200, { progress: { kind: 'show', seasons: [
        { season: 2, aired: 1, onDisk: 1, total: 1, episodes: [ep(1, 'ready')] },
        { season: 1, aired: 4, onDisk: 1, total: 5, episodes: [ep(1, 'ready'), ep(2, 'downloading', 45), ep(3, 'checking'), ep(4, 'missing'), ep(5, 'not-aired')] },
      ] } }],
    });
    render(<TitlePage kind="show" id={1622} onOpen={() => {}} />);
    expect(await screen.findByRole('heading', { name: 'On the server' })).toBeTruthy();
    expect(screen.getByText('Season 2 · 1 of 1 ✓')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Season 1 · 1 of 4/ }));
    expect(screen.getByText('Downloading 45%')).toBeTruthy();
    expect(screen.getByText('Being checked')).toBeTruthy();
    expect(screen.getByText('Missing')).toBeTruthy();
    expect(screen.getByText('Not aired yet')).toBeTruthy();
    expect(screen.queryAllByRole('button', { name: /Search|Monitor|Grab/ })).toEqual([]);
  });

  it('a movie says one plain line', async () => {
    mockFetch({
      'GET /api/title/movie/671': () => [200, title({ available: false, watchUrl: null })],
      'GET /api/title/movie/671/progress': () => [200, { progress: { kind: 'movie', state: 'downloading', percent: 12 } }],
      'GET /api/requests': () => [200, { requests: [] }],
    });
    render(<TitlePage kind="movie" id={671} onOpen={() => {}} />);
    expect(await screen.findByText('On the server: Downloading 12%')).toBeTruthy();
  });

  it('no progress, or the admin down, shows nothing new', async () => {
    mockFetch({ 'GET /api/title/movie/671': () => [200, title()], 'GET /api/title/movie/671/progress': () => [500, { error: 'x' }] });
    render(<TitlePage kind="movie" id={671} onOpen={() => {}} />);
    await screen.findByRole('link', { name: 'Watch in Jellyfin' });
    await waitFor(() => expect(screen.queryByText(/On the server/)).toBeNull());
  });
});

describe('account', () => {
  it('account switches to kids profile after setting a PIN', async () => {
    const m = mockFetch({
      'POST /api/pin': () => [200, { ok: true }],
      'POST /api/kids-profile/on': () => [200, { ok: true }],
    });
    const changed = vi.fn();
    render(<AccountPage session={{ signedIn: true, kidsLocked: false, pinSet: false, viewer }} onChanged={changed} />);
    fireEvent.click(screen.getByRole('button', { name: 'Switch to kids profile' }));
    fireEvent.change(screen.getByLabelText('New PIN (4 to 6 digits)'), { target: { value: '2468' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save PIN and switch' }));
    await waitFor(() => expect(bodies(m, '/api/kids-profile/on')).toHaveLength(1));
    expect(bodies(m, '/api/pin')).toEqual([{ pin: '2468' }]);
    expect(changed).toHaveBeenCalled();
  });

  it('leave kids profile asks for the PIN; forgot PIN asks for the password', async () => {
    const m = mockFetch({
      'POST /api/kids-profile/off': () => [403, { error: "That PIN didn't work." }],
      'POST /api/pin/reset': () => [200, { ok: true }],
    });
    render(<AccountPage session={{ signedIn: true, kidsLocked: true, pinSet: true, viewer: { ...viewer, kidsProfile: true } }} onChanged={() => {}} />);
    expect(screen.queryByRole('button', { name: 'Switch to kids profile' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Leave kids profile' }));
    fireEvent.change(screen.getByLabelText('PIN'), { target: { value: '1111' } });
    fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
    expect(await screen.findByText("That PIN didn't work.")).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Forgot PIN' }));
    fireEvent.change(screen.getByLabelText("Emily's Jellyfin password"), { target: { value: 'pw' } });
    fireEvent.click(screen.getByRole('button', { name: 'Clear PIN and leave' }));
    await waitFor(() => expect(bodies(m, '/api/pin/reset')).toEqual([{ password: 'pw' }]));
  });

  it('email settings save and test button', async () => {
    const m = mockFetch({
      'GET /api/email': () => [200, { address: null, onReady: false, onDeclined: false }],
      'PUT /api/email': () => [200, { address: 'emily@example.com', onReady: true, onDeclined: true }],
      'POST /api/email/test': () => [200, { ok: true }],
    });
    render(<AccountPage session={{ signedIn: true, kidsLocked: false, pinSet: false, viewer }} onChanged={() => {}} />);
    fireEvent.change(await screen.findByLabelText('Email address'), { target: { value: 'emily@example.com' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Email me when a request is ready' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Email me when a request is declined' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save email settings' }));
    await waitFor(() => expect(m.mock.calls.some(([u, i]) => u === '/api/email' && i?.method === 'PUT')).toBe(true));
    const put = m.mock.calls.find(([u, i]) => u === '/api/email' && i?.method === 'PUT')!;
    expect(JSON.parse((put[1] as RequestInit).body as string)).toEqual({ address: 'emily@example.com', onReady: true, onDeclined: true });
    fireEvent.click(await screen.findByRole('button', { name: 'Send a test email' }));
    expect(await screen.findByText('Test email sent.')).toBeTruthy();
  });

  it('a kid account has no profile switch', () => {
    mockFetch({});
    render(<AccountPage session={{ signedIn: true, kidsLocked: false, pinSet: false, viewer: { ...viewer, role: 'kid' } }} onChanged={() => {}} />);
    expect(screen.queryByRole('button', { name: 'Switch to kids profile' })).toBeNull();
    expect(screen.getByText('Kid account')).toBeTruthy();
  });
});
