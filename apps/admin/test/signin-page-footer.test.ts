import { describe, expect, it } from 'vitest';
import { signInHtml } from '../src/server/signin-page';

const base = { oidc: false, next: null, error: null, needCode: false };
const TMDB = 'This product uses the TMDB API but is not endorsed or certified by TMDB.';

describe('admin sign-in page footer (spec: sign-in pages included)', () => {
  it('carries the version, GitHub, the running source, the licence and the TMDB notice', () => {
    const html = signInHtml({ ...base, about: { version: '0.19.0', commit: 'abc1234', buildDate: null, repo: 'n0rthstar88/brigarr' } });
    const footer = /<footer class="foot">([\s\S]*?)<\/footer>/.exec(html)?.[1] ?? '';
    expect(footer).toContain('Brigarr 0.19.0');
    expect(footer).toContain('<a href="https://github.com/n0rthstar88/brigarr" target="_blank" rel="noopener noreferrer">GitHub</a>');
    expect(footer).toContain('href="https://github.com/n0rthstar88/brigarr/tree/v0.19.0"');
    expect(footer).toContain('href="https://github.com/n0rthstar88/brigarr/blob/main/LICENSE"');
    expect(footer).toContain(TMDB);
  });
  it('without build facts: Brigarr and the default repo', () => {
    const footer = /<footer class="foot">([\s\S]*?)<\/footer>/.exec(signInHtml(base))?.[1] ?? '';
    expect(footer).toMatch(/Brigarr ·/);
    expect(footer).toContain('href="https://github.com/n0rthstar88/brigarr"');
    expect(footer).toContain(TMDB);
  });
  it('a configured repo is escaped into the links', () => {
    const html = signInHtml({ ...base, about: { version: 'dev', commit: null, buildDate: null, repo: 'me/fork' } });
    expect(html).toContain('href="https://github.com/me/fork"');
  });
});
