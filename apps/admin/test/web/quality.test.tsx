import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { change, mockFetch, qualityView, renderSimple } from './fixtures';
import { QualityPage } from '../../src/web/pages/Quality';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('quality page', () => {
  it('explains the rules in words and lists the four formats with scores', async () => {
    mockFetch({ 'GET /api/quality?assignProfile=0': () => [200, qualityView()] });
    render(<QualityPage />);
    expect(await screen.findByText('Allowed: 720p and 1080p from HDTV, WEBRip, WEB-DL and Blu-ray. Never: 4K, remuxes, cam/telesync/screener copies, SD.')).toBeTruthy();
    expect(screen.getByText('Brigarr: English audio')).toBeTruthy();
    expect(screen.getByText('-10,000')).toBeTruthy();
    expect(screen.queryByText(/TRaSH Guides sync is off/)).toBeNull();
  });

  it('Quality page shows the TRaSH note (8c) with its link', async () => {
    mockFetch({ 'GET /api/quality?assignProfile=0': () => [200, qualityView()] });
    render(<QualityPage />);
    expect(await screen.findByText(/Brigarr's quality profile and language formats follow the TRaSH guides/)).toBeTruthy();
    const link = screen.getByRole('link', { name: 'trash-guides.info' }) as HTMLAnchorElement;
    expect(link.href).toBe('https://trash-guides.info/');
    expect(link.rel).toContain('noopener');
  });

  it('says Differs with the differences for Sonarr and Matches for Radarr, with usage', async () => {
    mockFetch({ 'GET /api/quality?assignProfile=0': () => [200, qualityView()] });
    render(<QualityPage />);
    const sonarr = await screen.findByTestId('quality-sonarr');
    expect(sonarr.textContent).toContain('Differs');
    expect(sonarr.textContent).toContain('The Brigarr 1080p profile is missing');
    expect(sonarr.textContent).toContain('139 shows on HD-1080p, 1 show on Any');
    const radarr = screen.getByTestId('quality-radarr');
    expect(radarr.textContent).toContain('Matches');
    expect(radarr.textContent).toContain('52 movies on Brigarr 1080p');
  });

  it('re-fetches with assignProfile when the box is ticked and shows the new change', async () => {
    const fetchMock = mockFetch({
      'GET /api/quality?assignProfile=0': () => [200, qualityView()],
      'GET /api/quality?assignProfile=1': () => [200, qualityView({ changes: [change({ id: 'sonarr:assign-profile', action: 'assign-profile', summary: 'Use Brigarr 1080p for 140 shows in Sonarr' })] })],
    });
    render(<QualityPage />);
    fireEvent.click(await screen.findByLabelText('Also use Brigarr 1080p for every title'));
    expect(await screen.findByText('Use Brigarr 1080p for 140 shows in Sonarr')).toBeTruthy();
    await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => u === '/api/quality?assignProfile=1')).toBe(true));
  });

  it('keeps Apply disabled while the ticked-box preview loads', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const one = change({ id: 'sonarr:create-profile', action: 'create-profile', summary: 'Create the quality profile Brigarr 1080p' });
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/quality?assignProfile=1') await gate;
      return new Response(JSON.stringify(qualityView({ changes: [one] })), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<QualityPage />);
    const apply = await screen.findByRole('button', { name: 'Apply 1 change' });
    expect((apply as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByLabelText('Also use Brigarr 1080p for every title'));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Apply 1 change' }) as HTMLButtonElement).disabled).toBe(true));
    release();
    await waitFor(() => expect((screen.getByRole('button', { name: 'Apply 1 change' }) as HTMLButtonElement).disabled).toBe(false));
  });

  it('applies the quality plan with the assignProfile option', async () => {
    const fetchMock = mockFetch({
      'GET /api/quality?assignProfile=0': () => [200, qualityView()],
      'GET /api/quality?assignProfile=1': () => [200, qualityView()],
      'POST /api/apply/quality': () => [202, { id: 9, kind: 'quality', startedAt: 'x', finishedAt: null, who: 'J', status: 'running', backups: [], done: [], skipped: [], failed: null }],
      'GET /api/runs/9': () => [200, { id: 9, kind: 'quality', startedAt: 'x', finishedAt: 'y', who: 'J', status: 'done', backups: [], done: ['sonarr:create-profile'], skipped: [], failed: null }],
    });
    render(<QualityPage />);
    fireEvent.click(await screen.findByLabelText('Also use Brigarr 1080p for every title'));
    await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => u === '/api/quality?assignProfile=1')).toBe(true));
    fireEvent.click(await screen.findByRole('button', { name: 'Apply 1 change' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, apply' }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => u === '/api/apply/quality')).toBe(true));
    const call = fetchMock.mock.calls.find(([u]) => u === '/api/apply/quality')!;
    expect(JSON.parse(call[1]!.body as string)).toMatchObject({ options: { assignProfile: true } });
  });
});

describe('quality page in Simple', () => {
  // Matches the profile: original language with subtitles is held; any other language is rejected (score -10,000).
  const SUMMARY = 'Max 1080p · English audio first, dual audio next · original language with subtitles is held for you to approve · other languages, 4K, remuxes and cam copies never';

  it('shows one plain summary, no scores table and no TRaSH note', async () => {
    mockFetch({ 'GET /api/quality?assignProfile=0': () => [200, qualityView()] });
    const { container } = renderSimple(<QualityPage />);
    expect(await screen.findByText(SUMMARY)).toBeTruthy();
    expect(container.textContent).not.toContain('-10,000');
    expect(container.textContent).not.toContain('Brigarr: English audio');
    expect(container.textContent).not.toContain('TRaSH');
    expect(container.textContent).not.toContain('Sonarr');
    expect(screen.queryByText('Your apps match this ✓')).toBeNull();
    expect(screen.getByText('Set up the Brigarr 1080p quality (max 1080p, English audio first)')).toBeTruthy();
  });

  it('says the apps match when both match', async () => {
    mockFetch({ 'GET /api/quality?assignProfile=0': () => [200, { ...qualityView({ sonarrDiffers: false, changes: [] }) }] });
    renderSimple(<QualityPage />);
    expect(await screen.findByText('Your apps match this ✓')).toBeTruthy();
  });

  it('"Also use it for every title" re-previews with assignProfile=1', async () => {
    const fetchMock = mockFetch({
      'GET /api/quality?assignProfile=0': () => [200, qualityView()],
      'GET /api/quality?assignProfile=1': () => [200, qualityView({ changes: [change({ id: 'sonarr:assign-profile:Brigarr 1080p', action: 'assign-profile', detail: { titles: 140 } })] })],
    });
    renderSimple(<QualityPage />);
    fireEvent.click(await screen.findByLabelText('Also use it for every title'));
    expect(await screen.findByText('Use it for 140 shows')).toBeTruthy();
    expect(fetchMock.mock.calls.some(([u]) => u === '/api/quality?assignProfile=1')).toBe(true);
  });
});
