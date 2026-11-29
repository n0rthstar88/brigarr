import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GuidePage } from '../../src/web/pages/Guide';
import { mockFetch } from './fixtures';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const info = (o: Record<string, unknown> = {}) => ({ ownerName: 'Pat', houseRules: 'Be kind.\nAsk <b>Pat</b>.', kind: 'regular', jellyfinUrl: 'https://jf.example', siteUrl: 'https://req.example', username: 'sam', ...o });

describe('welcome guide', () => {
  it('guide shows the server address and username from settings', async () => {
    mockFetch({ 'GET /api/guide': () => [200, info()] });
    render(<GuidePage firstRun onDone={() => undefined} />);
    expect(await screen.findByText('Welcome, sam!')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Fire Stick' }));
    expect(screen.getAllByText(/https:\/\/jf\.example/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/"sam"/).length).toBeGreaterThan(0);
  });
  it('picking a device shows its steps', async () => {
    mockFetch({ 'GET /api/guide': () => [200, info()] });
    render(<GuidePage onDone={() => undefined} />);
    fireEvent.click(await screen.findByRole('button', { name: 'iPhone / iPad' }));
    expect(screen.getByText(/App Store/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Android phone' }));
    expect(screen.getByText(/Google Play/)).toBeTruthy();
  });
  it("smart TV step says to use a Fire Stick or Google TV if there's no Jellyfin app", async () => {
    mockFetch({ 'GET /api/guide': () => [200, info()] });
    render(<GuidePage onDone={() => undefined} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Smart TV' }));
    expect(screen.getByText(/use a Fire Stick or Google TV/)).toBeTruthy();
  });
  it('kid guide has no requesting section', async () => {
    mockFetch({ 'GET /api/guide': () => [200, info({ kind: 'kid' })] });
    render(<GuidePage onDone={() => undefined} />);
    expect(await screen.findByRole('heading', { name: 'Watching' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Asking for something' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'House rules' })).toBeTruthy();
  });
  it('regular guide explains requesting with the site address', async () => {
    mockFetch({ 'GET /api/guide': () => [200, info()] });
    render(<GuidePage onDone={() => undefined} />);
    expect(await screen.findByRole('heading', { name: 'Asking for something' })).toBeTruthy();
    expect(screen.getAllByText(/https:\/\/req\.example/).length).toBeGreaterThan(0);
    expect(screen.getByText(/Add to home screen/)).toBeTruthy();
  });
  it('house rules shown as text (a <b> stays visible as text)', async () => {
    mockFetch({ 'GET /api/guide': () => [200, info()] });
    render(<GuidePage onDone={() => undefined} />);
    expect(await screen.findByText('Ask <b>Pat</b>.')).toBeTruthy();
  });
  it('Skip goes home', async () => {
    mockFetch({ 'GET /api/guide': () => [200, info()] });
    const done = vi.fn();
    render(<GuidePage firstRun onDone={done} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Skip' }));
    expect(done).toHaveBeenCalled();
  });
  it('no shipped text contains "James" or "homelab"', () => {
    const text = readFileSync(join(__dirname, '../../src/web/guide-text.ts'), 'utf8') + readFileSync(join(__dirname, '../../src/web/pages/Guide.tsx'), 'utf8')
      + readFileSync(join(__dirname, '../../../admin/src/server/invite-service.ts'), 'utf8');
    expect(text).not.toMatch(/james|homelab/i);
  });
});
