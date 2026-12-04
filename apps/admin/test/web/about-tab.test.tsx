import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const about = { version: '0.19.0', commit: 'abc1234', buildDate: '2026-12-04T10:00:00Z', repo: 'n0rthstar88/brigarr' };
const row = (label: string, running: string | null) => ({ service: label.toLowerCase(), label, running, state: 'current', newVersion: null, releases: [], notesError: null, lastJob: null, configBytes: null, health: 'healthy', refused: null });
const api = vi.hoisted(() => ({
  getAbout: vi.fn(),
  getUpdates: vi.fn(),
}));
vi.mock('../../src/web/api', () => api);
import { AboutTab } from '../../src/web/pages/settings/About';

afterEach(() => { cleanup(); vi.clearAllMocks(); });

const href = (name: string) => screen.getByRole('link', { name }).getAttribute('href');

describe('Settings → About', () => {
  it('shows the build, the links, the credits and the connected apps', async () => {
    api.getAbout.mockResolvedValue(about);
    api.getUpdates.mockResolvedValue({ rows: [row('Sonarr', '4.0.17.2952'), row('Radarr', null), row('SABnzbd', '4.5.1')] });
    render(<AboutTab />);
    expect(await screen.findByText('Version 0.19.0')).toBeTruthy();
    expect(screen.getByText('Built 2026-12-04 10:00 UTC')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Commit abc1234' }).getAttribute('href')).toBe('https://github.com/n0rthstar88/brigarr/commit/abc1234');
    expect(href('GitHub')).toBe('https://github.com/n0rthstar88/brigarr');
    expect(href('Source code')).toBe('https://github.com/n0rthstar88/brigarr/tree/v0.19.0');
    expect(href('AGPL-3.0')).toBe('https://github.com/n0rthstar88/brigarr/blob/main/LICENSE');
    expect(screen.getByText('This product uses the TMDB API but is not endorsed or certified by TMDB.')).toBeTruthy();
    expect(screen.getByText('Media server: Jellyfin')).toBeTruthy();
    const apps = await screen.findByRole('list', { name: 'Connected apps' });
    expect(within(apps).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Sonarr 4.0.17.2952', 'SABnzbd 4.5.1']);
  });

  it('no commit and no build date: those rows are left out; the apps list goes when Updates fails', async () => {
    api.getAbout.mockResolvedValue({ ...about, version: 'dev', commit: null, buildDate: null });
    api.getUpdates.mockRejectedValue(new Error('updater down'));
    render(<AboutTab />);
    expect(await screen.findByText('Version dev')).toBeTruthy();
    expect(screen.queryByText(/^Commit/)).toBeNull();
    expect(screen.queryByText(/^Built/)).toBeNull();
    expect(href('Source code')).toBe('https://github.com/n0rthstar88/brigarr');
    await new Promise((r) => setTimeout(r, 10));
    expect(screen.queryByRole('list', { name: 'Connected apps' })).toBeNull();
    expect(screen.getByText('Media server: Jellyfin')).toBeTruthy();
  });
});
