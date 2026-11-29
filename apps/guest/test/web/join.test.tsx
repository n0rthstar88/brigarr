import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { JoinPage } from '../../src/web/pages/Join';
import { bodies, mockFetch } from './fixtures';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const CODE = 'c'.repeat(43);

describe('join page', () => {
  it('Join shows username/password/again, checks match and rules before sending', async () => {
    const m = mockFetch({
      'POST /api/join/check': () => [200, { ok: true, kind: 'regular' }],
      'POST /api/join': () => [200, { signedIn: true, kidsLocked: false, firstRun: true }],
    });
    const joined = vi.fn();
    render(<JoinPage code={CODE} onJoined={joined} />);
    const user = await screen.findByLabelText('Username');
    fireEvent.change(user, { target: { value: 'sam' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'long enough pw' } });
    fireEvent.change(screen.getByLabelText('Password again'), { target: { value: 'different pw' } });
    fireEvent.click(screen.getByRole('button', { name: 'Make my account' }));
    expect(await screen.findByText("The passwords don't match.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'short' } });
    fireEvent.change(screen.getByLabelText('Password again'), { target: { value: 'short' } });
    fireEvent.click(screen.getByRole('button', { name: 'Make my account' }));
    expect(await screen.findByText('Passwords need at least 8 characters.')).toBeTruthy();
    expect(bodies(m, '/api/join')).toEqual([]);
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'long enough pw' } });
    fireEvent.change(screen.getByLabelText('Password again'), { target: { value: 'long enough pw' } });
    fireEvent.click(screen.getByRole('button', { name: 'Make my account' }));
    await waitFor(() => expect(joined).toHaveBeenCalled());
    expect(bodies(m, '/api/join')).toEqual([{ code: CODE, username: 'sam', password: 'long enough pw' }]);
  });

  it('invalid code shows only the plain message', async () => {
    mockFetch({ 'POST /api/join/check': () => [200, { ok: false, error: "This invite isn't valid anymore. Ask the person who sent it for a new one." }] });
    render(<JoinPage code={CODE} onJoined={() => undefined} />);
    expect(await screen.findByText("This invite isn't valid anymore. Ask the person who sent it for a new one.")).toBeTruthy();
    expect(screen.queryByLabelText('Username')).toBeNull();
  });

  it('a taken name shows the server text and keeps the form', async () => {
    mockFetch({
      'POST /api/join/check': () => [200, { ok: true, kind: 'kid' }],
      'POST /api/join': () => [409, { error: 'That name is taken, pick another.' }],
    });
    render(<JoinPage code={CODE} onJoined={() => undefined} />);
    fireEvent.change(await screen.findByLabelText('Username'), { target: { value: 'sam' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'long enough pw' } });
    fireEvent.change(screen.getByLabelText('Password again'), { target: { value: 'long enough pw' } });
    fireEvent.click(screen.getByRole('button', { name: 'Make my account' }));
    expect(await screen.findByText('That name is taken, pick another.')).toBeTruthy();
    expect(screen.getByLabelText('Username')).toBeTruthy();
  });
});
