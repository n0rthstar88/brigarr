// Release picker: search the app's indexers for a title, show each release plainly, grab one after asking.
import type { HeldJob, Release } from '@brigarr/contracts';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReleasePicker } from '../../src/web/components/ReleasePicker';
import { HeldPage } from '../../src/web/pages/Held';
import { simpleReleaseLine } from '../../src/web/simple/releases';
import { ViewModeProvider } from '../../src/web/view-mode';
import { mockFetch, renderSimple } from './fixtures';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const GB = 1024 ** 3;
function rel(over: Partial<Release> = {}): Release {
  return {
    guid: 'g1', indexerId: 7, indexer: 'BrigTest', title: 'Lo.2019.1080p.WEB-DL.DDP5.1-BRIGTEST', ageDays: 3,
    sizeBytes: 2.1 * GB, quality: '1080p WEB-DL', languages: ['English'], score: 100, formats: ['Brigarr English'],
    releaseGroup: 'BRIGTEST', allowed: true, rejections: [], ...over,
  };
}
const MOVIE = { app: 'radarr' as const, titleId: 5, title: 'Lo' };
const releasesUrl = 'GET /api/releases?app=radarr&titleId=5';
const posts = (f: ReturnType<typeof mockFetch>, url: string) => f.mock.calls.filter(([u, i]) => u === url && i?.method === 'POST');

describe('simpleReleaseLine', () => {
  it('Simple line reads "3 days old · English · 1080p WEB-DL · 2.1 GB"', () => {
    expect(simpleReleaseLine(rel())).toBe('3 days old · English · 1080p WEB-DL · 2.1 GB');
  });
  it('says today, 1 day old, joins languages and uses MB under 1 GB', () => {
    expect(simpleReleaseLine(rel({ ageDays: 0, languages: ['Japanese', 'English'], sizeBytes: 700 * 1024 ** 2 }))).toBe('today · Japanese + English · 1080p WEB-DL · 700 MB');
    expect(simpleReleaseLine(rel({ ageDays: 1, languages: [] }))).toBe('1 day old · language not listed · 1080p WEB-DL · 2.1 GB');
  });
});

describe('release picker', () => {
  it('shows the searching message, then rows sorted as the server sent them', async () => {
    let answer!: (v: [number, unknown]) => void;
    const pending = new Promise<[number, unknown]>((r) => { answer = r; });
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/releases?app=radarr&titleId=5') {
        const [status, body] = await pending;
        return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
      }
      throw new Error(`unmocked ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderSimple(<ReleasePicker target={MOVIE} onClose={() => {}} />);
    expect(await screen.findByText('Searching your indexers… this can take a minute')).toBeTruthy();
    await act(async () => { answer([200, { releases: [rel({ guid: 'b', title: 'B.release' }), rel({ guid: 'a', title: 'A.release', ageDays: 9 })] }]); });
    const rows = await screen.findAllByTestId('release-row');
    expect(rows.map((r) => r.getAttribute('data-guid'))).toEqual(['b', 'a']);
  });

  it('rejected rows show reasons and no Grab', async () => {
    mockFetch({ [releasesUrl]: () => [200, { releases: [rel({ guid: 'x', allowed: false, rejections: ['Not an upgrade', 'Language is not wanted'] })] }] });
    renderSimple(<ReleasePicker target={MOVIE} onClose={() => {}} />);
    const row = (await screen.findAllByTestId('release-row'))[0]!;
    expect(within(row).getByText("Won't be picked: Not an upgrade; Language is not wanted")).toBeTruthy();
    expect(within(row).queryByRole('button', { name: 'Grab' })).toBeNull();
  });

  it('Grab asks first and posts target + guid + indexerId', async () => {
    const fetchMock = mockFetch({
      [releasesUrl]: () => [200, { releases: [rel()] }],
      'POST /api/releases/grab': () => [200, { ok: true }],
    });
    renderSimple(<ReleasePicker target={MOVIE} onClose={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Grab' }));
    expect(screen.getByText('Download Lo.2019.1080p.WEB-DL.DDP5.1-BRIGTEST? It will be checked like every download.')).toBeTruthy();
    expect(posts(fetchMock, '/api/releases/grab')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, download it' }));
    await waitFor(() => expect(posts(fetchMock, '/api/releases/grab')).toHaveLength(1));
    const call = posts(fetchMock, '/api/releases/grab')[0]!;
    expect(JSON.parse((call[1] as RequestInit).body as string)).toEqual({ target: { app: 'radarr', titleId: 5 }, guid: 'g1', indexerId: 7 });
    expect((call[1] as RequestInit).headers).toMatchObject({ 'X-Brigarr': '1' });
    expect(await screen.findByText('Sent to SABnzbd. It will show up here when it finishes.')).toBeTruthy();
  });

  it('Advanced shows the release name and score', async () => {
    mockFetch({ [releasesUrl]: () => [200, { releases: [rel({ score: 90, formats: ['Brigarr Dual'] })] }] });
    render(<ViewModeProvider initial="advanced"><ReleasePicker target={MOVIE} onClose={() => {}} /></ViewModeProvider>);
    const row = (await screen.findAllByTestId('release-row'))[0]!;
    expect(within(row).getByText('Lo.2019.1080p.WEB-DL.DDP5.1-BRIGTEST')).toBeTruthy();
    expect(within(row).getByText('90')).toBeTruthy();
    expect(within(row).getByText('Brigarr Dual')).toBeTruthy();
  });

  it('a search that fails says so and offers Try again', async () => {
    let fail = true;
    mockFetch({ [releasesUrl]: () => (fail ? [500, { error: 'x' }] : [200, { releases: [rel()] }]) });
    renderSimple(<ReleasePicker target={MOVIE} onClose={() => {}} />);
    expect(await screen.findByText('The search did not work. Your indexers may be slow or down.')).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findAllByTestId('release-row')).toHaveLength(1);
  });

  it('a show asks which season (or episode) before searching', async () => {
    const fetchMock = mockFetch({
      'GET /api/import/episodes?titleId=9': () => [200, { episodes: [
        { id: 101, season: 1, episode: 1, absolute: null, title: 'One' },
        { id: 201, season: 2, episode: 1, absolute: null, title: 'Two' },
      ] }],
      'GET /api/releases?app=sonarr&titleId=9&season=2': () => [200, { releases: [rel({ guid: 's2' })] }],
      'GET /api/releases?app=sonarr&titleId=9&episodeId=201': () => [200, { releases: [rel({ guid: 'e201' })] }],
    });
    renderSimple(<ReleasePicker target={{ app: 'sonarr', titleId: 9, title: 'Show', season: 2 }} onClose={() => {}} />);
    expect((await screen.findAllByTestId('release-row'))[0]!.getAttribute('data-guid')).toBe('s2');
    fireEvent.change(screen.getByLabelText('Episode'), { target: { value: '201' } });
    await waitFor(() => expect((screen.getAllByTestId('release-row'))[0]!.getAttribute('data-guid')).toBe('e201'));
    expect(fetchMock.mock.calls.some(([u]) => u === '/api/releases?app=sonarr&titleId=9&episodeId=201')).toBe(true);
  });
});

function heldJob(over: Partial<HeldJob> = {}): HeldJob {
  return {
    id: 3, nzoId: 'n', name: 'Lo.2019.JAPANESE.1080p', category: 'movies', app: 'radarr', downloadId: 'n', queueId: 44, title: 'Lo',
    reason: 'subbed', status: 'waiting', path: '/data3/SABNZBD/held/n/Lo', heldAt: '2026-11-25T00:00:00Z', approvedAt: null, wouldAutoDelete: false,
    files: [{ path: '/data3/SABNZBD/held/n/Lo/lo.mkv', name: 'lo.mkv', verdict: 'subbed', language: 'subbed', reasons: [], audio: ['jpn'], subtitles: ['eng'], resolution: '1920x1080', runtimeMin: 90, expectedMin: 90, notes: [], decision: 'none' }],
    ...over,
  };
}

describe('Held copies: pick another release', () => {
  it('reject with pick another posts pickMyself and opens the picker', async () => {
    let decided = false;
    const fetchMock = mockFetch({
      'GET /api/held': () => [200, { jobs: decided ? [] : [heldJob()] }],
      'GET /api/settings/auto-delete': () => [200, { on: false }],
      'POST /api/held/3/decide': () => { decided = true; return [200, heldJob({ status: 'deleted' })]; },
      'GET /api/import/search?term=Lo': () => [200, { hits: [{ app: 'radarr', id: 5, tmdbId: 1, tvdbId: null, title: 'Lo', year: 2019, kind: 'movie', inLibrary: true, section: 'movies' }] }],
      [releasesUrl]: () => [200, { releases: [rel()] }],
    });
    renderSimple(<HeldPage />);
    const reject = await screen.findByRole('button', { name: /^Reject/ });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(reject);
    fireEvent.click(screen.getByRole('button', { name: 'Block this release and let me pick another' }));
    await waitFor(() => expect(posts(fetchMock, '/api/held/3/decide')).toHaveLength(1));
    const body = JSON.parse((posts(fetchMock, '/api/held/3/decide')[0]![1] as RequestInit).body as string);
    expect(body).toMatchObject({ reject: ['/data3/SABNZBD/held/n/Lo/lo.mkv'], pickMyself: true });
    fireEvent.click(await screen.findByRole('button', { name: /^Lo/ }));
    expect(await screen.findAllByTestId('release-row')).toHaveLength(1);
  });

  it('a rejected release offers Grab anyway, asks with the reasons, and posts anyway', async () => {
    const fetchMock = mockFetch({
      [releasesUrl]: () => [200, { releases: [rel({ allowed: false, rejections: ['WEBDL-480p is not wanted in profile'] })] }],
      'POST /api/releases/grab': () => [200, { ok: true }],
    });
    renderSimple(<ReleasePicker target={MOVIE} onClose={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Grab anyway' }));
    const confirm = screen.getByTestId('grab-confirm');
    expect(within(confirm).getByText(/WEBDL-480p is not wanted in profile/)).toBeTruthy();
    fireEvent.click(within(confirm).getByRole('button', { name: 'Yes, download it anyway' }));
    await waitFor(() => expect(posts(fetchMock, '/api/releases/grab')).toHaveLength(1));
    expect(JSON.parse((posts(fetchMock, '/api/releases/grab')[0]![1] as RequestInit).body as string)).toEqual({ target: { app: 'radarr', titleId: 5 }, guid: 'g1', indexerId: 7, anyway: true });
  });

  it('a blocklisted release has no Grab anyway', async () => {
    mockFetch({ [releasesUrl]: () => [200, { releases: [rel({ allowed: false, rejections: ['Release is blocklisted'] })] }] });
    renderSimple(<ReleasePicker target={MOVIE} onClose={() => {}} />);
    await screen.findAllByTestId('release-row');
    expect(screen.queryByRole('button', { name: /Grab/ })).toBeNull();
  });
});
