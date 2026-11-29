import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { JellyfinUserAudit } from '@brigarr/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/web/api', () => ({ getLibrary: vi.fn(), refreshLibrary: vi.fn(), getJellyfinUsers: vi.fn(), countWatchHistory: vi.fn(), getPeople: vi.fn(async () => ({ people: [] })), savePerson: vi.fn() }));
import * as api from '../../src/web/api';
import { AccountsPage } from '../../src/web/pages/Accounts';
import { renderSimple } from './fixtures';

const user = (name: string, over: Partial<JellyfinUserAudit> = {}): JellyfinUserAudit => ({
  id: name, name, isAdmin: false, isDisabled: false, isHidden: true, allLibraries: true, libraries: [],
  maxParentalRating: null, lastActivity: null, ...over,
});

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('accounts page', () => {
  it('lists every Jellyfin account read-only', async () => {
    vi.mocked(api.getJellyfinUsers).mockResolvedValue({
      users: [user('James', { isAdmin: true }), user('Robin', { isAdmin: true }), user('Guest1', { allLibraries: false, libraries: ['Movies'] })],
    });
    const { container } = render(<AccountsPage />);
    expect(await screen.findByText('Guest1')).toBeTruthy();
    expect(container.querySelectorAll('tbody tr')).toHaveLength(3);
    expect(screen.getByText('Movies')).toBeTruthy();
    expect(screen.getByText(/Kid \/ Member \/ Admin marks come with the guest side \(phase 6\)\./)).toBeTruthy();
    expect(container.querySelectorAll('tbody button')).toHaveLength(0);
  });

  it('explains a refused key instead of showing a table', async () => {
    vi.mocked(api.getJellyfinUsers).mockResolvedValue({ users: [], error: 'jellyfin: HTTP 401' });
    const { container } = render(<AccountsPage />);
    expect(await screen.findByText(/Jellyfin refused the key — make an admin API key in Dashboard → API Keys/)).toBeTruthy();
    expect(container.querySelectorAll('tbody tr')).toHaveLength(0);
  });
});

describe('watch-history check', () => {
  it('shows the totals after the check', async () => {
    vi.mocked(api.getJellyfinUsers).mockResolvedValue({ users: [] });
    vi.mocked(api.countWatchHistory).mockResolvedValue({
      users: 2, entries: 6, played: 4, resume: 1, favorites: 1, matched: 3,
      unmatched: { 'not-in-library': 1, 'no-episode-number': 1, 'no-provider-id': 1 },
    });
    render(<AccountsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check watch history (read-only)' }));
    expect(await screen.findByText(/^6 entries across 2 users: 3 matched, 3 not matched/)).toBeTruthy();
    expect(api.countWatchHistory).toHaveBeenCalledTimes(1);
  });
});

describe('accounts page in Simple', () => {
  it('shows name, Admin, what each account sees and last active; no policy columns', async () => {
    vi.mocked(api.getJellyfinUsers).mockResolvedValue({
      users: [user('James', { isAdmin: true }), user('Mia and Leo', { allLibraries: false, libraries: ['Kids Movies', 'Kids Shows'] })],
    });
    const { container } = renderSimple(<AccountsPage />);
    expect(await screen.findByText('Only sees: Kids Movies, Kids Shows')).toBeTruthy();
    expect(screen.getByText('Sees everything')).toBeTruthy();
    expect(screen.getAllByText('Admin')).toHaveLength(1);
    const heads = [...container.querySelectorAll('th')].map((t) => t.textContent);
    expect(heads).toEqual(['Name', 'Role', 'Access', 'Last active']);
    expect(container.textContent).not.toContain('Parental rating');
    expect(container.textContent).not.toMatch(/\bKid\b(?! Movies| Shows)/);
  });
});
