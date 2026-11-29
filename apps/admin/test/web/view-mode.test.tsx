import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ModeSwitch } from '@brigarr/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ViewModeProvider, useViewMode, VIEW_MODE_KEY } from '../../src/web/view-mode';

afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); });

function Show() {
  const { mode, setMode } = useViewMode();
  return (
    <>
      <p data-testid="mode">{mode}</p>
      <button type="button" onClick={() => setMode('advanced')}>go advanced</button>
    </>
  );
}
const mode = () => screen.getByTestId('mode').textContent;

describe('view mode', () => {
  it('defaults to simple with empty storage', () => {
    render(<ViewModeProvider><Show /></ViewModeProvider>);
    expect(mode()).toBe('simple');
  });

  it('reads advanced from storage', () => {
    localStorage.setItem(VIEW_MODE_KEY, 'advanced');
    render(<ViewModeProvider><Show /></ViewModeProvider>);
    expect(mode()).toBe('advanced');
  });

  it('junk in storage falls back to simple', () => {
    localStorage.setItem(VIEW_MODE_KEY, 'banana');
    render(<ViewModeProvider><Show /></ViewModeProvider>);
    expect(mode()).toBe('simple');
  });

  it('storage that throws falls back to simple and setMode still works', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied'); });
    render(<ViewModeProvider><Show /></ViewModeProvider>);
    expect(mode()).toBe('simple');
    fireEvent.click(screen.getByText('go advanced'));
    expect(mode()).toBe('advanced');
  });

  it('setMode writes storage', () => {
    render(<ViewModeProvider><Show /></ViewModeProvider>);
    fireEvent.click(screen.getByText('go advanced'));
    expect(localStorage.getItem(VIEW_MODE_KEY)).toBe('advanced');
  });

  it('without a provider (old page tests) the mode is advanced', () => {
    render(<Show />);
    expect(mode()).toBe('advanced');
  });
});

describe('ModeSwitch', () => {
  it('is a radiogroup whose aria-checked follows the mode', () => {
    render(<ModeSwitch mode="simple" onChange={() => {}} />);
    expect(screen.getByRole('radiogroup', { name: 'View' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Simple' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('radio', { name: 'Advanced' }).getAttribute('aria-checked')).toBe('false');
  });

  it('clicking Advanced calls onChange("advanced")', () => {
    const onChange = vi.fn();
    render(<ModeSwitch mode="simple" onChange={onChange} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Advanced' }));
    expect(onChange).toHaveBeenCalledWith('advanced');
  });

  it('arrow keys select the other option', () => {
    const onChange = vi.fn();
    render(<ModeSwitch mode="simple" onChange={onChange} />);
    fireEvent.keyDown(screen.getByRole('radio', { name: 'Simple' }), { key: 'ArrowRight' });
    expect(onChange).toHaveBeenCalledWith('advanced');
    fireEvent.keyDown(screen.getByRole('radio', { name: 'Simple' }), { key: 'ArrowLeft' });
    expect(onChange).toHaveBeenLastCalledWith('advanced');
  });

  it('only the checked option is in the tab order', () => {
    render(<ModeSwitch mode="advanced" onChange={() => {}} />);
    expect(screen.getByRole('radio', { name: 'Advanced' }).getAttribute('tabindex')).toBe('0');
    expect(screen.getByRole('radio', { name: 'Simple' }).getAttribute('tabindex')).toBe('-1');
  });
});
