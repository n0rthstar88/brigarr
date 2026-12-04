import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App, parseRoute } from '../../src/web/App';
import { mockFetch, viewer } from './fixtures';

const about = { version: '0.19.0', commit: 'abc1234', buildDate: '2026-12-04T10:00:00Z', repo: 'n0rthstar88/brigarr' };
const TMDB = 'This product uses the TMDB API but is not endorsed or certified by TMDB.';
const href = (name: string) => screen.getByRole('link', { name }).getAttribute('href');

afterEach(() => { cleanup(); vi.unstubAllGlobals(); history.replaceState(null, '', '/'); });

function routes(signedIn: boolean, title = 'Homelab Cinema') {
  return {
    'GET /api/session': () => [200, signedIn ? { signedIn: true, viewer, kidsLocked: false } : { signedIn: false, kidsLocked: false }] as [number, unknown],
    'GET /api/theme': () => [200, { theme: 'nord', mine: false }] as [number, unknown],
    'GET /api/about': () => [200, about] as [number, unknown],
    'GET /api/signin-look': () => [200, { title, subtitle: '', notice: '', disclaimer: '' }] as [number, unknown],
    'GET /api/home': () => [200, { rows: [] }] as [number, unknown],
  };
}

describe('guest about and footer', () => {
  it('/about is a route of its own', () => {
    expect(parseRoute('/about')).toEqual({ page: 'about' });
  });

  it('signed out, /about opens the About page, not sign-in', async () => {
    mockFetch(routes(false));
    history.replaceState(null, '', '/about');
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Homelab Cinema', level: 1 })).toBeTruthy();
    expect(screen.getByText('Requests for this media server, run with Brigarr.')).toBeTruthy();
    expect(await screen.findByText('Version 0.19.0')).toBeTruthy();
    const main = screen.getByRole('main');
    expect(main.textContent).toContain(TMDB);
    expect(main.textContent).not.toContain('abc1234');
    expect(screen.queryByLabelText('Username')).toBeNull();
    expect(screen.getAllByRole('link', { name: 'GitHub' })[0]!.getAttribute('href')).toBe('https://github.com/n0rthstar88/brigarr');
    expect(screen.getAllByRole('link', { name: 'Source code' })[0]!.getAttribute('href')).toBe('https://github.com/n0rthstar88/brigarr/tree/v0.19.0');
    expect(screen.getAllByRole('link', { name: 'AGPL-3.0' })[0]!.getAttribute('href')).toBe('https://github.com/n0rthstar88/brigarr/blob/main/LICENSE');
    // Back from About goes home, which signed out is the sign-in page.
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByLabelText('Username')).toBeTruthy();
    expect(location.pathname).toBe('/');
  });

  it('an empty site name says Brigarr', async () => {
    mockFetch(routes(false, ''));
    history.replaceState(null, '', '/about');
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Brigarr', level: 1 })).toBeTruthy();
  });

  it('the sign-in page has the footer, and its About opens /about', async () => {
    mockFetch(routes(false));
    render(<App />);
    await screen.findByLabelText('Username');
    // The sign-in card keeps its own "Requests powered by Brigarr" line; the site footer is below it.
    const siteFooter = () => document.querySelector('footer.hm-footer')!;
    await waitFor(() => expect(siteFooter().textContent).toContain('Brigarr 0.19.0'));
    expect(siteFooter().textContent).toContain(TMDB);
    fireEvent.click(screen.getByRole('button', { name: 'About' }));
    expect(location.pathname).toBe('/about');
    expect(await screen.findByText('Requests for this media server, run with Brigarr.')).toBeTruthy();
  });

  it('signed in, every page has the footer', async () => {
    mockFetch(routes(true));
    render(<App />);
    await waitFor(() => expect(screen.getByRole('contentinfo').textContent).toContain('Brigarr 0.19.0'));
    expect(href('GitHub')).toBe('https://github.com/n0rthstar88/brigarr');
  });

  it('signed in, About is a tab of its own and opens inside the site with the tabs (James 2026-12-04)', async () => {
    mockFetch(routes(true));
    render(<App />);
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    expect(Array.from(nav.querySelectorAll('button')).map((b) => b.textContent)).toEqual(['Home', 'Search', 'Requests', 'How to watch', 'Account & Settings', 'About']);
    fireEvent.click(within(nav).getByRole('button', { name: 'About' }));
    expect(location.pathname).toBe('/about');
    expect(await screen.findByText('Requests for this media server, run with Brigarr.')).toBeTruthy();
    // Still in the site: the tabs stay, About is the current one, and there is no Back button.
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeTruthy();
    expect(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('button', { name: 'About', current: 'page' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
  });
});
