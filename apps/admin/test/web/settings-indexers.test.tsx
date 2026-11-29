import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Indexer, IndexerDefinition } from '@brigarr/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/web/api', () => ({
  getIndexers: vi.fn(), getIndexerDefinitions: vi.fn(), previewSettings: vi.fn(), applySettings: vi.fn(), testSettings: vi.fn(),
  getRun: vi.fn(), getRuns: vi.fn(async () => ({ runs: [] })), ConflictError: class extends Error {},
}));
import * as api from '../../src/web/api';
import { IndexersTab } from '../../src/web/pages/settings/Indexers';
import { renderSimple } from './fixtures';

const fields = (url: string) => [
  { name: 'baseUrl', label: 'URL', type: 'text' as const, value: url, advanced: false },
  { name: 'apiKey', label: 'API Key', type: 'password' as const, value: { set: true as const }, advanced: false },
];
const list: Indexer[] = [
  { id: 1, name: 'NZBgeek', definition: 'Newznab', protocol: 'usenet', enabled: true, fields: fields('https://api.nzbgeek.info') },
  { id: 3, name: 'NzbPlanet', definition: 'Newznab', protocol: 'usenet', enabled: true, fields: fields('https://api.nzbplanet.net') },
];
const defs: IndexerDefinition[] = [
  { definition: '1337x', name: '1337x', protocol: 'torrent', fields: [] },
  { definition: 'Newznab#NZBgeek', name: 'NZBgeek', protocol: 'usenet', fields: fields('https://api.nzbgeek.info') },
];

function load() {
  vi.mocked(api.getIndexers).mockResolvedValue({ list, health: [{ indexerId: 3, disabledTill: '2026-11-28T20:00:00Z', mostRecentFailure: '2026-11-28T18:20:00Z' }] });
  vi.mocked(api.getIndexerDefinitions).mockResolvedValue({ definitions: defs });
}
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('Indexers tab', () => {
  it('failing indexer shows red row with Fix', async () => {
    load();
    render(<IndexersTab />);
    const row = (await screen.findByText('NzbPlanet')).closest('[data-indexer]') as HTMLElement;
    expect(within(row).getByText(/^Failing since/)).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'Fix' })).toBeTruthy();
    const ok = screen.getByText('NZBgeek').closest('[data-indexer]') as HTMLElement;
    expect(within(ok).getByText(/Working/)).toBeTruthy();
    expect(within(ok).queryByRole('button', { name: 'Fix' })).toBeNull();
  });

  it('password field never pre-fills', async () => {
    load();
    render(<IndexersTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Fix' }));
    const key = screen.getByLabelText('API Key') as HTMLInputElement;
    expect(key.type).toBe('password');
    expect(key.value).toBe('');
    expect(key.placeholder).toBe('Set ✓ — type a new one to replace it');
  });

  it('Save stays off until Test passes with the current values', async () => {
    load();
    vi.mocked(api.testSettings).mockResolvedValue({ ok: true });
    renderSimple(<IndexersTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Fix' }));
    const save = () => screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(save().disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'new-key' } });
    fireEvent.click(screen.getByRole('button', { name: 'Test' }));
    await waitFor(() => expect(save().disabled).toBe(false));
    expect(api.testSettings).toHaveBeenCalledWith('indexer', { id: 3, definition: 'Newznab', name: 'NzbPlanet', enabled: true, values: { apiKey: 'new-key' } });
    fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'https://other' } });
    expect(save().disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Save anyway' })).toBeNull();
  });

  it('a failed test shows Prowlarr’s words', async () => {
    load();
    vi.mocked(api.testSettings).mockResolvedValue({ ok: false, message: 'Invalid API Key' });
    render(<IndexersTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Fix' }));
    fireEvent.click(screen.getByRole('button', { name: 'Test' }));
    expect(await screen.findByText('Test failed: Invalid API Key')).toBeTruthy();
  });

  it('Advanced shows Save anyway, which previews a forced save', async () => {
    load();
    vi.mocked(api.previewSettings).mockResolvedValue({ kind: 'indexers', manualSteps: [], notes: [], fingerprint: 'f'.repeat(64), changes: [] });
    render(<IndexersTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Fix' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save anyway' }));
    await waitFor(() => expect(api.previewSettings).toHaveBeenCalledWith(expect.objectContaining({ op: 'update', id: 3, force: true })));
  });

  it('add indexer lists Usenet definitions first, torrent only in Advanced', async () => {
    load();
    renderSimple(<IndexersTab />);
    fireEvent.click(await screen.findByRole('button', { name: '+ Add indexer' }));
    const options = await screen.findAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(['NZBgeek']);
    cleanup();
    load();
    render(<IndexersTab />);
    fireEvent.click(await screen.findByRole('button', { name: '+ Add indexer' }));
    expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(['NZBgeek', '1337x (torrent)']);
  });

  it('Apply shows the preview rows first, then runs', async () => {
    load();
    vi.mocked(api.testSettings).mockResolvedValue({ ok: true });
    vi.mocked(api.previewSettings).mockResolvedValue({
      kind: 'indexers', manualSteps: [], notes: [], fingerprint: 'f'.repeat(64),
      changes: [{ id: 'prowlarr:indexer-update:3', target: 'prowlarr', action: 'indexer-update', summary: 'Change the indexer NzbPlanet: a new API Key. Prowlarr will also make this change in Sonarr and Radarr.', detail: {}, blockedBy: null }],
    });
    vi.mocked(api.applySettings).mockResolvedValue({ id: 7, kind: 'indexers', startedAt: 'x', finishedAt: null, who: 'James', status: 'running', backups: [], done: [], skipped: [], failed: null, total: 1 });
    vi.mocked(api.getRun).mockResolvedValue({ id: 7, kind: 'indexers', startedAt: 'x', finishedAt: 'y', who: 'James', status: 'done', backups: [{ app: 'prowlarr', name: 'p.zip' }], done: ['prowlarr:indexer-update:3'], skipped: [], failed: null, total: 1 });
    render(<IndexersTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Fix' }));
    fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'new-key' } });
    fireEvent.click(screen.getByRole('button', { name: 'Test' }));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Change the indexer NzbPlanet: a new API Key\./)).toBeTruthy();
    expect(api.applySettings).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Apply 1 change' }));
    expect(screen.getByText(/back up Prowlarr, Sonarr and Radarr first/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Yes, apply' }));
    await waitFor(() => expect(api.applySettings).toHaveBeenCalledWith(
      { kind: 'indexer', op: 'update', id: 3, input: { id: 3, definition: 'Newznab', name: 'NzbPlanet', enabled: true, values: { apiKey: 'new-key' } } }, 'f'.repeat(64)));
  });

  it('clean run: once applied, the same change cannot be applied again (a second press said "already has")', async () => {
    load();
    vi.mocked(api.testSettings).mockResolvedValue({ ok: true });
    vi.mocked(api.previewSettings).mockResolvedValue({
      kind: 'indexers', manualSteps: [], notes: [], fingerprint: 'f'.repeat(64),
      changes: [{ id: 'prowlarr:indexer-update:3', target: 'prowlarr', action: 'indexer-update', summary: 'Change the indexer NzbPlanet: a new API Key. Prowlarr will also make this change in Sonarr and Radarr.', detail: {}, blockedBy: null }],
    });
    vi.mocked(api.applySettings).mockResolvedValue({ id: 7, kind: 'indexers', startedAt: 'x', finishedAt: null, who: 'James', status: 'running', backups: [], done: [], skipped: [], failed: null, total: 1 });
    vi.mocked(api.getRun).mockResolvedValue({ id: 7, kind: 'indexers', startedAt: 'x', finishedAt: 'y', who: 'James', status: 'done', backups: [{ app: 'prowlarr', name: 'p.zip' }], done: ['prowlarr:indexer-update:3'], skipped: [], failed: null, total: 1 });
    render(<IndexersTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Fix' }));
    fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'new-key' } });
    fireEvent.click(screen.getByRole('button', { name: 'Test' }));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Change the indexer NzbPlanet: a new API Key\./)).toBeTruthy();
    expect(api.applySettings).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Apply 1 change' }));
    expect(screen.getByText(/back up Prowlarr, Sonarr and Radarr first/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Yes, apply' }));
    await waitFor(() => expect(api.applySettings).toHaveBeenCalledWith(
      { kind: 'indexer', op: 'update', id: 3, input: { id: 3, definition: 'Newznab', name: 'NzbPlanet', enabled: true, values: { apiKey: 'new-key' } } }, 'f'.repeat(64)));
    expect(await screen.findByText('All done.', {}, { timeout: 5000 })).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Apply 1 change' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
