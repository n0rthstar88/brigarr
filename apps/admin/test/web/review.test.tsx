import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { classification, report, row, renderSimple } from './fixtures';

vi.mock('../../src/web/api', () => ({
  getLibrary: vi.fn(), getReport: vi.fn(), runClassification: vi.fn(), pinTitle: vi.fn(), unpinTitle: vi.fn(),
  getChangeLog: vi.fn(), signOut: vi.fn(), refreshLibrary: vi.fn(), getJellyfinUsers: vi.fn(),
}));
import * as api from '../../src/web/api';
import { ReviewPage } from '../../src/web/pages/Review';

const simpsons = row({});
const cartoon = row({
  key: 'radarr:5', source: 'radarr', sourceId: 5, kind: 'movie', title: 'Odd Cartoon', tvdbId: null, certification: null,
  classification: classification({ key: 'radarr:5', stableId: 'tmdb:movie:5', suggested: 'movies', rating: 'unrated', review: ['unrated-kidish'], why: ['No US rating, and it may be for kids'] }),
});
const sources = [
  { app: 'sonarr' as const, ok: true, message: null, refreshedAt: 'x', skipped: 0 },
  { app: 'radarr' as const, ok: true, message: null, refreshedAt: 'x', skipped: 0 },
];

beforeEach(() => {
  vi.mocked(api.getReport).mockResolvedValue(report());
  vi.mocked(api.getLibrary).mockResolvedValue({ items: [simpsons, cartoon], total: 2, sources });
  vi.mocked(api.getChangeLog).mockResolvedValue({ entries: [] });
  vi.mocked(api.pinTitle).mockResolvedValue(classification({ section: 'kids-shows', pinned: 'kids-shows' }));
  vi.mocked(api.unpinTitle).mockResolvedValue(classification({}));
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('review page', () => {
  it('shows the share sorted without review against the target', async () => {
    render(<ReviewPage />);
    const line = await screen.findByText('1,381 of 1,444 titles sorted without review (95.6%), target 95%');
    expect(line.className).toContain('hm-ok');
  });

  it('warns when the target is missed', async () => {
    vi.mocked(api.getReport).mockResolvedValue(report({ noReview: 1300, noReviewShare: 1300 / 1444, meetsTarget: false }));
    render(<ReviewPage />);
    const line = await screen.findByText(/1,300 of 1,444 titles sorted without review/);
    expect(line.className).toContain('hm-wa');
  });

  it('explains reasons in words and pins with one click', async () => {
    const { container } = render(<ReviewPage />);
    const simpsonsReason = (await screen.findByTestId('review-sonarr:2')).querySelector('.hm-reason');
    expect(simpsonsReason?.textContent).toBe('No US rating, and it looks like it could be for kids (Family, Children or Animation genre).');
    expect(container.textContent).not.toContain('unrated-kidish');
    vi.mocked(api.getReport).mockClear();
    const simpsonsRow = screen.getByTestId('review-sonarr:2');
    fireEvent.click(simpsonsRow.querySelector('button[data-section="kids-shows"]')!);
    await waitFor(() => expect(screen.queryByTestId('review-sonarr:2')).toBeNull());
    expect(api.pinTitle).toHaveBeenCalledTimes(1);
    expect(api.pinTitle).toHaveBeenCalledWith('sonarr:2', 'kids-shows');
    expect(api.getReport).toHaveBeenCalled();
  });

  it('offers only movie sections for a movie', async () => {
    render(<ReviewPage />);
    const r = await screen.findByTestId('review-radarr:5');
    const labels = [...r.querySelectorAll('button[data-section]')].map((b) => b.getAttribute('data-section'));
    expect(labels).toEqual(['movies', 'anime-movies', 'kids-movies']);
  });

  it('says when TMDB is off and lists orphan pins', async () => {
    vi.mocked(api.getReport).mockResolvedValue(report({
      tmdb: { enabled: false, ok: true, message: null }, orphanPins: [{ stableId: 'tvdb:71663', section: 'kids-shows' }],
    }));
    render(<ReviewPage />);
    expect(await screen.findByText('TMDB off, using Sonarr/Radarr data only')).toBeTruthy();
    expect(screen.getByText('Pinned title not in library: tvdb:71663 → Kids Shows')).toBeTruthy();
  });

  it('shows a refused pin and keeps the row', async () => {
    vi.mocked(api.pinTitle).mockRejectedValue(new Error("section doesn't fit a movie"));
    render(<ReviewPage />);
    const r = await screen.findByTestId('review-radarr:5');
    fireEvent.click(r.querySelector('button[data-section="movies"]')!);
    expect(await screen.findByText("section doesn't fit a movie")).toBeTruthy();
    expect(screen.getByTestId('review-radarr:5')).toBeTruthy();
  });

  it('shows what would move, corrections, and undoes a recent pin', async () => {
    vi.mocked(api.getChangeLog).mockResolvedValue({ entries: [
      { at: '2026-11-22T12:05:00Z', who: 'James', action: 'pin', target: 'tvdb:71663', key: 'sonarr:2', before: { pinned: null }, after: { pinned: 'kids-shows' } },
    ] });
    render(<ReviewPage />);
    expect(await screen.findByText('Anime (shared folder)')).toBeTruthy();
    expect(screen.getByText('Your corrections so far: 2')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(api.unpinTitle).toHaveBeenCalledWith('sonarr:2'));
  });

  it('runs classification again on request', async () => {
    vi.mocked(api.runClassification).mockResolvedValue(report());
    render(<ReviewPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Run again' }));
    await waitFor(() => expect(api.runClassification).toHaveBeenCalledTimes(1));
  });
});

describe('review page in Simple', () => {
  it('says how many titles need you instead of the percentage line', async () => {
    const { container } = renderSimple(<ReviewPage />);
    expect(await screen.findByText('2 titles need you')).toBeTruthy();
    expect(container.textContent).not.toContain('target 95%');
  });

  it('one title is singular, none says nothing needs you', async () => {
    vi.mocked(api.getLibrary).mockResolvedValue({ items: [simpsons], total: 1, sources });
    renderSimple(<ReviewPage />);
    expect(await screen.findByText('1 title needs you')).toBeTruthy();
    cleanup();
    vi.mocked(api.getLibrary).mockResolvedValue({ items: [], total: 0, sources });
    renderSimple(<ReviewPage />);
    expect(await screen.findByText('Nothing needs you right now ✓')).toBeTruthy();
  });
});

describe('review page in Simple: no false all-clear', () => {
  it('says nothing about the count while loading or when loading fails', async () => {
    vi.mocked(api.getLibrary).mockRejectedValue(new Error('down'));
    renderSimple(<ReviewPage />);
    expect(await screen.findByText('Could not load the review list.')).toBeTruthy();
    expect(screen.queryByText('Nothing needs you right now ✓')).toBeNull();
  });
});
