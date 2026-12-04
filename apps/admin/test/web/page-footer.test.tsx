import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WithFooter } from '../../src/web/App';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('admin page footer', () => {
  it('every page gets the footer, with the version from /api/about; About opens Settings → About', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ version: '0.19.0', commit: null, buildDate: null, repo: 'n0rthstar88/brigarr' }), { status: 200 })));
    const go = vi.fn();
    render(<WithFooter onNavigate={go}><h2>Library</h2></WithFooter>);
    expect(screen.getByRole('heading', { name: 'Library' })).toBeTruthy();
    await waitFor(() => expect(screen.getByRole('contentinfo').textContent).toContain('Brigarr 0.19.0'));
    fireEvent.click(screen.getByRole('button', { name: 'About' }));
    expect(go).toHaveBeenCalledWith('settings', { tab: 'about' });
  });
});
