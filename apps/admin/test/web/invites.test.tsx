import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { InviteRow } from '@brigarr/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InvitesPage } from '../../src/web/pages/Invites';
import { mockFetch } from './fixtures';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const inv = (o: Partial<InviteRow> = {}): InviteRow => ({
  id: 3, kind: 'regular', note: "Mom's TV", createdAt: '2026-11-26T10:00:00Z', expiresAt: '2026-12-03T10:00:00Z', usesLeft: 1, usedBy: [], status: 'open', ...o,
});
const sent = (m: ReturnType<typeof mockFetch>, url: string) =>
  m.mock.calls.filter(([u, i]) => u === url && (i?.method === 'POST' || i?.method === 'PUT')).map((c) => JSON.parse(((c[1] as RequestInit).body as string) || '{}'));

describe('admin invites', () => {
  it('form defaults to Regular, 7 days, 1 use', async () => {
    mockFetch({ 'GET /api/invites': () => [200, { mode: 'on', invites: [] }], 'GET /api/house-rules': () => [200, { text: 'Be kind.' }] });
    render(<InvitesPage />);
    expect(((await screen.findByLabelText('Regular')) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Expires') as HTMLSelectElement).value).toBe('7');
    expect((screen.getByLabelText('Uses') as HTMLSelectElement).value).toBe('1');
  });

  it('making an invite shows the link once with Copy and a QR code, then the list shows note and status only', async () => {
    let list: InviteRow[] = [];
    const m = mockFetch({
      'GET /api/invites': () => [200, { mode: 'on', invites: list }],
      'GET /api/house-rules': () => [200, { text: '' }],
      'POST /api/invites': () => { list = [inv({ kind: 'kid' })]; return [200, { invite: list[0], link: 'https://guest.example/join/SECRETCODE' }]; },
    });
    render(<InvitesPage />);
    fireEvent.click(await screen.findByLabelText('Kid'));
    fireEvent.change(screen.getByLabelText('Note'), { target: { value: "Mom's TV" } });
    fireEvent.click(screen.getByRole('button', { name: 'Make invite' }));
    await waitFor(() => expect(sent(m, '/api/invites')).toEqual([{ kind: 'kid', note: "Mom's TV", days: 7, uses: 1 }]));
    expect(await screen.findByText('https://guest.example/join/SECRETCODE')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'QR code for the invite link' })).toBeTruthy();
    const row = await screen.findByRole('row', { name: /Mom's TV/ });
    expect(within(row).getByText('Open')).toBeTruthy();
    expect(row.textContent).not.toContain('SECRETCODE');
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByText(/SECRETCODE/)).toBeNull();
  });

  it('Revoke asks first and moves the row to revoked', async () => {
    let list = [inv()];
    const m = mockFetch({
      'GET /api/invites': () => [200, { mode: 'on', invites: list }],
      'GET /api/house-rules': () => [200, { text: '' }],
      'POST /api/invites/3/revoke': () => { list = [inv({ status: 'revoked' })]; return [200, { ok: true }]; },
    });
    render(<InvitesPage />);
    const row = await screen.findByRole('row', { name: /Mom's TV/ });
    fireEvent.click(within(row).getByRole('button', { name: 'Revoke' }));
    expect(sent(m, '/api/invites/3/revoke')).toEqual([]);
    fireEvent.click(within(row).getByRole('button', { name: 'Yes, revoke' }));
    await waitFor(() => expect(sent(m, '/api/invites/3/revoke')).toHaveLength(1));
    expect(await within(await screen.findByRole('row', { name: /Mom's TV/ })).findByText('Revoked')).toBeTruthy();
  });

  it('Remove test accounts shows only in test mode', async () => {
    mockFetch({ 'GET /api/invites': () => [200, { mode: 'on', invites: [] }], 'GET /api/house-rules': () => [200, { text: '' }] });
    render(<InvitesPage />);
    await screen.findByLabelText('Regular');
    expect(screen.queryByRole('button', { name: 'Remove test accounts' })).toBeNull();
    cleanup();
    const m = mockFetch({
      'GET /api/invites': () => [200, { mode: 'test', invites: [] }], 'GET /api/house-rules': () => [200, { text: '' }],
      'POST /api/invites/remove-test-accounts': () => [200, { removed: 2, failed: 0 }],
    });
    render(<InvitesPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove test accounts' }));
    await waitFor(() => expect(sent(m, '/api/invites/remove-test-accounts')).toHaveLength(1));
    expect(await screen.findByText('Removed 2 test accounts.')).toBeTruthy();
  });

  it('house rules box saves and shows the 2000 limit', async () => {
    const m = mockFetch({
      'GET /api/invites': () => [200, { mode: 'on', invites: [] }], 'GET /api/house-rules': () => [200, { text: 'Be kind.' }],
      'PUT /api/house-rules': () => [200, { text: 'Be kinder.' }],
    });
    render(<InvitesPage />);
    const box = (await screen.findByLabelText('House rules')) as HTMLTextAreaElement;
    await waitFor(() => expect(box.value).toBe('Be kind.'));
    expect(box.maxLength).toBe(2000);
    fireEvent.change(box, { target: { value: 'Be kinder.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save house rules' }));
    await waitFor(() => expect(sent(m, '/api/house-rules')).toEqual([{ text: 'Be kinder.' }]));
  });

  it('mode off shows "Invites are switched off" and no form', async () => {
    mockFetch({ 'GET /api/invites': () => [200, { mode: 'off', invites: [] }], 'GET /api/house-rules': () => [200, { text: '' }] });
    render(<InvitesPage />);
    expect(await screen.findByText(/Invites are switched off/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Make invite' })).toBeNull();
  });
});
