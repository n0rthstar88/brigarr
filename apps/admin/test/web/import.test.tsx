import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { FileCheck, SearchHit, StuckItem } from '@brigarr/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AddDownloadDialog } from '../../src/web/components/AddDownloadDialog';
import { ImportPage, importAllSummary } from '../../src/web/pages/Import';
import { AppSidebar } from '../../src/web/components/AppSidebar';
import { ViewModeProvider } from '../../src/web/view-mode';
import { render } from '@testing-library/react';
import { ImportCountProvider } from '../../src/web/running';
import { mockFetch, renderSimple } from './fixtures';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

type Routes = Record<string, (init?: RequestInit) => [number, unknown]>;
const file = (name: string, over: Partial<FileCheck> = {}): FileCheck => ({
  path: `/dl/${name}`, name, verdict: 'pass', reasons: [], language: 'english', audio: ['eng'], subtitles: [],
  resolution: '1920x1080', runtimeMin: 58, expectedMin: 58, notes: [], ...over,
});
const item = (over: Partial<StuckItem> = {}): StuckItem => ({
  key: 'queue:sonarr:7', app: 'sonarr', name: 'Rings.of.Power.S03E08.1080p', guess: { title: 'The Rings of Power', season: 3, episodes: [8] },
  why: 'Sonarr is waiting: the episode has no title yet', appMessages: ['Episode has a TBA title and recently aired'], waitingOnItsOwn: false,
  files: [file('S03E08.mkv')], guesses: [], ...over,
});
const show = (over: Partial<SearchHit> = {}): SearchHit => ({
  app: 'sonarr', id: 11, tmdbId: 1, tvdbId: 2, title: 'The Rings of Power', year: 2022, kind: 'show', inLibrary: true, section: 'shows', ...over,
});
const movie = (over: Partial<SearchHit> = {}): SearchHit => ({
  app: 'radarr', id: 21, tmdbId: 3, tvdbId: null, title: 'The Return of the King', year: 2003, kind: 'movie', inLibrary: true, section: 'movies', ...over,
});
const EPS = [{ id: 101, season: 3, episode: 7, absolute: null, title: 'Seven' }, { id: 102, season: 3, episode: 8, absolute: null, title: 'Eight' }];

function routes(items: StuckItem[], hits: SearchHit[] = [show()], over: Routes = {}): Routes {
  return {
    'GET /api/import': () => [200, { items }],
    'GET /api/import/search?term=The+Rings+of+Power': () => [200, { hits }],
    'GET /api/import/episodes?titleId=11': () => [200, { episodes: EPS }],
    'GET /api/import/guesses?key=queue%3Asonarr%3A7&titleId=11': () => [200, { guesses: [{ path: '/dl/S03E08.mkv', season: 3, episodes: [8], episodeIds: [102] }] }],
    ...over,
  };
}
const posts = (m: ReturnType<typeof mockFetch>, url: string) => m.mock.calls.filter(([u, i]) => u === url && i?.method === 'POST');
const bodyOf = (c: unknown[]) => JSON.parse((c[1] as RequestInit).body as string);

async function open(over: Routes = {}, items = [item()], hits: SearchHit[] = [show()]) {
  const m = mockFetch(routes(items, hits, over));
  renderSimple(<ImportPage />);
  fireEvent.click((await screen.findAllByTestId('import-item'))[0]!);
  return m;
}
const importBtn = () => screen.getByRole('button', { name: /^Import \d+ files?$/ }) as HTMLButtonElement;

describe('import page', () => {
  it('picking an item shows its work panel', async () => {
    mockFetch(routes([item(), item({ key: 'queue:radarr:8', app: 'radarr', name: 'Dune.Part.Two', guess: null })]));
    renderSimple(<ImportPage />);
    const list = await screen.findAllByTestId('import-item');
    expect(list).toHaveLength(2);
    expect(screen.getByText('Pick a download on the left to fix it.')).toBeTruthy();
    fireEvent.click(list[0]!);
    const panel = await screen.findByLabelText('Work panel');
    expect(within(panel).getByText('Sonarr guessed: The Rings of Power, season 3 episode 8.')).toBeTruthy();
    expect((await within(panel).findByText('In your library · Shows'))).toBeTruthy();
    expect(within(panel).getByText('Show · 2022')).toBeTruthy();
  });

  it('picking a show pre-fills the pickers from the guesses and imports with the episode ids', async () => {
    const m = await open({ 'POST /api/import/files': () => [200, { ok: true }] });
    expect(importBtn().disabled).toBe(true);
    fireEvent.click(await screen.findByRole('button', { name: /The Rings of Power/ }));
    await waitFor(() => expect((screen.getByLabelText('Episode for S03E08.mkv') as HTMLSelectElement).value).toBe('102'));
    expect((screen.getByLabelText('Season for S03E08.mkv') as HTMLSelectElement).value).toBe('3');
    await waitFor(() => expect(importBtn().disabled).toBe(false));
    fireEvent.click(importBtn());
    await waitFor(() => expect(posts(m, '/api/import/files')).toHaveLength(1));
    expect(bodyOf(posts(m, '/api/import/files')[0]!)).toEqual({
      key: 'queue:sonarr:7', target: { app: 'sonarr', id: 11, files: [{ path: '/dl/S03E08.mkv', episodeIds: [102] }] },
    });
  });

  it('a held copy that needs James goes back to Held copies with the title picked (final review I1)', async () => {
    const heldItem = item({ key: 'held:12', app: null, files: [file('S03E08.mkv', { verdict: 'subbed', language: 'subbed', audio: ['jpn'], subtitles: ['eng'] })] });
    const m = await open({
      'POST /api/import/files': () => [200, { ok: true, held: true }],
      'GET /api/import/guesses?key=held%3A12&titleId=11': () => [200, { guesses: [{ path: '/dl/S03E08.mkv', season: 3, episodes: [8], episodeIds: [102] }] }],
    }, [heldItem]);
    fireEvent.click(await screen.findByRole('button', { name: /The Rings of Power/ }));
    const send = await screen.findByRole('button', { name: 'Send to Held copies with this title' });
    await waitFor(() => expect((send as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(send);
    await waitFor(() => expect(posts(m, '/api/import/files')).toHaveLength(1));
    expect(posts(m, '/api/import/send-to-held')).toHaveLength(0);
    expect(await screen.findByText(/It's on Held copies now with the title you picked/)).toBeTruthy();
  });

  it('Import stays disabled, with the reason, until every video file has an episode', async () => {
    await open({ 'GET /api/import/guesses?key=queue%3Asonarr%3A7&titleId=11': () => [200, { guesses: [{ path: '/dl/S03E08.mkv', season: null, episodes: [], episodeIds: [] }] }] });
    expect(screen.getByText('Pick what this is first.')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: /The Rings of Power/ }));
    await screen.findByLabelText('Episode for S03E08.mkv');
    expect(importBtn().disabled).toBe(true);
    expect(screen.getByText('Pick an episode for S03E08.mkv.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Season for S03E08.mkv'), { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText('Episode for S03E08.mkv'), { target: { value: '101' } });
    expect(importBtn().disabled).toBe(false);
  });

  it('Import is disabled with a reason while any file fails the check, and offers Send to Held copies', async () => {
    const bad = item({ files: [file('a.mkv'), file('b.mkv', { verdict: 'bad', reasons: ['length'], runtimeMin: 29, expectedMin: 58 })] });
    const m = await open({ 'POST /api/import/send-to-held': () => [200, { ok: true }] }, [bad]);
    fireEvent.click(await screen.findByRole('button', { name: /The Rings of Power/ }));
    await waitFor(() => expect(screen.getByText(/b\.mkv did not pass the check/)).toBeTruthy());
    expect(importBtn().disabled).toBe(true);
    expect(screen.getByText('Wrong length: 29 min, expected 58')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send to Held copies' }));
    await waitFor(() => expect(posts(m, '/api/import/send-to-held')).toHaveLength(1));
    expect(bodyOf(posts(m, '/api/import/send-to-held')[0]!)).toEqual({ key: 'queue:sonarr:7' });
  });

  it('a 409 from the server shows its message and Send to Held copies', async () => {
    await open({ 'POST /api/import/files': () => [409, { error: 'a.mkv did not pass the check. Send it to Held copies instead.' }] });
    fireEvent.click(await screen.findByRole('button', { name: /The Rings of Power/ }));
    await waitFor(() => expect(importBtn().disabled).toBe(false));
    fireEvent.click(importBtn());
    expect((await screen.findByRole('alert')).textContent).toContain('Send it to Held copies instead.');
    expect(screen.getByRole('button', { name: 'Send to Held copies' })).toBeTruthy();
  });

  it('a TBA item says "Sonarr will import this on its own once the title is out" and still has Import', async () => {
    await open({}, [item({ waitingOnItsOwn: true })]);
    expect(screen.getByText('Sonarr will import this on its own once the title is out')).toBeTruthy();
    expect(importBtn()).toBeTruthy();
  });

  it('a movie picked for a Sonarr item says it goes to Radarr as a movie', async () => {
    const m = await open({
      'GET /api/import/search?term=The+Rings+of+Power': () => [200, { hits: [show(), movie()] }],
      'POST /api/import/files': () => [200, { ok: true }],
    });
    fireEvent.click(await screen.findByRole('button', { name: /The Return of the King/ }));
    expect(await screen.findByText('This will go to Radarr as a movie')).toBeTruthy();
    expect(screen.queryByLabelText('Episode for S03E08.mkv')).toBeNull();
    await waitFor(() => expect(importBtn().disabled).toBe(false));
    fireEvent.click(importBtn());
    await waitFor(() => expect(posts(m, '/api/import/files')).toHaveLength(1));
    expect(bodyOf(posts(m, '/api/import/files')[0]!).target).toEqual({ app: 'radarr', id: 21, files: [{ path: '/dl/S03E08.mkv' }] });
  });

  it('not-in-library hit opens add with section picker when needed', async () => {
    let tries = 0;
    const m = await open({
      'GET /api/import/search?term=The+Rings+of+Power': () => [200, { hits: [show({ id: null, inLibrary: false, section: null })] }],
      'POST /api/import/add': () => (++tries === 1 ? [400, { error: 'Pick a section' }] : [200, { app: 'sonarr', id: 11 }]),
    });
    fireEvent.click(await screen.findByRole('button', { name: /The Rings of Power/ }));
    expect(screen.getByText('Not in your library')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add to Sonarr' }));
    fireEvent.click(within(await screen.findByRole('group', { name: 'Section' })).getByRole('button', { name: 'Anime Shows' }));
    await waitFor(() => expect(posts(m, '/api/import/add')).toHaveLength(2));
    expect(bodyOf(posts(m, '/api/import/add')[0]!)).toEqual({ hit: { app: 'sonarr', tmdbId: 1, tvdbId: 2 }, section: null });
    expect(bodyOf(posts(m, '/api/import/add')[1]!).section).toBe('anime-shows');
    await waitFor(() => expect((screen.getByLabelText('Episode for S03E08.mkv') as HTMLSelectElement).value).toBe('102'));
  });

  it('both delete buttons ask first and say what they remove', async () => {
    const m = await open({ 'POST /api/import/remove': () => [200, { ok: true }] });
    fireEvent.click(screen.getByRole('button', { name: 'Delete and search again' }));
    expect(posts(m, '/api/import/remove')).toHaveLength(0);
    expect(screen.getByTestId('import-confirm').textContent).toMatch(/removes the download from Sonarr's queue and deletes its files, blocks this release.*searches for another/);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Just delete' }));
    expect(posts(m, '/api/import/remove')).toHaveLength(0);
    expect(screen.getByTestId('import-confirm').textContent).toMatch(/removes the download from Sonarr's queue and deletes its files. Nothing is blocked/);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, just delete' }));
    await waitFor(() => expect(posts(m, '/api/import/remove')).toHaveLength(1));
    expect(bodyOf(posts(m, '/api/import/remove')[0]!)).toEqual({ key: 'queue:sonarr:7', search: false });
  });

  it('Delete and search again sends search: true after the second click', async () => {
    const m = await open({ 'POST /api/import/remove': () => [200, { ok: true }] });
    fireEvent.click(screen.getByRole('button', { name: 'Delete and search again' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete and search again' }));
    await waitFor(() => expect(posts(m, '/api/import/remove')).toHaveLength(1));
    expect(bodyOf(posts(m, '/api/import/remove')[0]!).search).toBe(true);
  });

  it('file notes from the check are shown (final review C2)', async () => {
    await open({}, [item({ files: [file('S03E08.mkv', { notes: ['Sonarr/Radarr has no runtime'] })] })]);
    expect(screen.getByText('Sonarr/Radarr has no runtime')).toBeTruthy();
  });

  it('Simple hides no information: app messages are under "What the app said"', async () => {
    await open();
    const heading = screen.getByText('What the app said');
    expect(heading.parentElement?.textContent).toContain('Episode has a TBA title and recently aired');
  });
});

describe('import all', () => {
  it('asks once, then posts and shows what it did', async () => {
    const m = mockFetch(routes([item(), item({ key: 'queue:sonarr:8' })], [show()], {
      'POST /api/import/all': () => [200, { imported: [{ name: 'Rings.of.Power.S03E08.1080p', files: 1, unmatched: [] }], skipped: [{ name: 'Mystery', why: 'No video file in this download.' }] }],
    }));
    renderSimple(<ImportPage />);
    await screen.findAllByTestId('import-item');
    fireEvent.click(screen.getByRole('button', { name: 'Import all' }));
    expect(posts(m, '/api/import/all')).toHaveLength(0);
    expect(screen.getByRole('alert').textContent).toMatch(/Import 2 downloads, skipping every check/);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(posts(m, '/api/import/all')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Import all' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, import all' }));
    await waitFor(() => expect(posts(m, '/api/import/all')).toHaveLength(1));
    expect(await screen.findByText(/Imported 1 download\. Not imported: Mystery \(No video file in this download\.\)/)).toBeTruthy();
  });

  it('is not shown when nothing is stuck', async () => {
    mockFetch(routes([]));
    renderSimple(<ImportPage />);
    await screen.findByText('Nothing is stuck ✓');
    expect(screen.queryByRole('button', { name: 'Import all' })).toBeNull();
  });

  it('the summary names files left out', () => {
    expect(importAllSummary({ imported: [{ name: 'Pack', files: 12, unmatched: ['extras.mkv'] }], skipped: [] }))
      .toBe('Imported 1 download. Left out (no episode in the name): extras.mkv.');
    expect(importAllSummary({ imported: [], skipped: [] })).toBe('Nothing to import.');
  });
});

describe('add a download', () => {
  const nzb = (name = 'a.nzb', size = 10) => new File([new Uint8Array(size)], name);
  const setup = (over: Routes = {}) => {
    const onAdded = vi.fn();
    const m = mockFetch({ ...over });
    renderSimple(<AddDownloadDialog onClose={() => {}} onAdded={onAdded} />);
    return { m, onAdded };
  };

  it('says what happens next', () => {
    setup();
    expect(screen.getByText("Brigarr hands it to SABnzbd. When it finishes it's checked like every download.")).toBeTruthy();
  });

  it('posts multipart for a file', async () => {
    const { m, onAdded } = setup({ 'POST /api/import/downloads': () => [200, { nzoId: 'x' }] });
    fireEvent.change(screen.getByLabelText('NZB file'), { target: { files: [nzb()] } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(onAdded).toHaveBeenCalled());
    const init = m.mock.calls[0]![1] as RequestInit;
    expect(init.body).toBeInstanceOf(FormData);
    expect((init.body as FormData).get('nzb')).toBeInstanceOf(File);
    expect((init.headers as Record<string, string>)['Content-Type']).toBeUndefined();
  });

  it('posts JSON for a link and shows only its host afterwards', async () => {
    const { m, onAdded } = setup({ 'POST /api/import/downloads': () => [200, { nzoId: 'x' }] });
    fireEvent.change(screen.getByLabelText('Or a link to an NZB'), { target: { value: 'https://indexer.example/get/1?apikey=SECRET' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(onAdded).toHaveBeenCalled());
    expect(bodyOf(m.mock.calls[0]!)).toEqual({ url: 'https://indexer.example/get/1?apikey=SECRET', intended: null });
    const msg = onAdded.mock.calls[0]![0] as string;
    expect(msg).toContain('indexer.example');
    expect(msg).not.toContain('SECRET');
  });

  it('refuses non-http links, wrong files and big files before posting', () => {
    const { m } = setup();
    const link = screen.getByLabelText('Or a link to an NZB');
    fireEvent.change(link, { target: { value: 'ftp://x.example/a.nzb' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(screen.getByRole('alert').textContent).toBe('Links must start with http:// or https://.');
    fireEvent.change(link, { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('NZB file'), { target: { files: [nzb('a.txt')] } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(screen.getByRole('alert').textContent).toBe('Only .nzb files can be added.');
    fireEvent.change(screen.getByLabelText('NZB file'), { target: { files: [nzb('big.nzb', 2 * 1024 * 1024 + 1)] } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(screen.getByRole('alert').textContent).toBe('That file is over 2 MB.');
    expect(m).not.toHaveBeenCalled();
  });
});

describe('import count', () => {
  it('shows the count on the enabled Import item and asks again only every 30 seconds', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const m = mockFetch(routes([item(), item({ key: 'queue:sonarr:9' })]));
    renderSimple(<ImportCountProvider><AppSidebar active="library" onSelect={() => {}} /></ImportCountProvider>);
    const btn = await screen.findByRole('button', { name: /^Import\s*2$/ });
    expect((btn as HTMLButtonElement).disabled).toBe(false);
    const asks = () => m.mock.calls.filter(([u]) => u === '/api/import').length;
    expect(asks()).toBe(1);
    await act(async () => { vi.advanceTimersByTime(29_999); });
    expect(asks()).toBe(1);
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(asks()).toBe(2);
  });
});

describe('import page: switching and polling', () => {
  const EPS_B = [{ id: 201, season: 1, episode: 1, absolute: null, title: 'One' }];
  const other = show({ id: 12, title: 'Rings Reboot' });

  it('switching the chosen title resets pickers and old episode ids are never sent', async () => {
    const m = await open({
      'GET /api/import/search?term=The+Rings+of+Power': () => [200, { hits: [show(), other] }],
      'GET /api/import/episodes?titleId=12': () => [200, { episodes: EPS_B }],
      'GET /api/import/guesses?key=queue%3Asonarr%3A7&titleId=12': () => [200, { guesses: [] }],
      'POST /api/import/files': () => [200, { ok: true }],
    }, [item()], [show(), other]);
    fireEvent.click(await screen.findByRole('button', { name: /The Rings of Power/ }));
    await waitFor(() => expect((screen.getByLabelText('Episode for S03E08.mkv') as HTMLSelectElement).value).toBe('102'));
    fireEvent.click(screen.getByRole('button', { name: /Rings Reboot/ }));
    await waitFor(() => expect(screen.getByText('Pick an episode for S03E08.mkv.')).toBeTruthy());
    expect((screen.getByLabelText('Season for S03E08.mkv') as HTMLSelectElement).value).toBe('');
    expect(importBtn().disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Season for S03E08.mkv'), { target: { value: '1' } });
    fireEvent.change(screen.getByLabelText('Episode for S03E08.mkv'), { target: { value: '201' } });
    fireEvent.click(importBtn());
    await waitFor(() => expect(posts(m, '/api/import/files')).toHaveLength(1));
    expect(bodyOf(posts(m, '/api/import/files')[0]!).target).toEqual({ app: 'sonarr', id: 12, files: [{ path: '/dl/S03E08.mkv', episodeIds: [201] }] });
  });

  it('switching items resets the panel', async () => {
    mockFetch(routes([item(), item({ key: 'queue:sonarr:9', name: 'Other.Show.S01E01', guess: null, appMessages: [] })]));
    renderSimple(<ImportPage />);
    const list = await screen.findAllByTestId('import-item');
    fireEvent.click(list[0]!);
    fireEvent.click(await screen.findByRole('button', { name: /The Rings of Power/ }));
    await screen.findByLabelText('Episode for S03E08.mkv');
    fireEvent.click(screen.getAllByTestId('import-item')[1]!);
    expect(screen.queryByLabelText('Episode for S03E08.mkv')).toBeNull();
    expect(screen.queryByText('What the app said')).toBeNull();
    expect(screen.getByText('Pick what this is first.')).toBeTruthy();
    expect((screen.getByLabelText('Search for the title') as HTMLInputElement).value).toBe('');
  });

  it('a poll refresh while the panel is open keeps the picks', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const m = mockFetch(routes([item()]));
    renderSimple(<ImportPage />);
    fireEvent.click((await screen.findAllByTestId('import-item'))[0]!);
    fireEvent.click(await screen.findByRole('button', { name: /The Rings of Power/ }));
    await waitFor(() => expect((screen.getByLabelText('Episode for S03E08.mkv') as HTMLSelectElement).value).toBe('102'));
    const asks = () => m.mock.calls.filter(([u]) => u === '/api/import').length;
    expect(asks()).toBe(1);
    await act(async () => { vi.advanceTimersByTime(9_999); });
    expect(asks()).toBe(1);
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(asks()).toBe(2);
    expect((screen.getByLabelText('Episode for S03E08.mkv') as HTMLSelectElement).value).toBe('102');
    expect(screen.getByRole('button', { name: /The Rings of Power/ }).getAttribute('aria-pressed')).toBe('true');
  });

  it('a late add result after picking another title doesn\'t change the target; picking is off while it runs', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    mockFetch(routes([item()], [show({ id: null, inLibrary: false, section: null }), other], {
      'GET /api/import/episodes?titleId=11': () => [200, { episodes: EPS }],
      'POST /api/import/add': () => [200, { app: 'sonarr', id: 11 }],
    }));
    // hold the add response open
    const orig = (globalThis.fetch as typeof fetch);
    vi.stubGlobal('fetch', vi.fn(async (u: string, init?: RequestInit) => {
      if (u === '/api/import/add') await gate;
      return orig(u, init);
    }));
    renderSimple(<ImportPage />);
    fireEvent.click((await screen.findAllByTestId('import-item'))[0]!);
    fireEvent.click(await screen.findByRole('button', { name: /The Rings of Power/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Add to Sonarr' }));
    await waitFor(() => expect((screen.getByRole('button', { name: /Rings Reboot/ }) as HTMLButtonElement).disabled).toBe(true));
    release();
    await waitFor(() => expect((screen.getByLabelText('Episode for S03E08.mkv') as HTMLSelectElement).value).toBe('102'));
    expect(screen.getByRole('button', { name: /The Rings of Power/ }).getAttribute('aria-pressed')).toBe('true');
  });

  it('a finished import after switching items does not report for the new selection', async () => {
    let finish: () => void = () => {};
    const gate = new Promise<void>((r) => { finish = r; });
    mockFetch(routes([item(), item({ key: 'queue:sonarr:9', name: 'Other.Show', guess: null })], [show()], {
      'POST /api/import/files': () => [200, { ok: true }],
    }));
    const orig = (globalThis.fetch as typeof fetch);
    vi.stubGlobal('fetch', vi.fn(async (u: string, init?: RequestInit) => {
      if (u === '/api/import/files') await gate;
      return orig(u, init);
    }));
    renderSimple(<ImportPage />);
    fireEvent.click((await screen.findAllByTestId('import-item'))[0]!);
    fireEvent.click(await screen.findByRole('button', { name: /The Rings of Power/ }));
    await waitFor(() => expect(importBtn().disabled).toBe(false));
    fireEvent.click(importBtn());
    fireEvent.click(screen.getAllByTestId('import-item')[1]!);
    await act(async () => { finish(); await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.queryByText(/Sent 1 file/)).toBeNull();
    expect(screen.getAllByTestId('import-item')[1]!.getAttribute('aria-pressed')).toBe('true');
  });

  it('two files given the same episode: a warning and Import is disabled with that reason', async () => {
    const two = item({ files: [file('a.mkv'), file('b.mkv')] });
    await open({ 'GET /api/import/guesses?key=queue%3Asonarr%3A7&titleId=11': () => [200, { guesses: [
      { path: '/dl/a.mkv', season: 3, episodes: [8], episodeIds: [102] }, { path: '/dl/b.mkv', season: 3, episodes: [8], episodeIds: [102] },
    ] }] }, [two]);
    fireEvent.click(await screen.findByRole('button', { name: /The Rings of Power/ }));
    const warn = await screen.findByText(/a\.mkv and b\.mkv are both set to season 3 episode 8/);
    expect(warn).toBeTruthy();
    expect(importBtn().disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Episode for b.mkv'), { target: { value: '101' } });
    expect(importBtn().disabled).toBe(false);
  });

  it('Advanced shows key/path detail lines that Simple does not', async () => {
    mockFetch(routes([item()]));
    render(<ViewModeProvider initial="advanced"><ImportPage /></ViewModeProvider>);
    fireEvent.click((await screen.findAllByTestId('import-item'))[0]!);
    expect(await screen.findByText('Key queue:sonarr:7 · app sonarr')).toBeTruthy();
    expect(screen.getByText('/dl/S03E08.mkv')).toBeTruthy();
  });
});

describe('add a download: intended and refusals', () => {
  const hits: Routes = {
    'GET /api/import/search?term=Rings': () => [200, { hits: [show(), show({ id: null, inLibrary: false, title: 'Brand New', tmdbId: 9 })] }],
    'POST /api/import/downloads': () => [200, { nzoId: 'x' }],
  };
  async function pickRings() {
    fireEvent.change(screen.getByLabelText('What is it?'), { target: { value: 'Rings' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    fireEvent.click(await screen.findByRole('button', { name: /The Rings of Power/ }));
  }

  it('What is it? refuses a not-in-library hit with its reason (R54)', async () => {
    mockFetch(hits);
    renderSimple(<AddDownloadDialog onClose={() => {}} onAdded={() => {}} />);
    fireEvent.change(screen.getByLabelText('What is it?'), { target: { value: 'Rings' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    const brand = await screen.findByRole('button', { name: /Brand New/ });
    expect((brand as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Not in your library: add it from the Import screen later.')).toBeTruthy();
  });

  it('intended is sent in the multipart and link bodies when picked', async () => {
    const m = mockFetch(hits);
    const onAdded = vi.fn();
    renderSimple(<AddDownloadDialog onClose={() => {}} onAdded={onAdded} />);
    await pickRings();
    fireEvent.change(screen.getByLabelText('NZB file'), { target: { files: [new File([new Uint8Array(5)], 'a.nzb')] } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(1));
    const form = m.mock.calls.find(([u]) => u === '/api/import/downloads')![1]!.body as FormData;
    expect(JSON.parse(form.get('intended') as string)).toEqual({ app: 'sonarr', id: 11, files: [] });
    cleanup();
    const m2 = mockFetch(hits);
    renderSimple(<AddDownloadDialog onClose={() => {}} onAdded={onAdded} />);
    await pickRings();
    fireEvent.change(screen.getByLabelText('Or a link to an NZB'), { target: { value: 'https://x.example/a.nzb' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(2));
    expect(bodyOf(m2.mock.calls.find(([u]) => u === '/api/import/downloads')!)).toEqual({ url: 'https://x.example/a.nzb', intended: { app: 'sonarr', id: 11, files: [] } });
  });
});
