import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { SiteFooter, useAbout } from '@brigarr/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const info = { version: '0.19.0', commit: 'abc1234', buildDate: '2026-12-04T10:00:00Z', repo: 'n0rthstar88/brigarr' };
const TMDB = 'This product uses the TMDB API but is not endorsed or certified by TMDB.';
const href = (name: string) => screen.getByRole('link', { name }).getAttribute('href');

describe('site footer', () => {
  it('shows the version, GitHub, the running source, the licence and the TMDB notice', () => {
    render(<SiteFooter info={info} />);
    const footer = screen.getByRole('contentinfo');
    expect(footer.textContent).toContain('Brigarr 0.19.0');
    expect(href('GitHub')).toBe('https://github.com/n0rthstar88/brigarr');
    expect(href('Source code')).toBe('https://github.com/n0rthstar88/brigarr/tree/v0.19.0');
    expect(href('AGPL-3.0')).toBe('https://github.com/n0rthstar88/brigarr/blob/main/LICENSE');
    expect(footer.textContent).toContain(TMDB);
    expect(screen.getByRole('link', { name: 'GitHub' }).getAttribute('rel')).toBe('noopener noreferrer');
    expect(screen.queryByRole('button', { name: 'About' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'About' })).toBeNull();
  });

  it('without build facts: Brigarr, the default repo links and the TMDB notice', () => {
    render(<SiteFooter info={null} />);
    const footer = screen.getByRole('contentinfo');
    expect(footer.textContent).toMatch(/^Brigarr ·/);
    expect(footer.textContent).not.toMatch(/undefined|null/);
    expect(href('GitHub')).toBe('https://github.com/n0rthstar88/brigarr');
    expect(href('Source code')).toBe('https://github.com/n0rthstar88/brigarr');
    expect(href('AGPL-3.0')).toBe('https://github.com/n0rthstar88/brigarr/blob/main/LICENSE');
    expect(footer.textContent).toContain(TMDB);
  });

  it('About as a button or a link', () => {
    const onAbout = vi.fn();
    render(<SiteFooter info={info} onAbout={onAbout} />);
    fireEvent.click(screen.getByRole('button', { name: 'About' }));
    expect(onAbout).toHaveBeenCalledTimes(1);
    cleanup();
    render(<SiteFooter info={info} aboutHref="/about" />);
    expect(href('About')).toBe('/about');
  });

  it('useAbout reads /api/about once and gives null on a failure', async () => {
    const f = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(info), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', f);
    const ok = renderHook(() => useAbout());
    await waitFor(() => expect(ok.result.current).toEqual(info));
    expect(f).toHaveBeenCalledTimes(1);
    expect(f.mock.calls[0]![0]).toBe('/api/about');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('no', { status: 500 })));
    const bad = renderHook(() => useAbout());
    await new Promise((r) => setTimeout(r, 20));
    expect(bad.result.current).toBeNull();
  });
});
