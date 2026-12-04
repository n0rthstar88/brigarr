import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Sidebar } from '@brigarr/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/web/api', () => ({
  getPeople: vi.fn(async () => ({ people: [] })),
  savePerson: vi.fn(),
  getJellyfinUsers: vi.fn(async () => ({ users: [] })),
  countWatchHistory: vi.fn(),
  getDiscordStatus: vi.fn(async () => ({ mode: 'off', connected: false, lastError: null, switches: {} })),
  setDiscordSwitch: vi.fn(),
  getIndexers: vi.fn(async () => ({ list: [], health: [] })),
  getServers: vi.fn(async () => ({ servers: [] })),
  getLook: vi.fn(async () => ({ defaultTheme: 'brigarr-night' })),
  getSigninLook: vi.fn(async () => ({ title: '', subtitle: '', notice: '' })),
  saveSigninLook: vi.fn(async (s: unknown) => s),
  getConnections: vi.fn(async () => ({ apps: [] })),
  getAbout: vi.fn(async () => ({ version: '0.19.0', commit: null, buildDate: null, repo: 'n0rthstar88/brigarr' })),
  getUpdates: vi.fn(async () => ({ rows: [] })),
  signOut: vi.fn(),
}));
import { SettingsPage, type SettingsTab } from '../../src/web/pages/Settings';
import { UsersPage } from '../../src/web/App';

afterEach(() => { cleanup(); vi.clearAllMocks(); });

function show(tab: SettingsTab) {
  const onTab = vi.fn();
  render(<SettingsPage tab={tab} onTab={onTab} />);
  return onTab;
}

describe('settings page', () => {
  it('shows eight tabs in order (wizard adds Sign-in, About last)', () => {
    show('requests');
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Requests', 'Discord', 'Indexers', 'Usenet providers', 'Look', 'Connections', 'Sign-in', 'About']);
    expect(screen.getByRole('tab', { name: 'Requests' }).getAttribute('aria-selected')).toBe('true');
  });

  it('a tab click asks for that tab', () => {
    const onTab = show('requests');
    fireEvent.click(screen.getByRole('tab', { name: 'Usenet providers' }));
    expect(onTab).toHaveBeenCalledWith('providers');
  });

  it('Requests tab renders the per-person table', async () => {
    show('requests');
    expect(await screen.findByRole('heading', { name: 'Requests per person' })).toBeTruthy();
  });

  it('Discord tab renders DiscordSettings', async () => {
    show('discord');
    expect(await screen.findByText('Discord alerts are off.')).toBeTruthy();
  });

  it('every tab shows its own panel (8c: all six built)', async () => {
    for (const [tab, heading] of [['indexers', 'Indexers'], ['providers', 'Usenet providers'], ['look', 'Look'], ['connections', 'Connections'], ['about', 'About']] as const) {
      show(tab);
      expect(await screen.findByRole('heading', { name: heading, level: 3 })).toBeTruthy();
      expect(screen.queryByText('Coming in this phase')).toBeNull();
      cleanup();
    }
  });

  it('Users page no longer shows request or Discord settings', async () => {
    render(<UsersPage onNavigate={() => {}} />);
    await screen.findAllByRole('heading');
    expect(screen.queryByRole('heading', { name: 'Requests per person' })).toBeNull();
    expect(screen.queryByText('Discord alerts are off.')).toBeNull();
  });

  it('Sidebar Settings is enabled', () => {
    const onSelect = vi.fn();
    render(<Sidebar active="library" onSelect={onSelect} />);
    fireEvent.click(screen.getByText('Settings'));
    expect(onSelect).toHaveBeenCalledWith('settings');
  });
});
