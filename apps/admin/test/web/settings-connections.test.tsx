import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/web/api', () => ({ getConnections: vi.fn() }));
import * as api from '../../src/web/api';
import { ConnectionsTab } from '../../src/web/pages/settings/Connections';

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('Connections tab', () => {
  it('shows each app, key set ✓, answers and why writes are off', async () => {
    vi.mocked(api.getConnections).mockResolvedValue({ apps: [
      { app: 'Sonarr', address: 'http://192.0.2.55:8989', keySet: true, reachable: true, version: '4.0.17', writes: 'on', offReason: null },
      { app: 'SABnzbd', address: 'http://192.0.2.55:8080', keySet: true, reachable: false, version: null, writes: 'off', offReason: 'off until stage “all”' },
      { app: 'Seerr', address: null, keySet: false, reachable: false, version: null, writes: 'off', offReason: 'not set up' },
    ] });
    render(<ConnectionsTab />);
    const sonarr = (await screen.findByText('Sonarr')).closest('tr') as HTMLElement;
    expect(within(sonarr).getByText('set ✓')).toBeTruthy();
    expect(within(sonarr).getByText('4.0.17')).toBeTruthy();
    expect(within(sonarr).getByText('yes')).toBeTruthy();
    const sab = screen.getByText('SABnzbd').closest('tr') as HTMLElement;
    expect(within(sab).getByText('no')).toBeTruthy();
    expect(within(sab).getByText('Writes off until stage “all”')).toBeTruthy();
    expect(within(screen.getByText('Seerr').closest('tr') as HTMLElement).getByText('not set up')).toBeTruthy();
    expect(screen.getByText(/brigarr-secret set/)).toBeTruthy();
  });
});

describe('Connections → Edit', () => {
  it('each app has an Edit button that opens the setup apps step', async () => {
    vi.mocked(api.getConnections).mockResolvedValue({ apps: [{ app: 'Sonarr', address: 'http://192.0.2.10:8989', keySet: true, reachable: true, version: '4', writes: 'on', offReason: null }] });
    render(<ConnectionsTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Sonarr' }));
    expect(window.location.hash).toBe('#/setup/apps');
    window.history.replaceState(null, '', '/');
  });
});

describe('Connections footer (audit F3)', () => {
  it('points to Edit, not to a wizard that comes "later"', async () => {
    vi.mocked((await import('../../src/web/api')).getConnections).mockResolvedValue({ apps: [] } as never);
    const { render, screen, cleanup } = await import('@testing-library/react');
    const { createElement } = await import('react');
    render(createElement(ConnectionsTab));
    expect(screen.getByText(/press Edit \(it opens setup step 2/)).toBeTruthy();
    expect(screen.queryByText(/Later, the setup wizard/)).toBeNull();
    cleanup();
  });
});
