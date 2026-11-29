import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { UsenetServer } from '@brigarr/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/web/api', () => ({
  getServers: vi.fn(), previewSettings: vi.fn(), applySettings: vi.fn(), testSettings: vi.fn(),
  getRun: vi.fn(), getRuns: vi.fn(async () => ({ runs: [] })), ConflictError: class extends Error {},
}));
import * as api from '../../src/web/api';
import { ProvidersTab } from '../../src/web/pages/settings/Providers';

const servers: UsenetServer[] = [
  { name: 'news.giganews.com', host: 'news.giganews.com', port: 563, ssl: true, username: 'u1', password: { set: true }, connections: 30, priority: 1, enabled: true },
  { name: 'news.newshosting.com', host: 'news.newshosting.com', port: 563, ssl: true, username: 'u2', password: { set: true }, connections: 100, priority: 2, enabled: true },
];
afterEach(() => { cleanup(); vi.clearAllMocks(); });
const card = async (name: string) => (await screen.findByText(name)).closest('[data-server]') as HTMLElement;

describe('Usenet providers tab', () => {
  it('provider card shows Main/Backup and Make this the main one', async () => {
    vi.mocked(api.getServers).mockResolvedValue({ servers });
    render(<ProvidersTab />);
    const main = await card('news.giganews.com');
    expect(within(main).getByText('Main')).toBeTruthy();
    expect(within(main).queryByRole('button', { name: 'Make this the main one' })).toBeNull();
    expect(within(main).getByText('Port 563 · SSL · 30 connections')).toBeTruthy();
    const backup = await card('news.newshosting.com');
    expect(within(backup).getByText('Backup')).toBeTruthy();
    vi.mocked(api.previewSettings).mockResolvedValue({ kind: 'providers', manualSteps: [], notes: [], fingerprint: 'f'.repeat(64), changes: [] });
    fireEvent.click(within(backup).getByRole('button', { name: 'Make this the main one' }));
    await waitFor(() => expect(api.previewSettings).toHaveBeenCalledWith({ kind: 'server', op: 'make-main', name: 'news.newshosting.com' }));
  });

  it('password field never pre-fills and an untouched one is not sent', async () => {
    vi.mocked(api.getServers).mockResolvedValue({ servers });
    vi.mocked(api.testSettings).mockResolvedValue({ ok: true });
    render(<ProvidersTab />);
    fireEvent.click(within(await card('news.giganews.com')).getByRole('button', { name: 'Edit' }));
    const pw = screen.getByLabelText('Password') as HTMLInputElement;
    expect(pw.value).toBe('');
    expect(pw.placeholder).toBe('Set ✓ — type a new one to replace it');
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    await waitFor(() => expect(api.testSettings).toHaveBeenCalled());
    const sent = vi.mocked(api.testSettings).mock.calls[0]![1] as unknown as Record<string, unknown>;
    expect('password' in sent).toBe(false);
    expect(sent).toMatchObject({ name: 'news.giganews.com', host: 'news.giganews.com', port: 563, connections: 30, priority: 1 });
  });

  it('Save stays off until the connection test passes', async () => {
    vi.mocked(api.getServers).mockResolvedValue({ servers });
    vi.mocked(api.testSettings).mockResolvedValue({ ok: false, message: 'Authentication failed' });
    render(<ProvidersTab />);
    fireEvent.click(await screen.findByRole('button', { name: '+ Add provider' }));
    fireEvent.change(screen.getByLabelText('Server address'), { target: { value: 'news.eweka.nl' } });
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    expect(await screen.findByText('Test failed: Authentication failed')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('Remove asks first, then previews', async () => {
    vi.mocked(api.getServers).mockResolvedValue({ servers });
    vi.mocked(api.previewSettings).mockResolvedValue({ kind: 'providers', manualSteps: [], notes: [], fingerprint: 'f'.repeat(64), changes: [] });
    render(<ProvidersTab />);
    fireEvent.click(within(await card('news.giganews.com')).getByRole('button', { name: 'Remove' }));
    expect(api.previewSettings).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Yes, remove news.giganews.com' }));
    await waitFor(() => expect(api.previewSettings).toHaveBeenCalledWith({ kind: 'server', op: 'remove', name: 'news.giganews.com' }));
  });
});
