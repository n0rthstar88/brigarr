import { cleanup, render, screen } from '@testing-library/react';
import { Sidebar } from '@brigarr/ui';
import { afterEach, describe, expect, it } from 'vitest';
import { BatchProgress, RunProgress, runningText } from '../../src/web/components/Progress';
import { batch, renderSimple, steps } from './fixtures';

afterEach(() => cleanup());

const bar = () => screen.getByRole('progressbar') as HTMLProgressElement;

describe('BatchProgress', () => {
  it('at rescan: 3 of 6 filled, Rescan is the current step, with the rescan sentence', () => {
    render(<BatchProgress batch={batch({ status: 'running', steps: steps(['ok', 'ok', 'ok', 'running']) })} />);
    expect(bar().value).toBe(3);
    expect(bar().max).toBe(6);
    expect(screen.getByText('Rescan').className).toBe('n');
    expect(screen.getByText('Back up').className).toBe('d');
    expect(screen.getByText('Put history back').className).toBe('');
    expect(screen.getByText('Jellyfin is rescanning. This can take a few minutes.')).toBeTruthy();
  });

  it('a failed step is marked and labelled', () => {
    render(<BatchProgress batch={batch({ status: 'failed', steps: steps(['ok', 'ok', 'failed']) })} />);
    const moved = screen.getByText('Move');
    expect(moved.className).toBe('f');
    expect(moved.getAttribute('aria-label')).toBe('Move: failed');
  });

  it('a done batch in Simple says what moved and how much history came back', () => {
    renderSimple(<BatchProgress batch={batch({ titles: Array.from({ length: 25 }, (_, i) => `T${i}`), watch: { saved: 9, restored: 9, users: 2, missing: [] } })} />);
    expect(screen.getByText('Moved 25 titles. Watch history: 9 of 9 put back ✓')).toBeTruthy();
  });

  it('one title, and missing entries get their own line', () => {
    renderSimple(<BatchProgress batch={batch({ status: 'stopped', watch: { saved: 3, restored: 1, users: 2, missing: ['Akira', 'Heat'] } })} />);
    expect(screen.getByText("Moved Kiki's Delivery Service. Watch history: 1 of 3 put back")).toBeTruthy();
    expect(screen.getByText('! 2 entries could not be put back')).toBeTruthy();
  });
});

describe('RunProgress', () => {
  it('no total (runs from before 0.4.0): just Working…, no bar, never NaN', () => {
    const { container } = render(<RunProgress done={3} total={undefined} current="Label every title" />);
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(container.textContent).toContain('Working on: Label every title');
    expect(container.textContent).not.toContain('NaN');
  });

  it('a zero total shows no bar either, and no current line says Working…', () => {
    const { container } = render(<RunProgress done={0} total={0} current={null} />);
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(container.textContent).toBe('Working…');
  });

  it('shows done of total and clamps when done passes total', () => {
    render(<RunProgress done={12} total={9} current={null} />);
    expect(bar().value).toBe(9);
    expect(screen.getByText('9 of 9')).toBeTruthy();
  });
});

describe('runningText', () => {
  it('a move with its step', () => {
    expect(runningText({ kind: 'move', id: 4, planKind: null, label: 'Moving 1000 Men and Me', step: 'rescan' }))
      .toBe('Batch 4 is still running (Moving 1000 Men and Me, step 4 of 6: Jellyfin rescanning). Try again when it finishes.');
  });
  it('a move before its step is known', () => {
    expect(runningText({ kind: 'move', id: 4, planKind: null, label: 'Moving 25 titles', step: null }))
      .toBe('Batch 4 is still running (Moving 25 titles). Try again when it finishes.');
  });
  it('an apply', () => {
    expect(runningText({ kind: 'apply', id: 9, planKind: 'tags', label: 'Applying tags', step: null }))
      .toBe('Applying tags is still running. Try again when it finishes.');
  });
});

describe('sidebar running chip', () => {
  it('shows on the item that runs, nowhere when free', () => {
    const { rerender } = render(<Sidebar active="all" onSelect={() => {}} runningId="moves" />);
    expect(screen.getByRole('button', { name: /^Moves/ }).querySelector('.hm-chip-run')).toBeTruthy();
    expect(screen.getAllByLabelText('running')).toHaveLength(1);
    rerender(<Sidebar active="all" onSelect={() => {}} />);
    expect(screen.queryByLabelText('running')).toBeNull();
  });
});
