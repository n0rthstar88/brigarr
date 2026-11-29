import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { AdminRequest } from '@brigarr/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RequestSettings } from '../../src/web/pages/Accounts';
import { DownloadsPage } from '../../src/web/pages/Downloads';
import { RequestsPage } from '../../src/web/pages/Requests';
import { mockFetch } from './fixtures';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const r = (o: Partial<AdminRequest> = {}): AdminRequest => ({
  id: 4, kind: 'movie', tmdbId: 2, title: 'Movie 2', year: 2001, poster: null, seasons: null, requester: 'Emily', followers: ['Ben'],
  state: 'requested', reason: null, progress: null, etaSec: null, createdAt: '2026-11-26T10:00:00Z', decidedBy: null, ...o,
});
const posts = (m: ReturnType<typeof mockFetch>, url: string) =>
  m.mock.calls.filter(([u, i]) => u === url && (i?.method === 'POST' || i?.method === 'PUT')).map((c) => JSON.parse((c[1] as RequestInit).body as string));

describe('admin requests', () => {
  it('decline needs a reason before the button works', async () => {
    const m = mockFetch({
      'GET /api/requests?tab=waiting': () => [200, { requests: [r()], waiting: 1 }],
      'POST /api/requests/4/decide': () => [200, r({ state: 'declined', reason: 'Not on Usenet yet' })],
    });
    render(<RequestsPage />);
    const card = await screen.findByRole('region', { name: 'Movie 2' });
    expect(within(card).getByText(/Emily/)).toBeTruthy();
    expect(within(card).getByText(/also wanted by Ben/)).toBeTruthy();
    fireEvent.click(within(card).getByRole('button', { name: 'Decline…' }));
    const go = within(card).getByRole('button', { name: 'Decline' }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    fireEvent.change(within(card).getByLabelText('Reason (the guest sees this)'), { target: { value: 'Not on Usenet yet' } });
    expect(go.disabled).toBe(false);
    fireEvent.click(go);
    await waitFor(() => expect(posts(m, '/api/requests/4/decide')).toEqual([{ approve: false, reason: 'Not on Usenet yet' }]));
  });

  it('review request shows a section picker', async () => {
    const m = mockFetch({
      'GET /api/requests?tab=waiting': () => [200, { requests: [r({ state: 'review' })], waiting: 1 }],
      'POST /api/requests/4/decide': () => [200, r({ state: 'searching' })],
    });
    render(<RequestsPage />);
    const card = await screen.findByRole('region', { name: 'Movie 2' });
    expect(within(card).getByText(/Choose where it goes/)).toBeTruthy();
    fireEvent.change(within(card).getByLabelText('Section'), { target: { value: 'kids-movies' } });
    fireEvent.click(within(card).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(posts(m, '/api/requests/4/decide')).toEqual([{ approve: true, section: 'kids-movies' }]));
  });
});

describe('downloads', () => {
  it('downloads shows percent and time left', async () => {
    mockFetch({ 'GET /api/downloads': () => [200, { sab: [{ nzoId: 'n', name: 'Lo.2009.1080p', category: 'movies', percent: 42, etaSec: 750, sizeMb: 2150, status: 'Downloading' }], sonarr: [], radarr: null, held: 2, stuck: 0, errors: ["Radarr didn't answer."] }] });
    render(<DownloadsPage />);
    expect(await screen.findByText('Lo.2009.1080p')).toBeTruthy();
    expect(screen.getByText(/42%/)).toBeTruthy();
    expect(screen.getByText(/13 min left/)).toBeTruthy();
    expect(screen.getByText("Radarr didn't answer.")).toBeTruthy();
    expect(screen.getByText(/2 held copies/)).toBeTruthy();
  });
});

describe('request settings', () => {
  it('auto-approve toggle saves', async () => {
    const m = mockFetch({
      'GET /api/people': () => [200, { people: [{ jellyfinId: 'u-emily', name: 'Emily', autoApprove: false, movieLimit: null, seasonLimit: null }] }],
      'PUT /api/people/u-emily/settings': () => [200, { ok: true }],
    });
    render(<RequestSettings />);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Auto-approve Emily' }));
    await waitFor(() => expect(posts(m, '/api/people/u-emily/settings')).toEqual([{ jellyfinId: 'u-emily', name: 'Emily', autoApprove: true, movieLimit: null, seasonLimit: null }]));
  });
});
