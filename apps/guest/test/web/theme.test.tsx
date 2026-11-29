import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/web/App';
import { mockFetch, viewer } from './fixtures';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); delete document.documentElement.dataset.theme; });

describe('guest theme follows the session (final review 8c)', () => {
  it('signing in wears the guest’s own theme without a reload', async () => {
    let signedIn = false;
    mockFetch({
      'GET /api/session': () => [200, signedIn ? { signedIn: true, viewer, kidsLocked: false } : { signedIn: false, kidsLocked: false }],
      'GET /api/theme': () => [200, signedIn ? { theme: 'dracula', mine: true } : { theme: 'nord', mine: false }],
      'POST /api/signin': () => { signedIn = true; return [200, { signedIn: true, viewer, kidsLocked: false }]; },
      'GET /api/home': () => [200, { rows: [] }],
    });
    render(<App />);
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('nord'));
    fireEvent.change(await screen.findByLabelText('Username'), { target: { value: 'emily' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('dracula'));
  });
});

describe('Account & Settings page (polish)', () => {
  it('the tab is called Account & Settings and the theme sits in its own tile beside the account', async () => {
    let saved: unknown = null;
    mockFetch({
      'GET /api/session': () => [200, { signedIn: true, viewer, kidsLocked: false }],
      'GET /api/theme': () => [200, saved ? { theme: saved, mine: true } : { theme: 'nord', mine: false }],
      'PUT /api/me/theme': (init) => { saved = JSON.parse(String(init?.body)).theme; return [200, saved ? { theme: saved, mine: true } : { theme: 'nord', mine: false }]; },
      'GET /api/home': () => [200, { rows: [] }],
      'GET /api/email': () => [200, { address: null, onReady: false, onDeclined: false }],
    });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Account & Settings' }));
    const tile = await screen.findByRole('complementary', { name: 'Theme' });
    expect(tile.closest('section')).toBeNull(); // not inside the account panel
    expect((within(tile).getByLabelText('Site default') as HTMLInputElement).checked).toBe(true);
    expect(within(tile).getAllByRole('radio')).toHaveLength(17);
    fireEvent.click(within(tile).getByLabelText('Dracula'));
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('dracula'));
    expect(saved).toBe('dracula');
    expect((within(tile).getByLabelText('Dracula') as HTMLInputElement).checked).toBe(true);
  });
});
