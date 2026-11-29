import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { AppUpdateRow, UpdatesView } from '@brigarr/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UpdatesPage } from '../../src/web/pages/Updates';
import { mockFetch } from './fixtures';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const row = (o: Partial<AppUpdateRow>): AppUpdateRow => ({
  service: 'sonarr', label: 'Sonarr', running: '4.0.16', state: 'up-to-date', newVersion: null, releases: [], notesError: null,
  lastJob: null, configBytes: 800 * 1024 ** 2, health: 'healthy', refused: null, ...o,
});
const view = (o: Partial<UpdatesView> = {}): UpdatesView => ({
  configured: true, dryRun: false, checkedAt: '2026-11-26T10:02:00Z', error: null, freeBytes: 203e9, running: null, brigarr: null,
  rows: [
    row({ service: 'sonarr', label: 'Sonarr', state: 'update', newVersion: '4.0.17', releases: [{ tag: 'v4.0.17', version: '4.0.17', name: '4.0.17', publishedAt: '2026-11-20T00:00:00Z', notes: '## Fixes\n- Better <script>alert(1)</script> search', url: 'https://x' }] }),
    row({ service: 'bazarr', label: 'Bazarr', running: '1.5.3', state: 'rebuild', newVersion: '1.5.3' }),
    row({ service: 'jellyfin', label: 'Jellyfin', running: '10.11.2', state: 'released-not-ready', newVersion: '10.11.3' }),
    row({ service: 'aura', label: 'Aura', running: null, state: 'up-to-date' }),
  ],
  ...o,
});
const sent = (m: ReturnType<typeof mockFetch>, url: string) =>
  m.mock.calls.filter(([u, i]) => u === url && i?.method === 'POST').map((c) => JSON.parse(((c[1] as RequestInit).body as string) || '{}'));

describe('updates page', () => {
  it('rows show running version, state words and Update only for update/rebuild', async () => {
    mockFetch({ 'GET /api/updates': () => [200, view()] });
    render(<UpdatesPage />);
    const sonarr = await screen.findByRole('row', { name: /Sonarr/ });
    expect(within(sonarr).getByText('4.0.16 → 4.0.17')).toBeTruthy();
    expect(within(sonarr).getByText('Update available')).toBeTruthy();
    expect(within(sonarr).getByRole('button', { name: 'Update…' })).toBeTruthy();
    const bazarr = screen.getByRole('row', { name: /Bazarr/ });
    expect(within(bazarr).getByText('Newer build of the same version')).toBeTruthy();
    expect(within(bazarr).getByRole('button', { name: 'Update…' })).toBeTruthy();
    const jf = screen.getByRole('row', { name: /Jellyfin/ });
    expect(within(jf).getByText(/Released 10\.11\.3, image not ready yet/)).toBeTruthy();
    expect(within(jf).queryByRole('button', { name: 'Update…' })).toBeNull();
    expect(within(screen.getByRole('row', { name: /Aura/ })).getByText('Up to date')).toBeTruthy();
  });

  it('Update… opens a preview with backup size, downtime estimate and the notes, then Update starts and shows steps', async () => {
    const m = mockFetch({
      'GET /api/updates': () => [200, view()],
      'POST /api/updates/sonarr/update': () => [202, { id: 'j1', service: 'sonarr', kind: 'update', state: 'running', steps: [{ name: 'pull', state: 'running', at: '' }], dryRun: false }],
      'GET /api/updates/jobs/j1': () => [200, { id: 'j1', service: 'sonarr', kind: 'update', state: 'updated', steps: [{ name: 'pull', state: 'ok', at: '' }, { name: 'health', state: 'ok', at: '', note: 'healthy after 20 s' }], dryRun: false }],
    });
    render(<UpdatesPage />);
    fireEvent.click(within(await screen.findByRole('row', { name: /Sonarr/ })).getByRole('button', { name: 'Update…' }));
    const dlg = screen.getByRole('dialog', { name: /Update Sonarr/ });
    expect(within(dlg).getByText(/backup of about 800 MB/)).toBeTruthy();
    expect(within(dlg).getByText(/a minute or two/)).toBeTruthy();
    expect(within(dlg).getByRole('heading', { name: 'Fixes' })).toBeTruthy();
    fireEvent.click(within(dlg).getByRole('button', { name: 'Update' }));
    await waitFor(() => expect(sent(m, '/api/updates/sonarr/update')).toHaveLength(1));
    expect(await screen.findByText(/healthy after 20 s/, {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.getByText(/Updated/)).toBeTruthy();
  });

  it('after a job ends the list is fetched again until the re-check lands (7a try-out)', async () => {
    let calls = 0;
    const before = view({ checkedAt: '2026-11-26T10:02:00Z' });
    const after = view({ checkedAt: '2026-11-26T10:05:00Z', rows: [row({ service: 'sonarr', label: 'Sonarr', running: '4.0.17', state: 'up-to-date' })] });
    mockFetch({
      'GET /api/updates': () => { calls++; return [200, calls >= 4 ? after : before]; },
      'POST /api/updates/sonarr/update': () => [202, { id: 'j1', service: 'sonarr', kind: 'update', state: 'running', steps: [], dryRun: false }],
      'GET /api/updates/jobs/j1': () => [200, { id: 'j1', service: 'sonarr', kind: 'update', state: 'updated', steps: [], dryRun: false }],
    });
    render(<UpdatesPage />);
    fireEvent.click(within(await screen.findByRole('row', { name: /Sonarr/ })).getByRole('button', { name: 'Update…' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: /Update Sonarr/ })).getByRole('button', { name: 'Update' }));
    await waitFor(() => expect(within(screen.getByRole('row', { name: /Sonarr/ })).queryByRole('button', { name: 'Update…' })).toBeNull(), { timeout: 9000 });
    expect(within(screen.getByRole('row', { name: /Sonarr/ })).getByText('4.0.17')).toBeTruthy();
  }, 12_000);

  it('polling stops when the job ends', async () => {
    const m = mockFetch({
      'GET /api/updates': () => [200, view({ checkedAt: '2026-11-26T10:02:00Z' })],
      'POST /api/updates/sonarr/update': () => [202, { id: 'j1', service: 'sonarr', kind: 'update', state: 'running', steps: [], dryRun: false }],
      'GET /api/updates/jobs/j1': () => [200, { id: 'j1', service: 'sonarr', kind: 'update', state: 'updated', steps: [], dryRun: false }],
    });
    render(<UpdatesPage />);
    fireEvent.click(within(await screen.findByRole('row', { name: /Sonarr/ })).getByRole('button', { name: 'Update…' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: /Update Sonarr/ })).getByRole('button', { name: 'Update' }));
    await screen.findByText(/Updated/, {}, { timeout: 4000 });
    const jobCalls = () => m.mock.calls.filter(([u]) => u === '/api/updates/jobs/j1').length;
    const n = jobCalls();
    await new Promise((r) => setTimeout(r, 3500));
    expect(jobCalls()).toBe(n);
  }, 12_000);

  it('Update all counts only real version updates', async () => {
    const m = mockFetch({ 'GET /api/updates': () => [200, view()], 'POST /api/updates/all': () => [200, { queued: ['sonarr'] }] });
    render(<UpdatesPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Update all (1)' }));
    await waitFor(() => expect(sent(m, '/api/updates/all')).toHaveLength(1));
  });

  it('dry-run banner', async () => {
    mockFetch({ 'GET /api/updates': () => [200, view({ dryRun: true })] });
    render(<UpdatesPage />);
    expect(await screen.findByText(/Dry run:/)).toBeTruthy();
  });

  it('release notes are text (a <script> stays visible as text)', async () => {
    mockFetch({ 'GET /api/updates': () => [200, view()] });
    render(<UpdatesPage />);
    fireEvent.click(await screen.findByRole('button', { name: /What's new \(1/ }));
    expect(screen.getByText(/Better <script>alert\(1\)<\/script> search/)).toBeTruthy();
    expect(document.querySelector('main script')).toBeNull();
  });

  it('Roll back asks, image only unless the box is ticked (warning text with the backup date)', async () => {
    const last = { id: 'j0', service: 'sonarr', kind: 'update', state: 'updated', steps: [], dryRun: false, oldVersion: '4.0.15', newVersion: '4.0.16', backup: '/backups/sonarr-20261120-090000.tar.gz', startedAt: '2026-11-20T09:00:00Z', endedAt: '2026-11-20T09:01:00Z', oldDigest: null, newDigest: null, error: null };
    const m = mockFetch({
      'GET /api/updates': () => [200, view({ rows: [row({ lastJob: last as never })] })],
      'POST /api/updates/sonarr/rollback': () => [202, { ...last, id: 'j9', kind: 'rollback', state: 'running', steps: [] }],
      'GET /api/updates/jobs/j9': () => [200, { ...last, id: 'j9', kind: 'rollback', state: 'rolled-back', steps: [] }],
    });
    render(<UpdatesPage />);
    fireEvent.click(within(await screen.findByRole('row', { name: /Sonarr/ })).getByRole('button', { name: 'Roll back…' }));
    const dlg = screen.getByRole('dialog', { name: /Roll back Sonarr/ });
    fireEvent.click(within(dlg).getByLabelText(/Also restore settings/));
    expect(within(dlg).getByText(/everything Sonarr changed since/)).toBeTruthy();
    fireEvent.click(within(dlg).getByLabelText(/Also restore settings/));
    fireEvent.click(within(dlg).getByRole('button', { name: 'Roll back' }));
    await waitFor(() => expect(sent(m, '/api/updates/sonarr/rollback')).toEqual([{ restoreConfig: false }]));
  });

  it('not set up → "Updater not set up"', async () => {
    mockFetch({ 'GET /api/updates': () => [200, view({ configured: false, rows: [] })] });
    render(<UpdatesPage />);
    expect(await screen.findByText(/Updater not set up/)).toBeTruthy();
  });
});
