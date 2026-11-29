import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/web/api', () => ({ getDiscordStatus: vi.fn(), setDiscordSwitch: vi.fn() }));
import * as api from '../../src/web/api';
import { DiscordSettings } from '../../src/web/pages/DiscordSettings';

const all = { requests: true, invites: true, updates: true, held: true, 'held-reminder': true, 'download-failed': true, problems: true, review: true, drives: true, 'apps-down': true };
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('Discord settings', () => {
  it('shows connection and toggles a switch', async () => {
    vi.mocked(api.getDiscordStatus).mockResolvedValue({ mode: 'bot', connected: true, lastError: null, switches: all });
    vi.mocked(api.setDiscordSwitch).mockResolvedValue({ mode: 'bot', connected: true, lastError: null, switches: { ...all, review: false } });
    render(<DiscordSettings />);
    expect(await screen.findByText('Connected as BrigARR')).toBeTruthy();
    for (const l of ['Guest requests', 'New accounts', 'Updates', 'Held copies', 'Daily held reminder', 'Failed downloads', 'Problems found', 'New on Review', 'Drive space low', "App can't be reached"]) {
      expect(screen.getByLabelText(l)).toBeTruthy();
    }
    fireEvent.click(screen.getByLabelText('New on Review'));
    expect(api.setDiscordSwitch).toHaveBeenCalledWith('review', false);
    expect(((await screen.findByLabelText('New on Review')) as HTMLInputElement).checked).toBe(false);
  });

  it('says why it is not connected, and webhook / off', async () => {
    vi.mocked(api.getDiscordStatus).mockResolvedValue({ mode: 'bot', connected: false, lastError: 'sign-in: An invalid token was provided.', switches: all });
    render(<DiscordSettings />);
    expect(await screen.findByText('Not connected: sign-in: An invalid token was provided.')).toBeTruthy();
    cleanup();
    vi.mocked(api.getDiscordStatus).mockResolvedValue({ mode: 'webhook', connected: true, lastError: null, switches: all });
    render(<DiscordSettings />);
    expect(await screen.findByText('Webhook only (no buttons)')).toBeTruthy();
    cleanup();
    vi.mocked(api.getDiscordStatus).mockResolvedValue({ mode: 'off', connected: false, lastError: null, switches: {} });
    render(<DiscordSettings />);
    expect(await screen.findByText('Discord alerts are off.')).toBeTruthy();
  });
});
