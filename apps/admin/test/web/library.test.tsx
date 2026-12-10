import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { LibraryPage, LibraryRow } from '@brigarr/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/web/api', () => ({
  getLibrary: vi.fn(), getLayout: vi.fn(), refreshLibrary: vi.fn(), getJellyfinUsers: vi.fn(), signOut: vi.fn(), getReport: vi.fn(), pinTitle: vi.fn(), unpinTitle: vi.fn(),
  previewMove: vi.fn(), startMove: vi.fn(), ConflictError: class ConflictError extends Error {},
}));
import * as api from '../../src/web/api';
import { LibraryPageView } from '../../src/web/pages/Library';
import { classification, report, row, movePlan, moveRow, batch, FP, renderSimple } from './fixtures';
import { ViewModeProvider } from '../../src/web/view-mode';

const base: LibraryRow = {
  key: 'radarr:2', source: 'radarr', sourceId: 2, kind: 'movie', title: "Kiki's Delivery Service", sortTitle: 'kikis delivery service',
  year: 1989, tmdbId: 16859, tvdbId: null, path: '/data3/x', rootFolder: '/data3/Media-Server/Kids/Movies', drive: 'data3',
  section: 'kids-movies', certification: 'G', genres: [], originalLanguage: 'Japanese', sizeOnDisk: 1, hasFiles: true,
  posterUrl: '/api/poster/radarr:2', keywords: [], seriesType: null, network: null, runtime: null, episodeCount: null,
  audioLanguages: null, classification: null,
};
const sparse: LibraryRow = { ...base, key: 'radarr:4', sourceId: 4, title: 'Future Movie', sortTitle: 'future movie', year: null, certification: null, posterUrl: null };
const okSources: LibraryPage['sources'] = [
  { app: 'sonarr', ok: true, message: null, refreshedAt: '2026-11-22T12:00:00Z', skipped: 0 },
  { app: 'radarr', ok: true, message: null, refreshedAt: '2026-11-22T12:00:00Z', skipped: 0 },
];

function respond(page: Partial<LibraryPage>) {
  vi.mocked(api.getLibrary).mockResolvedValue({ items: [base], total: 1, sources: okSources, ...page });
}

beforeEach(() => {
  respond({});
  vi.mocked(api.getLayout).mockResolvedValue({ drives: ['data', 'data2', 'data3'], defaultDrive: 'data3' });
  vi.mocked(api.getReport).mockResolvedValue(report());
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const lastQuery = () => vi.mocked(api.getLibrary).mock.calls.at(-1)?.[0];

describe('library page', () => {
  it('shows the Brigarr name and logo in the sidebar', async () => {
    render(<LibraryPageView />);
    expect(await screen.findByRole('img', { name: 'Brigarr logo' })).toBeTruthy();
    expect(screen.getByText('Brigarr')).toBeTruthy();
    expect(screen.getByText('Admin')).toBeTruthy(); // tells the admin tab apart from the guest site
  });

  it('shows posters for returned titles', async () => {
    render(<LibraryPageView />);
    expect(await screen.findByText("Kiki's Delivery Service")).toBeTruthy();
    expect(screen.getByText('Not sorted yet · G')).toBeTruthy();
    expect(screen.getByText('1989 · data3')).toBeTruthy();
    expect(screen.getByText('Showing 1 of 1')).toBeTruthy();
  });

  it('searches once after typing stops', async () => {
    render(<LibraryPageView />);
    await screen.findByText("Kiki's Delivery Service");
    vi.mocked(api.getLibrary).mockClear();
    fireEvent.change(screen.getByPlaceholderText('Search movies and shows…'), { target: { value: 'kikis' } });
    await waitFor(() => expect(api.getLibrary).toHaveBeenCalledTimes(1), { timeout: 1000 });
    expect(lastQuery()).toMatchObject({ search: 'kikis' });
  });

  it('filters by drive pill and sidebar section', async () => {
    render(<LibraryPageView />);
    await screen.findByText("Kiki's Delivery Service");
    fireEvent.click(screen.getByRole('button', { name: 'data3' }));
    await waitFor(() => expect(lastQuery()).toMatchObject({ drive: 'data3' }));
    fireEvent.click(screen.getByRole('button', { name: /^Anime Shows/ }));
    await waitFor(() => expect(lastQuery()).toMatchObject({ target: 'anime-shows', drive: 'data3' }));
  });

  it('warns when Sonarr is down but still shows Radarr titles', async () => {
    respond({ sources: [{ app: 'sonarr', ok: false, message: 'sonarr: unreachable', refreshedAt: '2026-11-22T11:00:00Z', skipped: 0 }, okSources[1]!] });
    render(<LibraryPageView />);
    expect(await screen.findByText(/Sonarr unreachable — showing titles from the last refresh/)).toBeTruthy();
    expect(screen.getByText("Kiki's Delivery Service")).toBeTruthy();
  });

  it('says there are no titles yet when Sonarr never worked', async () => {
    respond({ sources: [{ app: 'sonarr', ok: false, message: 'sonarr: HTTP 401', refreshedAt: null, skipped: 0 }, okSources[1]!] });
    render(<LibraryPageView />);
    expect(await screen.findByText(/Sonarr unreachable — no titles yet/)).toBeTruthy();
  });

  it('renders a title with no poster, year or rating without printing null', async () => {
    respond({ items: [sparse] });
    const { container } = render(<LibraryPageView />);
    expect(await screen.findByText('Future Movie')).toBeTruthy();
    expect(screen.getByText('Not sorted yet · unrated')).toBeTruthy();
    expect(container.textContent).not.toMatch(/null|undefined/);
  });

  it('signs out from the sidebar', async () => {
    render(<LibraryPageView />);
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    expect(api.signOut).toHaveBeenCalledTimes(1);
  });

  it('says how many titles were skipped for bad data', async () => {
    respond({ sources: [okSources[0]!, { ...okSources[1]!, skipped: 1 }] });
    render(<LibraryPageView />);
    expect(await screen.findByText('1 title skipped (bad data in Radarr)')).toBeTruthy();
  });

  it('filters by tag', async () => {
    render(<LibraryPageView />);
    await screen.findByText("Kiki's Delivery Service");
    fireEvent.change(screen.getByLabelText('Tag'), { target: { value: 'unrated' } });
    await waitFor(() => expect(lastQuery()).toMatchObject({ tag: 'unrated' }));
  });

  it('labels sorted and needs-review titles, and the folder it would leave', async () => {
    respond({ items: [
      row({}),
      { ...base, classification: classification({ key: 'radarr:2', stableId: 'tmdb:movie:16859', current: 'anime', suggested: 'kids-movies', section: 'kids-movies', rating: 'g', review: [], tags: ['movie', 'kids', 'g'] }) },
    ] });
    render(<LibraryPageView />);
    expect(await screen.findByText('Needs review · Unrated')).toBeTruthy();
    expect(screen.getByText('Kids Movies · G')).toBeTruthy();
    expect(screen.getByText('1989 · data3 · now in Anime (shared folder)')).toBeTruthy();
  });

  it('changes a title\'s section from its card', async () => {
    vi.mocked(api.pinTitle).mockResolvedValue(classification({ key: 'radarr:2', section: 'kids-movies', pinned: 'kids-movies', tags: ['movie', 'kids', 'g', 'pinned'] }));
    respond({ items: [{ ...base, classification: classification({ key: 'radarr:2', suggested: 'movies', section: 'movies', review: [], rating: 'g' }) }] });
    render(<LibraryPageView />);
    fireEvent.click(await screen.findByRole('button', { name: 'Change section' }));
    fireEvent.click(screen.getByRole('button', { name: /^Kids Movies/ , pressed: false }));
    await waitFor(() => expect(api.pinTitle).toHaveBeenCalledWith('radarr:2', 'kids-movies'));
    expect(await screen.findByRole('button', { name: 'Unpin' })).toBeTruthy();
  });

  it('shows section counts and the review count in the sidebar', async () => {
    render(<LibraryPageView />);
    const review = await screen.findByRole('button', { name: /^Review/ });
    await waitFor(() => expect(review.textContent).toContain('63'));
    expect(screen.getByRole('button', { name: /^Kids Movies/ }).textContent).toContain('250');
  });

  describe('select mode and moving', () => {
    const two = { ...base, key: 'radarr:3', sourceId: 3, title: 'Akira', sortTitle: 'akira' };
    afterEach(() => localStorage.clear());

    async function openDialog() {
      respond({ items: [base, two], total: 2 });
      render(<LibraryPageView onNavigate={navigate} />);
      await screen.findByText("Kiki's Delivery Service");
      fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    }
    const navigate = vi.fn();

    it('shows checkboxes in select mode, counts the ticked ones and limits Move…', async () => {
      await openDialog();
      expect(screen.getByText('0 selected')).toBeTruthy();
      expect((screen.getByRole('button', { name: 'Move…' }) as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(screen.getByRole('checkbox', { name: "Select Kiki's Delivery Service" }));
      fireEvent.click(screen.getByRole('checkbox', { name: 'Select Akira' }));
      expect(screen.getByText('2 selected')).toBeTruthy();
      expect((screen.getByRole('button', { name: 'Move…' }) as HTMLButtonElement).disabled).toBe(false);
    });

    it('selects every card on the page', async () => {
      await openDialog();
      fireEvent.click(screen.getByRole('button', { name: 'Select all on this page' }));
      expect(screen.getByText('2 selected')).toBeTruthy();
    });

    it('previews with the chosen section, shows blocked reasons, and starts with fingerprint and note', async () => {
      const reason = 'Brigarr can\'t match this title in Jellyfin (no TMDB/TVDB id), so it won\'t move it.';
      vi.mocked(api.previewMove).mockResolvedValue(movePlan({ rows: [moveRow({ key: 'radarr:2', title: "Kiki's Delivery Service" }), moveRow({ key: 'radarr:3', title: 'Akira', blocked: reason })] }));
      vi.mocked(api.startMove).mockResolvedValue(batch({ status: 'running' }));
      localStorage.setItem('brigarr.snapshotNote', 'snap-old');
      await openDialog();
      fireEvent.click(screen.getByRole('checkbox', { name: "Select Kiki's Delivery Service" }));
      fireEvent.click(screen.getByRole('checkbox', { name: 'Select Akira' }));
      fireEvent.click(screen.getByRole('button', { name: 'Move…' }));
      const dialog = await screen.findByRole('dialog');
      fireEvent.click(within(dialog).getByRole('button', { name: /^Anime Movies/ }));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Preview' }));
      await waitFor(() => expect(api.previewMove).toHaveBeenCalledWith({ keys: ['radarr:2', 'radarr:3'], section: 'anime-movies', allowCrossDrive: false }));
      expect(await within(dialog).findByText("1 will move, 1 can't (see why below). 1.0 GB.")).toBeTruthy();
      expect(within(dialog).getByText(reason)).toBeTruthy();
      const note = within(dialog).getByLabelText('Backup note: which snapshot covers this?') as HTMLInputElement;
      expect(note.value).toBe('snap-old');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Move 1 title' }));
      await waitFor(() => expect(api.startMove).toHaveBeenCalledWith({
        keys: ['radarr:2', 'radarr:3'], section: 'anime-movies', allowCrossDrive: false, fingerprint: FP, snapshotNote: 'snap-old',
      }));
      await waitFor(() => expect(navigate).toHaveBeenCalledWith('moves'));
    });

    it('sends drive and allowCrossDrive when asked', async () => {
      vi.mocked(api.previewMove).mockResolvedValue(movePlan());
      await openDialog();
      fireEvent.click(screen.getByRole('checkbox', { name: "Select Kiki's Delivery Service" }));
      fireEvent.click(screen.getByRole('button', { name: 'Move…' }));
      const dialog = await screen.findByRole('dialog');
      fireEvent.change(within(dialog).getByLabelText('Drive'), { target: { value: 'data2' } });
      fireEvent.click(within(dialog).getByLabelText('Allow copies to another drive'));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Preview' }));
      await waitFor(() => expect(api.previewMove).toHaveBeenCalledWith({ keys: ['radarr:2'], drive: 'data2', allowCrossDrive: true }));
    });

    it('shows the conflict message and offers Preview again when things changed', async () => {
      vi.mocked(api.previewMove).mockResolvedValue(movePlan());
      vi.mocked(api.startMove).mockRejectedValue(new api.ConflictError('Things changed since the preview. Preview again.'));
      await openDialog();
      fireEvent.click(screen.getByRole('checkbox', { name: "Select Kiki's Delivery Service" }));
      fireEvent.click(screen.getByRole('button', { name: 'Move…' }));
      const dialog = await screen.findByRole('dialog');
      fireEvent.click(within(dialog).getByRole('button', { name: /^Anime Movies/ }));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Preview' }));
      await within(dialog).findByRole('button', { name: 'Move 1 title' });
      fireEvent.change(within(dialog).getByLabelText('Backup note: which snapshot covers this?'), { target: { value: 'n' } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Move 1 title' }));
      expect(await within(dialog).findByText('Things changed since the preview. Preview again.')).toBeTruthy();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Preview again' }));
      await waitFor(() => expect(api.previewMove).toHaveBeenCalledTimes(2));
    });
  });
});

describe('library page in Simple', () => {
  it('drive pills and the tag list wait behind Filters; cards show the year without the drive', async () => {
    respond({ items: [{ ...base, classification: classification({ key: 'radarr:2', current: 'anime', suggested: 'kids-movies', section: 'kids-movies', rating: 'g', review: [] }) }] });
    renderSimple(<LibraryPageView />);
    expect(await screen.findByText('1989 · now in Anime (shared folder)')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'data3' })).toBeNull();
    expect(screen.queryByLabelText('Tag')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    fireEvent.click(screen.getByRole('button', { name: 'data3' }));
    await waitFor(() => expect(lastQuery()).toMatchObject({ drive: 'data3' }));
    expect(screen.getByLabelText('Tag')).toBeTruthy();
  });

  it('a pinned card says what you chose and offers Undo', async () => {
    respond({ items: [{ ...base, classification: classification({ key: 'radarr:2', section: 'kids-movies', pinned: 'kids-movies', review: [], rating: 'g' }) }] });
    vi.mocked(api.unpinTitle).mockResolvedValue(classification({ key: 'radarr:2', section: 'movies', review: [], rating: 'g' }));
    renderSimple(<LibraryPageView />);
    expect(await screen.findByText('You chose Kids Movies')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(api.unpinTitle).toHaveBeenCalledWith('radarr:2'));
  });

  it('the move dialog speaks plainly, hides paths, keeps drive options under More options and posts the same body', async () => {
    vi.mocked(api.previewMove).mockResolvedValue(movePlan({ rows: [moveRow({ key: 'radarr:2', title: "Kiki's Delivery Service", fromPath: '/data3/Media-Server/Movies/Movies/Kiki' })] }));
    vi.mocked(api.startMove).mockResolvedValue(batch({ status: 'running' }));
    localStorage.setItem('brigarr.snapshotNote', 'snap-old');
    renderSimple(<LibraryPageView onNavigate={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Select' }));
    fireEvent.click(screen.getByRole('checkbox', { name: "Select Kiki's Delivery Service" }));
    fireEvent.click(screen.getByRole('button', { name: 'Move…' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByRole('combobox')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'More options' }));
    expect(within(dialog).getByRole('combobox')).toBeTruthy();
    expect(within(dialog).getByLabelText('Allow copies to another drive')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: /^Anime Movies/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Preview' }));
    expect(await within(dialog).findByText("Kiki's Delivery Service moves to Anime Movies on the same drive. Its watch history is saved first and put back after.")).toBeTruthy();
    expect(within(dialog).getByText('Movies → Anime Movies')).toBeTruthy();
    expect(dialog.textContent).not.toMatch(/\/data\d?\//);
    const note = within(dialog).getByLabelText('Where is your backup of these files? (a snapshot name, or "none")') as HTMLInputElement;
    expect(note.value).toBe('snap-old');
    fireEvent.change(note, { target: { value: ' ' } });
    expect((within(dialog).getByRole('button', { name: 'Move 1 title' }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(dialog).getByText('Fill in the backup box above (or type "none") to turn this on.')).toBeTruthy();
    fireEvent.change(note, { target: { value: 'none' } });
    expect(within(dialog).queryByText('Fill in the backup box above (or type "none") to turn this on.')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move 1 title' }));
    await waitFor(() => expect(api.startMove).toHaveBeenCalledWith({
      keys: ['radarr:2'], section: 'anime-movies', allowCrossDrive: false, fingerprint: FP, snapshotNote: 'none',
    }));
  });
});

describe('library page: filters set before switching to Simple', () => {
  it('stay visible and the Filters pill counts them', async () => {
    render(<ViewModeProvider initial="advanced"><LibraryPageView /></ViewModeProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'data3' }));
    await waitFor(() => expect(lastQuery()).toMatchObject({ drive: 'data3' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Simple' }));
    expect(screen.getByRole('button', { name: 'Filters (1)' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'data3' })).toBeTruthy();
  });

  it('a show card opens its show page; a movie card opens its movie page', async () => {
    const show = row({ key: 'sonarr:243', sourceId: 243, title: 'As Told By Ginger' });
    respond({ items: [show, base], total: 2 });
    const nav = vi.fn();
    render(<LibraryPageView onNavigate={nav} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open As Told By Ginger' }));
    expect(nav).toHaveBeenCalledWith('show', { showId: 243 });
    fireEvent.click(screen.getByRole('button', { name: "Open Kiki's Delivery Service" }));
    expect(nav).toHaveBeenCalledWith('movie', { movieId: 2 });
  });

  it('in Select mode a show card does not open', async () => {
    const show = row({ key: 'sonarr:243', sourceId: 243, title: 'As Told By Ginger' });
    respond({ items: [show], total: 1 });
    const nav = vi.fn();
    render(<LibraryPageView onNavigate={nav} />);
    await screen.findByText('As Told By Ginger');
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    expect(screen.queryByRole('button', { name: 'Open As Told By Ginger' })).toBeNull();
  });
});
