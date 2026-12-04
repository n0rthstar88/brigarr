/** The admin sign-in page (built-in accounts). Plain HTML + a stylesheet: it must work before anyone is signed in. */

import { DEFAULT_REPO, TMDB_NOTICE, licenceUrl, repoUrl, sourceUrl, type BuildInfo } from '@brigarr/contracts';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

export interface SignInView { oidc: boolean; next: string | null; error: string | null; needCode: boolean; about?: BuildInfo }

const out = 'target="_blank" rel="noopener noreferrer"';

/** The site footer (James 2026-12-04: every page, sign-in included), as plain HTML. */
function footerHtml(a: BuildInfo | undefined): string {
  const repo = a?.repo ?? DEFAULT_REPO;
  const name = a ? `Brigarr ${esc(a.version)}` : 'Brigarr';
  return `<footer class="foot"><p>${name} · <a href="${esc(repoUrl(repo))}" ${out}>GitHub</a> · <a href="${esc(sourceUrl(repo, a?.version ?? 'dev'))}" ${out}>Source code</a> · <a href="${esc(licenceUrl(repo))}" ${out}>AGPL-3.0</a></p><p>${TMDB_NOTICE}</p></footer>`;
}

export function signInHtml(v: SignInView): string {
  const next = v.next ? `<input type="hidden" name="next" value="${esc(v.next)}">` : '';
  const fields = v.needCode
    ? `<label>Authenticator code (or a recovery code)<input name="code" autocomplete="one-time-code" inputmode="numeric" required autofocus></label>`
    : `<label>Name<input name="username" autocomplete="username" required autofocus></label>
       <label>Password<input name="password" type="password" autocomplete="current-password" required></label>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign in · Brigarr</title><link rel="stylesheet" href="/auth/signin.css"></head><body>
<main class="box"><h1>Brigarr</h1><p class="lede">${v.needCode ? 'One more step: the code from your authenticator app.' : 'Sign in to the admin.'}</p>
${v.error ? `<p class="err" role="alert">${esc(v.error)}</p>` : ''}
<form method="post" action="/auth/local">${fields}${next}<button type="submit">${v.needCode ? 'Check code' : 'Sign in'}</button></form>
${v.oidc && !v.needCode ? `<p class="alt"><a href="/auth/login${v.next ? `?next=${encodeURIComponent(v.next)}` : ''}">Sign in with your single sign-on instead</a></p>` : ''}
</main>${footerHtml(v.about)}</body></html>`;
}

export const SIGNIN_CSS = `
:root { color-scheme: dark; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: linear-gradient(160deg, #0c0f17, #05070b 60%); color: #e8ecf3; font: 15px/1.45 Inter, system-ui, sans-serif; }
.box { width: min(380px, 92vw); padding: 26px 28px; border-radius: 18px; background: linear-gradient(180deg, #222c40, #161d2c); box-shadow: 0 22px 50px rgba(0,0,0,.7), 0 0 0 1px rgba(124,108,246,.28); }
h1 { margin: 0 0 4px; font-size: 26px; } .lede { margin: 0 0 16px; color: #a0a9ba; }
label { display: grid; gap: 6px; margin: 0 0 12px; color: #c4cbd8; font-size: 13px; }
input { font: inherit; color: #e8ecf3; background: #131925; border: 1px solid #1f2836; border-radius: 10px; padding: 9px 12px; }
button { width: 100%; font: inherit; font-weight: 600; color: #fff; border: 0; border-radius: 12px; padding: 10px 18px; background: linear-gradient(135deg, #6553e6, #3b68e0); cursor: pointer; }
.foot { align-self: end; padding: 18px 12px; color: #a0a9ba; font-size: 12px; text-align: center; } .foot p { margin: 2px 0; }
.err { color: #f87171; margin: 0 0 12px; } .alt { margin: 14px 0 0; text-align: center; } a { color: #9db7ff; }
`;
