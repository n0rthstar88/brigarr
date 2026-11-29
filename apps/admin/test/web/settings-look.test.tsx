import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/web/api', () => ({ getLook: vi.fn(), saveLook: vi.fn() }));
import * as api from '../../src/web/api';
import { LookTab } from '../../src/web/pages/settings/Look';

afterEach(() => { cleanup(); vi.clearAllMocks(); delete document.documentElement.dataset.theme; });

describe('Look tab', () => {
  it('lists the 16 themes with the current default marked', async () => {
    vi.mocked(api.getLook).mockResolvedValue({ defaultTheme: 'brigarr-night' });
    render(<LookTab />);
    const radios = await screen.findAllByRole('radio');
    expect(radios).toHaveLength(16);
    expect((screen.getByLabelText('Brigarr Night') as HTMLInputElement).checked).toBe(true);
  });

  it('Look tab saves the admin default', async () => {
    vi.mocked(api.getLook).mockResolvedValue({ defaultTheme: 'brigarr-night' });
    vi.mocked(api.saveLook).mockResolvedValue({ defaultTheme: 'nord' });
    render(<LookTab />);
    fireEvent.click(await screen.findByLabelText('Nord'));
    expect(document.documentElement.dataset.theme).toBe('nord'); // previews at once
    expect(api.saveLook).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.saveLook).toHaveBeenCalledWith('nord'));
    expect(await screen.findByText(/Saved/)).toBeTruthy();
  });

  it('leaving without saving puts the saved theme back', async () => {
    vi.mocked(api.getLook).mockResolvedValue({ defaultTheme: 'forest' });
    const { unmount } = render(<LookTab />);
    fireEvent.click(await screen.findByLabelText('Ember'));
    expect(document.documentElement.dataset.theme).toBe('ember');
    unmount();
    expect(document.documentElement.dataset.theme).toBe('forest');
  });
});
