import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RestartingScreen, RESTART_EVENT } from '../../src/web/components/Restarting';
import { WizardGate } from '../../src/web/pages/setup/WizardPage';

vi.mock('../../src/web/pages/setup/setup-api', async (orig) => ({
  ...(await orig<typeof import('../../src/web/pages/setup/setup-api')>()),
  wizardApi: { status: vi.fn(async () => ({ mode: 'bundled', saved: [], finished: true, stage: 'all', ceiling: 'all', steps: [] })) },
}));

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('Brigarr is restarting (review I3)', () => {
  it('waits until Brigarr went away and came back, then reloads the page', async () => {
    vi.useFakeTimers();
    const answers = [true, false, false, true];
    vi.stubGlobal('fetch', vi.fn(async () => { const up = answers.shift() ?? true; if (!up) throw new Error('down'); return new Response('{"ok":true}'); }));
    const reload = vi.fn();
    render(<RestartingScreen reload={reload} />);
    expect(screen.getByText('Brigarr is restarting…')).toBeTruthy();
    for (let i = 0; i < 3; i++) await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(reload).not.toHaveBeenCalled(); // up, then down, down: not back yet
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('the wizard gate shows it when a save answers "restarting"', async () => {
    render(<WizardGate><p>the app</p></WizardGate>);
    expect(await screen.findByText('the app')).toBeTruthy();
    act(() => { window.dispatchEvent(new Event(RESTART_EVENT)); });
    expect(screen.getByText('Brigarr is restarting…')).toBeTruthy();
  });
});
